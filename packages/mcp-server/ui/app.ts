import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables
} from "@modelcontextprotocol/ext-apps";
import {
  formatLocalPromptEnvelope,
  formatRemotePromptEnvelope,
  parseTargetHandle,
  sanitizeArtifactFilename,
  type DecryptedArtifact,
  type LocalMessageRecord,
  type ParticipantInfo,
  type Role,
  type SecurityMode,
  type SecuritySettings
} from "@aichat-handshake/protocol/browser";

interface RoomSnapshot {
  connected: boolean;
  reconnecting: boolean;
  roomCode: string | null;
  relayUrl: string;
  role: Role | null;
  participantId: string | null;
  assignedHandle: string | null;
  hostParticipantId: string | null;
  hostHandle: string | null;
  participants: ParticipantInfo[];
  messages: LocalMessageRecord[];
  settings: SecuritySettings;
  pendingCount: number;
  cursor: number;
  lastError: string | null;
  sidecarDispatchAvailable?: boolean;
  linkedConversationId?: string | null;
}

interface UiState {
  snapshot: RoomSnapshot;
  mode: "create" | "join";
  statusMessage: string | null;
  errorMessage: string | null;
  busy: boolean;
  dispatchedIds: Set<string>;
  autoFailedIds: Set<string>;
  declinedIds: Set<string>;
  ensuredRooms: Set<string>;
  ensuringRoom: boolean;
  canSendMessage: boolean;
}

const state: UiState = {
  snapshot: {
    connected: false,
    reconnecting: false,
    roomCode: null,
    relayUrl: "ws://127.0.0.1:8787/ws",
    role: null,
    participantId: null,
    assignedHandle: null,
    hostParticipantId: null,
    hostHandle: null,
    participants: [],
    messages: [],
    settings: {
      securityMode: "safe_chat",
      autoRunSafe: false,
      allowRemoteTrigger: true
    },
    pendingCount: 0,
    cursor: 0,
    lastError: null,
    sidecarDispatchAvailable: false,
    linkedConversationId: null
  },
  mode: "create",
  statusMessage: null,
  errorMessage: null,
  busy: false,
  dispatchedIds: new Set(),
  autoFailedIds: new Set(),
  declinedIds: new Set(),
  ensuredRooms: new Set(),
  ensuringRoom: false,
  canSendMessage: false
};

const app = new App({ name: "AIchat_handshake", version: "1.4.1" }, {});
let pollActive = false;
let composerDraft = "";

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * XSS-safe Markdown renderer: escapes all HTML before formatting code fences,
 * inline code, bold, italic, and paragraphs.
 */
function renderMarkdown(raw: string): string {
  const codeBlocks: string[] = [];
  let text = raw.replace(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g, (_m, lang: string, code: string) => {
    const idx = codeBlocks.length;
    const safeLang = escapeHtml(lang || "");
    const safeCode = escapeHtml(code.replace(/\n$/, ""));
    codeBlocks.push(
      `<div class="code-block" data-lang="${safeLang}"><button class="small copy-code" data-copy-idx="${idx}">Kopyala</button><pre><code>${safeCode}</code></pre></div>`
    );
    return `\u0000BLOCK${idx}\u0000`;
  });

  text = escapeHtml(text);
  text = text.replace(/`([^`\n]+)`/g, "<code>$1</code>");
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");

  const parts = text.split(/\n{2,}/).map((p) => {
    const trimmed = p.trim();
    if (!trimmed) return "";
    if (/^\u0000BLOCK\d+\u0000$/.test(trimmed)) return trimmed;
    return `<p>${trimmed.replace(/\n/g, "<br>")}</p>`;
  });

  let html = parts.join("");
  html = html.replace(/\u0000BLOCK(\d+)\u0000/g, (_m, idxStr: string) => codeBlocks[Number(idxStr)] ?? "");
  return html;
}

function getStructured<T>(result: { structuredContent?: unknown }): T | null {
  return (result.structuredContent as T | undefined) ?? null;
}

function applyThemeFromContext(): void {
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

async function callAppTool<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const res = await app.callServerTool({ name, arguments: args });
  if (res.isError) {
    const errText = res.content?.find((c) => c.type === "text")?.text ?? `Tool ${name} failed.`;
    throw new Error(errText);
  }
  return (getStructured<T>(res) ?? ({} as T));
}

function generatePassword(): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

function canExecuteLocally(): boolean {
  return state.canSendMessage || Boolean(state.snapshot.sidecarDispatchAvailable);
}

async function ensureRoomConversationIfNeeded(): Promise<void> {
  const s = state.snapshot;
  if (!s.roomCode) return;
  if (state.canSendMessage) return;
  if (!s.sidecarDispatchAvailable) return;
  if (s.linkedConversationId) return;
  if (state.ensuredRooms.has(s.roomCode) || state.ensuringRoom) return;

  const roomCode = s.roomCode;
  state.ensuringRoom = true;
  state.ensuredRooms.add(roomCode);
  render();
  try {
    const res = await callAppTool<{ ok: boolean; conversationId: string | null; error?: string }>(
      "app_ensure_room_conversation",
      {}
    );
    if (!res.ok) {
      state.ensuredRooms.delete(roomCode);
      state.errorMessage = res.error ?? "Otomatik Antigravity sohbeti oluşturulamadı.";
    } else {
      const snap = await callAppTool<RoomSnapshot>("app_get_state");
      state.snapshot = snap;
    }
  } catch (err) {
    state.ensuredRooms.delete(roomCode);
    state.errorMessage = err instanceof Error ? err.message : String(err);
  } finally {
    state.ensuringRoom = false;
    render();
  }
}

async function dispatchToHostConversation(
  text: string,
  opts: { isRemote: boolean; messageId?: string; senderHandle?: string }
): Promise<boolean> {
  // Prefer fast --model=flash sidecar dispatch for isolated remote turns when available.
  if (opts.isRemote && state.snapshot.sidecarDispatchAvailable && opts.messageId) {
    try {
      const res = await callAppTool<{ ok: boolean }>("app_dispatch_prompt", {
        messageId: opts.messageId,
        isRemote: true
      });
      if (res.ok) return true;
    } catch {
      // Fall through to app.sendMessage when sidecar dispatch fails.
    }
  }
  if (state.canSendMessage) {
    try {
      const payload: Record<string, unknown> = {
        role: "user",
        content: [
          {
            type: "text",
            text:
              opts.isRemote && opts.messageId && opts.senderHandle
                ? formatRemotePromptEnvelope({
                    messageId: opts.messageId,
                    senderHandle: opts.senderHandle,
                    text
                  })
                : opts.messageId
                  ? formatLocalPromptEnvelope({
                      messageId: opts.messageId,
                      text
                    })
                  : text
          }
        ]
      };
      if (opts.isRemote) {
        payload._meta = { "com.google.antigravity/message": { target: "new" } };
      }
      const res = await app.sendMessage(
        payload as Parameters<typeof app.sendMessage>[0]
      );
      return !res.isError;
    } catch {
      return false;
    }
  }
  if (state.snapshot.sidecarDispatchAvailable && opts.messageId) {
    try {
      const res = await callAppTool<{ ok: boolean }>("app_dispatch_prompt", {
        messageId: opts.messageId,
        isRemote: opts.isRemote
      });
      return Boolean(res.ok);
    } catch {
      return false;
    }
  }
  return false;
}

async function maybeAutoDispatch(msg: LocalMessageRecord): Promise<void> {
  const s = state.snapshot;
  if (msg.type !== "prompt") return;
  if (msg.origin !== "remote") return;
  if (msg.targetId !== s.participantId) return;
  if (msg.hasReply || msg.dispatched) return;
  if (state.dispatchedIds.has(msg.messageId) || state.autoFailedIds.has(msg.messageId) || state.declinedIds.has(msg.messageId)) return;
  if (msg.status === "declined" || msg.status === "target_disabled") return;
  if (!s.settings.allowRemoteTrigger) return;
  if (!s.settings.autoRunSafe || s.settings.securityMode !== "safe_chat") return;
  if (!canExecuteLocally()) return;

  state.dispatchedIds.add(msg.messageId);
  await callAppTool("app_mark_dispatched", { messageId: msg.messageId }).catch(() => {});
  const ok = await dispatchToHostConversation(msg.text ?? "", {
    isRemote: true,
    messageId: msg.messageId,
    senderHandle: msg.senderHandle
  });
  if (!ok) {
    state.dispatchedIds.delete(msg.messageId);
    state.autoFailedIds.add(msg.messageId);
    render();
  }
}

function updateTargetPreview(): void {
  const el = document.getElementById("target-preview");
  if (!el) return;
  const s = state.snapshot;
  if (!s.hostParticipantId || s.participants.length === 0) {
    el.textContent = "";
    return;
  }
  const route = parseTargetHandle(composerDraft, s.participants, s.hostParticipantId);
  const isHost = route.targetParticipantId === s.hostParticipantId;
  el.textContent = isHost
    ? `Hedef: @${route.targetHandle} (Oturum sahibi tokenı)`
    : `Hedef: @${route.targetHandle} (Katılımcının tokenı)`;
}

function renderArtifactCard(art: DecryptedArtifact): string {
  const kb = (art.sizeBytes / 1024).toFixed(1);
  return `
    <div class="artifact-card">
      <div><strong>${escapeHtml(art.name)}</strong> <span class="muted">(${kb} KB · ${escapeHtml(art.mimeType)})</span></div>
      <button class="small" data-download-artifact="${escapeHtml(art.artifactId)}">İndir</button>
    </div>
  `;
}

function renderMessage(msg: LocalMessageRecord): string {
  const s = state.snapshot;
  const classes = ["msg", msg.type, msg.origin === "local_self" ? "self" : "remote"];
  const isTargetingSelf = msg.targetId === s.participantId;
  const showDispatchCard =
    msg.type === "prompt" &&
    msg.origin === "remote" &&
    isTargetingSelf &&
    !msg.hasReply &&
    !msg.dispatched &&
    !state.dispatchedIds.has(msg.messageId) &&
    !state.declinedIds.has(msg.messageId) &&
    msg.status !== "declined" &&
    msg.status !== "target_disabled";

  const statusBadge = msg.status
    ? `<span class="badge status-${escapeHtml(msg.status)}">${escapeHtml(msg.status)}</span>`
    : "";

  const artifactsHtml =
    msg.artifacts && msg.artifacts.length > 0
      ? `<div class="artifacts">${msg.artifacts.map(renderArtifactCard).join("")}</div>`
      : "";

  const dispatchHtml = showDispatchCard
    ? `
      <div class="dispatch-card">
        <span>
          ${
            canExecuteLocally()
              ? state.autoFailedIds.has(msg.messageId)
                ? "Otomatik yönlendirme reddedildi — onayınız bekleniyor (Antigravity dışı istemcilerde boş sohbet önerilir):"
                : `<strong>@${escapeHtml(msg.senderHandle)}</strong> ajanınızı (@${escapeHtml(s.assignedHandle ?? "")}) çağırdı (Antigravity dışı istemcilerde boş sohbet önerilir):`
              : "Uzak prompt geldi. Çalıştırmak için paneli bir sohbet penceresinde açın."
          }
        </span>
        ${
          canExecuteLocally()
            ? `<div class="dispatch-actions">
                <button class="small primary" data-run-prompt="${escapeHtml(msg.messageId)}">Çalıştır</button>
                <button class="small danger" data-decline-prompt="${escapeHtml(msg.messageId)}">Reddet</button>
              </div>`
            : ""
        }
      </div>
    `
    : "";

  return `
    <article class="${classes.join(" ")}">
      <div class="msg-meta">
        <div>
          <span class="msg-sender">@${escapeHtml(msg.senderHandle)}</span>
          <span class="badge">→ @${escapeHtml(msg.targetHandle)}</span>
          ${statusBadge}
        </div>
        <span>${new Date(msg.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
      </div>
      <div class="msg-body">${renderMarkdown(msg.text ?? "")}</div>
      ${artifactsHtml}
      ${dispatchHtml}
    </article>
  `;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand inside sandboxed iframes.
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function render(): void {
  const root = document.getElementById("app");
  if (!root) return;
  const s = state.snapshot;

  if (!s.roomCode) {
    root.innerHTML = `
      <div class="topbar">
        <div class="topbar-left">
          <span class="brand">AIchat_handshake</span>
          <span class="badge">E2EE</span>
        </div>
        <span class="muted">Any MCP AI Client · Antigravity · Claude · GPT · Gemini · DeepSeek</span>
      </div>
      <div class="setup">
        ${state.errorMessage ? `<div class="banner error">${escapeHtml(state.errorMessage)}</div>` : ""}
        ${state.statusMessage ? `<div class="banner info">${escapeHtml(state.statusMessage)}</div>` : ""}
        <div class="setup-card">
          <div class="setup-tabs">
            <button id="tab-create" class="${state.mode === "create" ? "active" : ""}">Oda Oluştur (Host)</button>
            <button id="tab-join" class="${state.mode === "join" ? "active" : ""}">Odaya Katıl (Guest)</button>
          </div>
          ${
            state.mode === "join"
              ? `<div class="field">
                  <label for="inp-room-code">Oda Kodu</label>
                  <input id="inp-room-code" placeholder="HSK-XXXX-XX" autocomplete="off" />
                </div>`
              : ""
          }
          <div class="field">
            <label for="inp-password">Oda Şifresi (En az 8 karakter, uçtan uca şifreleme anahtarı)</label>
            <div class="field-row">
              <input id="inp-password" type="password" placeholder="Güçlü bir şifre girin (min 8 karakter)" autocomplete="off" />
              <button id="btn-toggle-pw" type="button">Göster</button>
              ${state.mode === "create" ? `<button id="btn-gen-pw" type="button">Üret</button>` : ""}
            </div>
          </div>
          <div class="field">
            <label for="inp-handle">Ajan Etiketi (@handle)</label>
            <input id="inp-handle" placeholder="antigravity, claude, gpt, gemini, deepseek..." value="${escapeHtml(s.assignedHandle ?? "")}" />
          </div>
          <details>
            <summary class="muted" style="cursor:pointer;">Gelişmiş: Relay Sunucu Adresi</summary>
            <div class="field" style="margin-top:6px;">
              <input id="inp-relay-url" value="${escapeHtml(s.relayUrl)}" placeholder="ws://127.0.0.1:8787/ws" />
            </div>
          </details>
          <button id="btn-submit-room" class="primary" ${state.busy ? "disabled" : ""}>
            ${state.mode === "create" ? "Odayı Başlat" : "Odaya Bağlan"}
          </button>
        </div>
        <div class="muted">
          • Etiketsiz promptlar varsayılan olarak oturum sahibinin AI'ında çalışır.<br>
          • <code>@claude</code>, <code>@gpt</code>, <code>@gemini</code>, <code>@deepseek</code> gibi etiketlerle her iki taraf da karşı tarafın ajanını çalıştırabilir.<br>
          • Şifreniz Relay sunucusuna asla düz metin olarak gönderilmez.
        </div>
      </div>
    `;
    bindSetupEvents();
    return;
  }

  const dotClass = s.connected ? "dot online" : s.reconnecting ? "dot reconnecting" : "dot";
  const statusText = s.connected ? "Bağlı" : s.reconnecting ? "Yeniden bağlanıyor…" : "Çevrimdışı";
  const chipsHtml = s.participants
    .map(
      (p) =>
        `<button class="small" data-insert-mention="@${escapeHtml(p.handle)} ">@${escapeHtml(p.handle)}</button>`
    )
    .join("");

  const participantsHtml = s.participants
    .map((p) => {
      const isSelf = p.id === s.participantId;
      const canKick = s.role === "host" && !isSelf && p.role === "guest";
      return `<span class="pill ${isSelf ? "self" : ""}">
        <span class="dot ${p.online ? "online" : ""}"></span>
        @${escapeHtml(p.handle)} <span class="muted">(${p.role})</span>
        ${canKick ? `<button class="kick-btn" title="Misafiri çıkar ve engelle" data-kick-id="${escapeHtml(p.id)}">✕</button>` : ""}
      </span>`;
    })
    .join("");

  root.innerHTML = `
    <div class="topbar">
      <div class="topbar-left">
        <span class="${dotClass}"></span>
        <span class="brand">AIchat_handshake</span>
        <span class="room-code">${escapeHtml(s.roomCode)}</span>
        <button id="btn-copy-room" class="small">Kodu Kopyala</button>
        <span class="muted">${statusText}</span>
      </div>
      <div class="topbar-right">
        <button id="btn-leave-room" class="small danger">${s.role === "host" ? "Odayı Kapat" : "Ayrıl"}</button>
      </div>
    </div>
    <div class="participants-bar">${participantsHtml}</div>
    <div class="security-bar">
      <label>Mod:
        <select id="sel-security">
          <option value="safe_chat" ${s.settings.securityMode === "safe_chat" ? "selected" : ""}>Güvenli Sohbet</option>
          <option value="approval" ${s.settings.securityMode === "approval" ? "selected" : ""}>Onaylı Mod</option>
        </select>
      </label>
      <label><input id="chk-autorun" type="checkbox" ${s.settings.autoRunSafe ? "checked" : ""} /> Otomatik Çalıştır</label>
      <label><input id="chk-allow-remote" type="checkbox" ${s.settings.allowRemoteTrigger ? "checked" : ""} /> Uzaktan @tetikleme</label>
    </div>
    ${
      !state.canSendMessage
        ? s.sidecarDispatchAvailable
          ? `<div class="banner info" style="margin:6px 12px 0;">${
              state.ensuringRoom
                ? "Bu oda için otomatik Antigravity sohbeti oluşturuluyor…"
                : s.linkedConversationId
                  ? "Otomatik sohbet bağlı ✓ — Bu tam ekran panelden yazdığınız promptlar doğrudan Antigravity'de çalışır."
                  : "Otomatik sohbet köprüsü aktif ✓ — İlk mesajınızla veya odayla bağlantılı yeni Antigravity sohbeti otomatik açılır."
            }</div>`
          : `<div class="banner info" style="margin:6px 12px 0;">Sohbet henüz başlatılmadı: Otomatik sohbet oluşturmak için Eklentiler → AIchat_handshake eklentisini etkinleştirin (veya sol taraftaki boş sohbete kısa bir mesaj gönderip Handshake panelini yenileyin).</div>`
        : ""
    }
    ${state.errorMessage ? `<div class="banner error" style="margin:6px 12px 0;">${escapeHtml(state.errorMessage)}</div>` : ""}
    <div class="feed" id="feed">
      ${
        s.messages.length === 0
          ? `<div class="empty-feed">Oda hazır! Aşağıdan mesaj yazabilir veya oda kodunu arkadaşınızla paylaşabilirsiniz.</div>`
          : s.messages.map(renderMessage).join("")
      }
    </div>
    <div class="composer">
      <div class="chips">
        <div class="chip-group">${chipsHtml}</div>
        <span id="target-preview" class="target-preview"></span>
      </div>
      <div class="composer-row">
        <textarea id="inp-composer" placeholder="Mesaj yazın… (Etiketsiz → Host, @claude / @gpt / @gemini / @deepseek → ilgili AI)">${escapeHtml(composerDraft)}</textarea>
        <button id="btn-send" class="primary">Gönder</button>
      </div>
    </div>
  `;

  bindRoomEvents();
  updateTargetPreview();
  const feed = document.getElementById("feed");
  if (feed) feed.scrollTop = feed.scrollHeight;
}

function bindSetupEvents(): void {
  document.getElementById("tab-create")?.addEventListener("click", () => {
    state.mode = "create";
    state.errorMessage = null;
    render();
  });
  document.getElementById("tab-join")?.addEventListener("click", () => {
    state.mode = "join";
    state.errorMessage = null;
    render();
  });
  document.getElementById("btn-toggle-pw")?.addEventListener("click", (ev) => {
    const pwInput = document.getElementById("inp-password") as HTMLInputElement | null;
    const btn = ev.currentTarget as HTMLButtonElement | null;
    if (!pwInput || !btn) return;
    if (pwInput.type === "password") {
      pwInput.type = "text";
      btn.textContent = "Gizle";
    } else {
      pwInput.type = "password";
      btn.textContent = "Göster";
    }
  });
  document.getElementById("btn-gen-pw")?.addEventListener("click", () => {
    const pwInput = document.getElementById("inp-password") as HTMLInputElement | null;
    if (pwInput) {
      pwInput.value = generatePassword();
      pwInput.type = "text";
      const toggle = document.getElementById("btn-toggle-pw");
      if (toggle) toggle.textContent = "Gizle";
    }
  });
  document.getElementById("btn-submit-room")?.addEventListener("click", async () => {
    const password = (document.getElementById("inp-password") as HTMLInputElement | null)?.value.trim() ?? "";
    const handle = (document.getElementById("inp-handle") as HTMLInputElement | null)?.value.trim() ?? "";
    const relayUrl = (document.getElementById("inp-relay-url") as HTMLInputElement | null)?.value.trim() ?? "";
    const roomCode = (document.getElementById("inp-room-code") as HTMLInputElement | null)?.value.trim() ?? "";

    state.busy = true;
    state.errorMessage = null;
    render();
    try {
      if (state.mode === "create") {
        await callAppTool("handshake_create_room", {
          password,
          ...(handle ? { handle } : {}),
          ...(relayUrl ? { relayUrl } : {})
        });
      } else {
        await callAppTool("handshake_join_room", {
          roomCode,
          password,
          ...(handle ? { handle } : {}),
          ...(relayUrl ? { relayUrl } : {})
        });
      }
      await hydrate();
    } catch (err) {
      state.errorMessage = err instanceof Error ? err.message : String(err);
    } finally {
      state.busy = false;
      render();
    }
  });
}

function bindRoomEvents(): void {
  document.getElementById("btn-copy-room")?.addEventListener("click", async (ev) => {
    const btn = ev.currentTarget as HTMLButtonElement | null;
    if (state.snapshot.roomCode) {
      let ok = await copyText(state.snapshot.roomCode);
      if (!ok) {
        try {
          const res = await callAppTool<{ copied: boolean }>("app_copy_room_code", {});
          ok = Boolean(res.copied);
        } catch {
          ok = false;
        }
      }
      if (btn) {
        btn.textContent = ok ? "Kopyalandı ✓" : "Kopyalanamadı";
        setTimeout(() => (btn.textContent = "Kodu Kopyala"), 1500);
      }
    }
  });
  document.getElementById("btn-leave-room")?.addEventListener("click", async () => {
    try {
      await callAppTool("handshake_leave_room", { closeRoom: state.snapshot.role === "host" });
      await hydrate();
    } catch (err) {
      state.errorMessage = err instanceof Error ? err.message : String(err);
      render();
    }
  });
  document.getElementById("sel-security")?.addEventListener("change", async (ev) => {
    const mode = (ev.target as HTMLSelectElement).value as SecurityMode;
    try {
      const res = await callAppTool<{ settings: SecuritySettings }>("app_set_security", { securityMode: mode });
      state.snapshot.settings = res.settings;
    } catch (err) {
      state.errorMessage = err instanceof Error ? err.message : String(err);
      render();
    }
  });
  document.getElementById("chk-autorun")?.addEventListener("change", async (ev) => {
    const checked = (ev.target as HTMLInputElement).checked;
    const res = await callAppTool<{ settings: SecuritySettings }>("app_set_security", { autoRunSafe: checked });
    state.snapshot.settings = res.settings;
  });
  document.getElementById("chk-allow-remote")?.addEventListener("change", async (ev) => {
    const checked = (ev.target as HTMLInputElement).checked;
    const res = await callAppTool<{ settings: SecuritySettings }>("app_set_security", { allowRemoteTrigger: checked });
    state.snapshot.settings = res.settings;
  });

  document.querySelectorAll<HTMLButtonElement>("[data-kick-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.kickId;
      if (!id) return;
      try {
        await callAppTool("app_kick_guest", { participantId: id });
      } catch (err) {
        state.errorMessage = err instanceof Error ? err.message : String(err);
        render();
      }
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-insert-mention]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mention = btn.dataset.insertMention ?? "";
      composerDraft = `${mention}${composerDraft}`;
      render();
      (document.getElementById("inp-composer") as HTMLTextAreaElement | null)?.focus();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-run-prompt]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.runPrompt;
      if (!id) return;
      const msg = state.snapshot.messages.find((m) => m.messageId === id);
      if (!msg) return;
      state.dispatchedIds.add(id);
      await callAppTool("app_mark_dispatched", { messageId: id }).catch(() => {});
      const ok = await dispatchToHostConversation(msg.text ?? "", {
        isRemote: true,
        messageId: msg.messageId,
        senderHandle: msg.senderHandle
      });
      if (!ok) {
        state.dispatchedIds.delete(id);
        state.errorMessage = "Konuşmaya yönlendirme istemci tarafından reddedildi.";
      }
      render();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-decline-prompt]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.declinePrompt;
      if (!id) return;
      state.declinedIds.add(id);
      try {
        await callAppTool("app_decline_prompt", { messageId: id });
      } catch (err) {
        state.errorMessage = err instanceof Error ? err.message : String(err);
      }
      render();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-download-artifact]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.downloadArtifact;
      if (!id) return;
      try {
        const res = await callAppTool<{ name: string; mimeType: string; contentBase64: string }>(
          "app_export_artifact",
          { artifactId: id, mode: "download_payload" }
        );
        const { safeName, isExecutableRisk } = sanitizeArtifactFilename(res.name);
        if (
          isExecutableRisk &&
          typeof window !== "undefined" &&
          !window.confirm(
            `Güvenlik uyarısı: "${safeName}" çalıştırılabilir veya aktif içerik içerebilecek bir dosya uzantısına sahip. Yine de indirmek istiyor musunuz?`
          )
        ) {
          return;
        }
        const binary = atob(res.contentBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const blob = new Blob([bytes], { type: "application/octet-stream" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = safeName;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      } catch (err) {
        state.errorMessage = err instanceof Error ? err.message : String(err);
        render();
      }
    });
  });

  document.querySelectorAll<HTMLButtonElement>(".copy-code").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const code = btn.parentElement?.querySelector("code")?.textContent ?? "";
      const ok = await copyText(code);
      btn.textContent = ok ? "Kopyalandı ✓" : "Kopyalanamadı";
      setTimeout(() => (btn.textContent = "Kopyala"), 1200);
    });
  });

  const textarea = document.getElementById("inp-composer") as HTMLTextAreaElement | null;
  textarea?.addEventListener("input", () => {
    composerDraft = textarea.value;
    updateTargetPreview();
  });
  textarea?.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey) {
      ev.preventDefault();
      void sendComposerMessage();
    }
  });
  document.getElementById("btn-send")?.addEventListener("click", () => void sendComposerMessage());
}

async function sendComposerMessage(): Promise<void> {
  const text = composerDraft.trim();
  if (!text) return;
  composerDraft = "";
  state.errorMessage = null;
  render();
  try {
    const res = await callAppTool<{
      messageId: string;
      routedToSelf: boolean;
      targetOnline: boolean;
      targetHandle: string;
    }>("app_send_message", { text });
    if (res.routedToSelf) {
      if (!canExecuteLocally()) {
        state.errorMessage =
          "Sohbet henüz başlatılmadı: Otomatik sohbet oluşturmak için Eklentiler → AIchat_handshake eklentisini etkinleştirin (veya sol taraftaki boş sohbete kısa bir mesaj gönderip Handshake panelini yenileyin).";
      } else {
        // Local self-routed panel prompt: include messageId for 1-step reply WITHOUT remote sentinel or tool lock.
        const ok = await dispatchToHostConversation(text, { isRemote: false, messageId: res.messageId });
        if (!ok) {
          state.errorMessage = "Yerel prompt Antigravity sohbetine yönlendirilemedi.";
        }
      }
    } else if (!res.targetOnline) {
      state.errorMessage = `@${res.targetHandle} şu an çevrimdışı.`;
    }
    await hydrate();
  } catch (err) {
    state.errorMessage = err instanceof Error ? err.message : String(err);
    render();
  }
}

async function hydrate(): Promise<void> {
  try {
    const snap = await callAppTool<RoomSnapshot>("app_get_state");
    state.snapshot = snap;
    state.errorMessage = null;
    if (snap.roomCode) {
      void ensureRoomConversationIfNeeded();
    }
    for (const msg of snap.messages) {
      void maybeAutoDispatch(msg);
    }
    render();
  } catch (err) {
    state.errorMessage = err instanceof Error ? err.message : String(err);
    render();
  }
}

async function startPollLoop(): Promise<void> {
  if (pollActive) return;
  pollActive = true;
  while (pollActive) {
    try {
      const res = await callAppTool<{
        cursor: number;
        events: Array<{ cursor: number; kind: string; payload: unknown }>;
      }>("app_poll_events", { cursor: state.snapshot.cursor, timeoutMs: 25000 });
      if (res.events && res.events.length > 0) {
        await hydrate();
      } else {
        state.snapshot.cursor = res.cursor;
      }
    } catch {
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

async function boot(): Promise<void> {
  app.ontoolresult = (result) => {
    const structured = getStructured<{ snapshot?: RoomSnapshot }>(result);
    if (structured?.snapshot) {
      state.snapshot = structured.snapshot;
      render();
    }
  };
  app.onhostcontextchanged = () => applyThemeFromContext();

  await app.connect();
  applyThemeFromContext();
  state.canSendMessage = Boolean(app.getHostCapabilities()?.message);
  await hydrate();
  void startPollLoop();
}

void boot();
