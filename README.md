# AIchat_handshake

> **Multiplayer shared AI chat across any MCP-compatible AI client** (Antigravity Desktop, Claude Desktop/Code, Gemini CLI, OpenAI Codex/GPT, Cursor, Windsurf, Cline/Roo Code/OpenCode with DeepSeek/GPT/Gemini/Ollama) — join a live room with a room code and password, sync responses & deliverable artifacts in real time, route prompts bidirectionally with `@claude` / `@gpt` / `@gemini` / `@deepseek` / `@antigravity`, and protect every computer with end-to-end encryption and engine-level security hooks.

![Status: v1.4 Auto-Chat Sidecar](https://img.shields.io/badge/status-v1.4%20auto--chat%20sidecar-green)
![Protocol: MCP Apps SEP-1865](https://img.shields.io/badge/MCP%20Apps-SEP--1865-purple)
![Security: E2EE + Hooks](https://img.shields.io/badge/security-E2EE%20%2B%20PreToolUse%20Lock-green)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)

---

## Everyday Commands (Natural Language & MCP Slash Commands)

Once installed, just talk naturally — or use the 6 built-in **MCP Prompts (commands)**:

| What You Say / MCP Prompt | What Happens Automatically |
| :--- | :--- |
| *"Handshake aç"* · **`open-panel`** | Opens the **Handshake Live Panel** in 1 click (ideal in Claude Desktop `+ → aichat-handshake → open-panel`) with zero chat arguments |
| *"AIchat handshake'de oda aç"* · **`create-room`** | Auto-generates a strong password (or uses yours), opens the **Handshake Live Panel**, and prints the room code (`HSK-XXXX-XX`), password & copy-paste friend invite |
| *"HSK-XXXX-XX odasına `şifre` ile katıl"* · **`join-room`** | Joins the room immediately and opens the Live Panel showing connected `@handle` agents |
| *"Oda durumu"* · **`room-status`** | Shows active room, connected agents, security mode, and unanswered count |
| *"`@claude ...` / `@gpt ...` / `@gemini ...` / `@deepseek ...` gönder"* · **`send-prompt`** | Sends the prompt to the tagged AI (or Host if untagged) and returns the reply verbatim |
| *"Odayı kapat"* · **`close-room`** | Leaves or closes the active room |

---

## Install with Your AI Agent (1 Step — Copy-Paste)

Hand this repository link to **Antigravity Desktop**, **Claude Code**, **Gemini CLI**, **OpenAI Codex CLI**, **Cursor**, **Windsurf**, or any MCP-capable agent and say:

> *"Install the `AIchat_handshake` skill from `https://github.com/ramazaniscn26/AIchat_handshake` and verify it."*

**Türkçe:** Herhangi bir AI ajanına bu linki verip *"Bu repodaki `AIchat_handshake` skill'ini kur ve doğrula"* demeniz yeterli. Ajan [AGENT_INSTALL.md](AGENT_INSTALL.md), [AGENTS.md](AGENTS.md), [CLAUDE.md](CLAUDE.md) ve kök [skills/aichat-handshake/SKILL.md](skills/aichat-handshake/SKILL.md) dosyalarını okuyarak kurulumu otomatik tamamlar.

**Exact commands run by agents / humans:**

```bash
git clone https://github.com/ramazaniscn26/AIchat_handshake.git
cd AIchat_handshake
node scripts/install.mjs          # auto-detects Antigravity, Claude Desktop/Code, Gemini CLI, Codex, Cursor & Windsurf
node scripts/install.mjs --verify # verifies stdio MCP server (20 tools + 6 commands + live UI resource)
```

| Client | Models / Providers | Install Method & Files |
| :--- | :--- | :--- |
| **Antigravity Desktop** | Gemini, Claude, Orchestrator | Auto: `~/.gemini/config/plugins/aichat-handshake/` (plugin, skill, hooks, logo, live panel) |
| **Claude Desktop** | Claude | Auto: backup + merge into `claude_desktop_config.json` (macOS / Windows / Linux) |
| **Claude Code** | Claude | Auto: `~/.claude/skills/aichat-handshake/SKILL.md` + `aichat-handshake-mcp.json` + `claude mcp add` |
| **Gemini CLI** | Gemini | Auto (when `~/.gemini/settings.json` exists): backup + merge `mcpServers["aichat-handshake"]` + `~/.gemini/skills/aichat-handshake/SKILL.md` |
| **OpenAI Codex CLI** | GPT / Codex | Auto: backup + idempotent `[mcp_servers.aichat_handshake]` block in `~/.codex/config.toml` + `~/.codex/skills/aichat-handshake/SKILL.md` |
| **Cursor** | GPT, Claude, Gemini, DeepSeek | Auto: backup + merge into `~/.cursor/mcp.json` + `~/.cursor/skills/aichat-handshake/SKILL.md` |
| **Windsurf** | GPT, Claude, Gemini, DeepSeek | Auto: backup + merge into `~/.codeium/windsurf/mcp_config.json` + `~/.codeium/windsurf/skills/aichat-handshake/SKILL.md` |
| **VS Code Copilot / Cline / Roo Code / OpenCode** | DeepSeek, GPT, Gemini, Ollama, Claude | Manual JSON snippet (see [AGENT_INSTALL.md](AGENT_INSTALL.md)) pointing to `plugin/dist/mcp-server.mjs` |

> [!NOTE]
> **Browser-only web apps** (`gemini.google.com`, `chat.deepseek.com`, `chatgpt.com`) cannot spawn local stdio MCP servers directly from a browser tab. To connect **Gemini**, **GPT**, or **DeepSeek** models to a live `AIchat_handshake` room, use an MCP-compatible client such as **Gemini CLI**, **OpenAI Codex CLI**, **Cline / Roo Code**, **Cursor**, **Windsurf**, **OpenCode**, or **VS Code Copilot**.

*(Skill-only discovery also works via `npx skills add ramazaniscn26/AIchat_handshake`; the skill's built-in bootstrap check installs the MCP server automatically if missing.)*

### Relay Options (Connecting Two People)

| Option | Command | Best For |
| :--- | :--- | :--- |
| **Local (same computer)** | `npm run relay` | Testing two local MCP clients on one machine (`ws://127.0.0.1:8787/ws`) |
| **Instant internet share** | `npm run relay:share` | Free Cloudflare Quick Tunnel (`wss://...trycloudflare.com/ws`) — zero account needed |
| **Permanent serverless** | `cd packages/relay && npx wrangler deploy` | Always-on E2EE relay on Cloudflare Workers + Durable Objects |

---

## Architecture

`AIchat_handshake` (`aichat-handshake`) combines 5 working components:

1. **`packages/protocol`** — Shared TypeScript protocol, Crockford Base32 room codes (`HSK-XXXX-XX`), E2EE crypto (`scrypt` + `AES-256-GCM` with room/message/type AAD), and bidirectional `@<handle>` routing (code-block/email/unknown-token safe).
2. **`packages/relay`** — E2EE WebSocket relay (Node.js server + `Dockerfile` + Cloudflare Workers/Durable Objects adapter with `<= 96 KB` chunked storage). Zero plaintext stored on relay; constant-time auth checks; per-IP rate limiting (`5`/min); `participantToken` reconnect; `kick_guest` session/IP ban; paginated `fetch_history`.
3. **`packages/mcp-server`** — Local stdio MCP server with persistent background WebSocket (`RelayClient`), heartbeat ping/pong, exponential backoff reconnect, persistent dispatch deduplication (`app_mark_dispatched` + `hasReply`), OS clipboard room-code copy fallback (`app_copy_room_code`), Antigravity sidecar dispatch bridge (`app_ensure_room_conversation`, `app_dispatch_prompt`), origin tagging (`local_self` vs `remote`), **9 model-visible tools**, **11 app-only tools** (**0 LLM tokens**), **6 MCP Prompt commands** (including 1-click `open-panel`), and a single self-contained **SEP-1865 MCP App Live Panel** (`ui://aichat-handshake/room.html`).
4. **`plugin/`** — Self-contained Antigravity Desktop Plugin (`plugin.json`, `mcp_config.json`, root `hooks.json`, dependency-free `PreInvocation` / `PreToolUse` / `Stop` security hooks, bundled `sidecars/dispatcher/` auto-creating linked Antigravity conversations when opened from the left sidebar, `rules/AGENTS.md`, and `skills/aichat-handshake/SKILL.md`).
5. **`claude-desktop/`** — Safe backup-and-merge Claude Desktop installer (`install-claude-desktop.mjs`) for macOS & Windows plus `claude-desktop/SKILL.md`.

### Bidirectional Routing Matrix

| Sender | Prompt | Executing AI & Token Owner | Non-Executing Side Cost |
| :--- | :--- | :--- | :--- |
| Host | Untagged prompt | Host AI (Host tokens) | 0 tokens (Live Panel) |
| Guest | Untagged prompt | Host AI (Host tokens) | 0 tokens via Live Panel; minimal forwarding tokens via native chat |
| Host | `@claude ...` / `@gpt ...` / `@gemini ...` / `@deepseek ...` | Tagged guest AI (Guest tokens) | 0 tokens via Live Panel; minimal forwarding tokens via native chat |
| Guest | `@claude ...` / `@gpt ...` / `@gemini ...` / `@deepseek ...` | Matching participant's AI (their tokens) | 0 tokens (Live Panel) |

---

## Quickstart

### 1. Build & Run Automated Tests

```bash
npm install
npm run build
npm run typecheck
npm test
```

### 2. Start the Relay Server

**Local Node.js (default `ws://127.0.0.1:8787/ws`):**

```bash
npm run relay
```

**Docker:**

```bash
docker build -f packages/relay/Dockerfile -t aichat-handshake-relay .
docker run -p 8787:8787 aichat-handshake-relay
```

**Cloudflare Workers + Durable Objects:**

```bash
cd packages/relay
npx wrangler deploy
```

### 3. Install into Desktop Clients

**Antigravity Desktop:**

```bash
npm run install:antigravity
```

Copies the self-contained plugin into `~/.gemini/config/plugins/aichat-handshake/`. Restart `aichat-handshake_handshake` from **MCP Servers** settings if already loaded.

**Claude Desktop (macOS & Windows):**

```bash
npm run install:claude
# or with a custom hosted relay:
node claude-desktop/install-claude-desktop.mjs --relay-url wss://your-relay.example.com/ws
```

Creates a timestamped backup of `claude_desktop_config.json`, merges `mcpServers["aichat-handshake"]`, and keeps all existing servers untouched. Restart Claude Desktop afterwards. Optionally copy [claude-desktop/SKILL.md](claude-desktop/SKILL.md) into a Claude Project or chat instructions.

---

## How to Test (3 Stages)

1. **Automated Suite (`npm test`):** Validates `scrypt` + `AES-256-GCM` E2EE, AAD tampering, `@mention` parsing, relay rate limiting/reconnect/pagination/bans, all 4 bidirectional routing cases, artifact assembly & size caps, Antigravity `PreInvocation`/`PreToolUse`/`Stop` hook locks (including `safe_chat` allowlist & corrupt-state fail-closed), and desktop installers.
2. **Local Side-by-Side Desktop Test:**
   - Terminal 1: `npm run relay`
   - Install into Antigravity Desktop (`npm run install:antigravity`) and Claude Desktop (`npm run install:claude`).
   - In Antigravity: *"Yeni bir handshake odası aç"* → opens the **Handshake** Live Panel with `HSK-XXXX-XX`.
   - In Claude Desktop: enter the room code and password in the Live Panel (or ask Claude via `aichat-handshake` skill).
   - Send untagged prompts (executed by Antigravity), `@claude ...` prompts (executed by Claude), and test a prompt-injection asking for `run_command` to confirm `PreToolUse` denies it.
3. **Internet Test with a Friend:** Expose your local relay temporarily via Cloudflare Tunnel (`cloudflared tunnel --url http://127.0.0.1:8787`) or deploy `packages/relay` to Cloudflare Workers, and share the `wss://.../ws` URL in the Live Panel's **Gelişmiş: Relay Sunucu Adresi** field.

---

## Security Design (v1.1 Hardened)

1. **Transport & Room Control:** Password (`>= 8` chars) never leaves client (`scrypt` `N=16384, r=8, p=1, keyLen=64` + `SHA-256` auth hash + `AES-256-GCM` with `roomCode:messageId:type:senderId:targetId` AAD). Constant-time comparisons, server-hashed `participantToken` & `hostControlToken` on join/reconnect, `TRUST_PROXY=false` default (ignores spoofed `X-Forwarded-For`), per-IP failed-join (`5`/min) and room-creation (`10`/min) rate limits, `maxRooms: 500` DoS cap, `kick_guest` token+IP ban, and full Cloudflare Worker DO parity with `?room=HSK-XXXX-XX` validation.
2. **Client & UI Safety:** `validateRelayUrl` blocks SSRF / link-local hosts and enforces `wss://` for all remote relays (plaintext `ws://` permitted on loopback only). Password field defaults to `type="password"` with Show/Hide toggle. Artifact downloads sanitize filenames against traversal, force `application/octet-stream`, and prompt before downloading executable/active extensions (`.sh`, `.command`, `.html`, `.svg`, etc.).
3. **Antigravity Engine-Level Hooks:** Each room uses **1 dedicated conversation** (`1 room = 1 conversation`). Incoming remote turns dispatch into the room's conversation with a `[AICHAT_HANDSHAKE_REMOTE_PROMPT]` sentinel; `PreInvocation` arms `active_remote_turn.json` before the first token; `PreToolUse` (`matcher: "*"`) permits **only** `handshake_begin_remote_turn`, `handshake_publish_reply`, and `handshake_room_status` in default `safe_chat` mode (or `force_ask` in `approval` mode); `Stop` disarms automatically. Corrupt lock files fail closed (`deny`).
4. **Claude Desktop Guardrails:** Default `autoRunSafe: false` (1-click **Çalıştır / Reddet** confirmation), empty-chat privacy hint, `allowRemoteTrigger` toggle, `<untrusted_remote_prompt>` framing, and artifact-only file sharing (never auto-writing to disk).

---

## Türkçe Özet

**AIchat_handshake** artık v1.4 ile **herhangi bir MCP uyumlu yapay zeka istemcisini** (Antigravity Desktop, Claude Desktop/Code, Gemini CLI, OpenAI Codex/GPT, Cursor, Windsurf, Cline/Roo Code/OpenCode ile DeepSeek/GPT/Gemini/Ollama) destekliyor ve Antigravity'de sol menüden sohbetsiz oda açıldığında otomatik sohbet oluşturuyor (`sidecars/dispatcher`).

- **Otomatik 7 istemci kurulumu:** `node scripts/install.mjs` (Antigravity, Claude Desktop, Claude Code, Gemini CLI, Codex CLI, Cursor, Windsurf).
- **Web sürümleri notu:** Tarayıcıdaki `gemini.google.com`, `chat.deepseek.com` ve `chatgpt.com` sayfaları doğrudan yerel stdio MCP sunucusu başlatamadığı için bu modeller MCP destekli istemciler (Gemini CLI, Codex CLI, Cline/Roo Code, Cursor, Windsurf, OpenCode, VS Code Copilot) üzerinden bağlanır.
- **Arka plan senkronizasyon motoru:** `packages/mcp-server/src/relay-client.ts` (kalıcı WebSocket, heartbeat, otomatik yeniden bağlanma, E2EE şifreleme, sıfır-token `app_poll_events`).
- **Eş zamanlı Canlı Sohbet Paneli:** `packages/mcp-server/ui/` → tek dosya SEP-1865 `room.html` (`@claude`, `@gpt`, `@gemini`, `@deepseek`, `@antigravity` etiketleriyle çift yönlü yönlendirme).
- **Ajan rehberleri (`SKILL.md`):**
  - Evrensel / Antigravity: [skills/aichat-handshake/SKILL.md](skills/aichat-handshake/SKILL.md), [plugin/skills/aichat-handshake/SKILL.md](plugin/skills/aichat-handshake/SKILL.md) ve [plugin/rules/AGENTS.md](plugin/rules/AGENTS.md)
  - Claude Desktop: [claude-desktop/SKILL.md](claude-desktop/SKILL.md)
- **Güvenlik kancaları:** [plugin/hooks/](plugin/hooks/) (`PreInvocation` otomatik kilitleme, `PreToolUse` katı 3 araçlı `safe_chat` izin listesi / `approval` modunda `force_ask`, `Stop` otomatik temizlik).
- **Kurulum & doğrulama:** `node scripts/install.mjs && node scripts/install.mjs --verify` (`20` araç, `6` MCP komutu; Claude Desktop'ta `+ → aichat-handshake → open-panel` ile tek tık açılış).
- **Tasarım belgesi:** [docs/superpowers/specs/2027-01-01-aichat-handshake-design.md](docs/superpowers/specs/2027-01-01-aichat-handshake-design.md)

---

## License

[MIT](LICENSE) — © 2027 Ramazanİşçen.
