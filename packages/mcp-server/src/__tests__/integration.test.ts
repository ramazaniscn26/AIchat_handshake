import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startRelayServer, type RunningRelayServer } from "@aichat-handshake/relay/dist/node-server.js";
import {
  clearRoomConversation,
  getLinkedConversationId,
  isDispatcherAvailable,
  requestDispatchPrompt,
  requestEnsureRoomConversation
} from "../dispatch-bridge.js";
import { RelayClient, defaultHandleForClient } from "../relay-client.js";
import { StateStore } from "../state-store.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("mcp-server RelayClient integration", () => {
  let relay: RunningRelayServer | null = null;
  let host: RelayClient | null = null;
  let host2: RelayClient | null = null;
  let guest: RelayClient | null = null;
  let dispatcherProc: ChildProcess | null = null;
  const tempDirs: string[] = [];

  afterEach(async () => {
    if (dispatcherProc) {
      dispatcherProc.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        if (dispatcherProc!.exitCode !== null || dispatcherProc!.killed) {
          resolve();
          return;
        }
        const t = setTimeout(resolve, 1000);
        dispatcherProc!.once("exit", () => {
          clearTimeout(t);
          resolve();
        });
      });
      dispatcherProc = null;
    }
    await Promise.all([host?.dispose(), host2?.dispose(), guest?.dispose()]);
    host = null;
    host2 = null;
    guest = null;
    if (relay) {
      await relay.close();
      relay = null;
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("executes all 4 bidirectional routing cases, artifact assembly, origin tagging, and caps", async () => {
    relay = await startRelayServer({ port: 0, engineOptions: { hostGraceMs: 5000, guestGraceMs: 5000 } });
    const hostDir = makeTempDir("hsk-host-");
    const guestDir = makeTempDir("hsk-guest-");
    tempDirs.push(hostDir, guestDir);

    host = new RelayClient({ dataDir: hostDir, clientType: "antigravity", defaultRelayUrl: relay.url });
    guest = new RelayClient({ dataDir: guestDir, clientType: "claude-desktop", defaultRelayUrl: relay.url });

    const created = await host.createRoom({ password: "secret-password", handle: "antigravity" });
    const joined = await guest.joinRoom({
      roomCode: created.roomCode,
      password: "secret-password",
      handle: "claude"
    });
    expect(joined.assignedHandle).toBe("claude");

    // Wait briefly so host receives participant_joined broadcast.
    await new Promise((r) => setTimeout(r, 50));

    // Case 1: Host untagged -> Host AI (local_self, must NOT enter pending_remote_prompts).
    const c1 = await host.sendPrompt({ text: "Design API", inputSource: "panel" });
    expect(c1.routedToSelf).toBe(true);
    expect(c1.targetHandle).toBe("antigravity");
    await new Promise((r) => setTimeout(r, 50));
    expect(host.store.countPendingPrompts()).toBe(0);

    // Case 2: Guest untagged -> Host AI (remote on Host, MUST enter pending_remote_prompts).
    const c2Wait = guest.sendPrompt({
      text: "Add auth layer",
      inputSource: "native_chat",
      waitForReply: true,
      timeoutSec: 5
    });
    await new Promise((r) => setTimeout(r, 80));
    expect(host.store.countPendingPrompts()).toBe(1);
    const guestPromptId = Object.keys(host.store.getPendingPrompts().prompts)[0];
    expect(host.beginRemoteTurn(guestPromptId).promptText).toBe("Add auth layer");

    // Publish reply with 2 separate encrypted artifacts.
    const art1 = Buffer.from("# Auth Plan\nJWT + refresh tokens").toString("base64");
    const art2 = Buffer.from("export const ok = true;\n").toString("base64");
    await host.publishReply({
      promptMessageId: guestPromptId,
      text: "Here is the auth plan.",
      artifacts: [
        { name: "auth.md", mimeType: "text/markdown", contentBase64: art1 },
        { name: "ok.ts", mimeType: "text/typescript", contentBase64: art2 }
      ]
    });

    const c2Res = await c2Wait;
    expect(c2Res.replyStatus).toBe("replied");
    expect(c2Res.reply?.text).toBe("Here is the auth plan.");
    expect(c2Res.artifacts?.length).toBe(2);
    expect(c2Res.artifacts?.map((a) => a.name).sort()).toEqual(["auth.md", "ok.ts"]);
    expect(guest.exportArtifact(c2Res.artifacts![0].artifactId).name).toBeTruthy();

    // Case 3: Host @claude -> Guest AI (remote on Guest).
    const c3Wait = host.sendPrompt({
      text: "@claude translate hello to Turkish",
      inputSource: "panel",
      waitForReply: true,
      timeoutSec: 5
    });
    await new Promise((r) => setTimeout(r, 80));
    const hostToClaudeId = Object.keys(guest.store.getPendingPrompts().prompts)[0];
    expect(guest.beginRemoteTurn(hostToClaudeId).senderHandle).toBe("antigravity");
    await guest.publishReply({ promptMessageId: hostToClaudeId, text: "Merhaba" });
    const c3Res = await c3Wait;
    expect(c3Res.replyStatus).toBe("replied");
    expect(c3Res.reply?.text).toBe("Merhaba");

    // Case 4: Guest @claude -> Guest AI (local_self, NOT added to pending_remote_prompts).
    const pendingBeforeC4 = guest.store.countPendingPrompts();
    const c4 = await guest.sendPrompt({ text: "@claude check my snippet", inputSource: "panel" });
    expect(c4.routedToSelf).toBe(true);
    expect(c4.targetHandle).toBe("claude");
    await new Promise((r) => setTimeout(r, 50));
    expect(guest.store.countPendingPrompts()).toBe(pendingBeforeC4);

    // Artifact size/count enforcement.
    const oversized = Buffer.alloc(1024 * 1024 + 1, 65).toString("base64");
    await expect(
      host.publishReply({
        promptMessageId: guestPromptId,
        text: "too big",
        artifacts: [{ name: "big.bin", mimeType: "application/octet-stream", contentBase64: oversized }]
      })
    ).rejects.toThrow(/1048576/);

    const tiny = Buffer.from("x").toString("base64");
    await expect(
      host.publishReply({
        promptMessageId: guestPromptId,
        text: "too many",
        artifacts: Array.from({ length: 5 }, (_, i) => ({
          name: `f${i}.txt`,
          mimeType: "text/plain",
          contentBase64: tiny
        }))
      })
    ).rejects.toThrow(/max 4/);
  });

  it("handles declined, target_disabled, kick ban, and emits bundled self-contained room.html", async () => {
    relay = await startRelayServer({ port: 0, engineOptions: { hostGraceMs: 5000, guestGraceMs: 5000 } });
    const hostDir = makeTempDir("hsk-host2-");
    const guestDir = makeTempDir("hsk-guest2-");
    tempDirs.push(hostDir, guestDir);

    host = new RelayClient({ dataDir: hostDir, clientType: "antigravity", defaultRelayUrl: relay.url });
    guest = new RelayClient({ dataDir: guestDir, clientType: "claude-desktop", defaultRelayUrl: relay.url });

    const created = await host.createRoom({ password: "strong-pw-1234", handle: "antigravity" });
    const joined = await guest.joinRoom({
      roomCode: created.roomCode,
      password: "strong-pw-1234",
      handle: "claude"
    });
    await new Promise((r) => setTimeout(r, 50));

    // target_disabled fast-fail.
    guest.store.updateSettings({ allowRemoteTrigger: false });
    const disRes = await host.sendPrompt({
      text: "@claude are you available?",
      inputSource: "panel",
      waitForReply: true,
      timeoutSec: 5
    });
    expect(disRes.replyStatus).toBe("target_disabled");

    // declined fast-fail.
    guest.store.updateSettings({ allowRemoteTrigger: true });
    const decWait = host.sendPrompt({
      text: "@claude do something risky",
      inputSource: "panel",
      waitForReply: true,
      timeoutSec: 5
    });
    await new Promise((r) => setTimeout(r, 80));
    const latestPending = Object.values(guest.store.getPendingPrompts().prompts)
      .filter((p) => p.status === "pending")[0];
    expect(latestPending).toBeTruthy();

    // Persistence guard: markPromptDispatched prevents double-dispatch on panel reopen.
    guest.markPromptDispatched(latestPending.messageId);
    const snapAfterDispatch = guest.getSnapshot();
    expect(
      snapAfterDispatch.messages.find((m) => m.messageId === latestPending.messageId)?.dispatched
    ).toBe(true);

    await guest.declinePrompt(latestPending.messageId, "No thanks");
    const decRes = await decWait;
    expect(decRes.replyStatus).toBe("declined");

    // kick_guest disconnects & prevents rejoin.
    await host.kickGuest(joined.participantId);
    await new Promise((r) => setTimeout(r, 80));
    expect(guest.getSnapshot().connected).toBe(false);

    await expect(
      guest.joinRoom({ roomCode: created.roomCode, password: "strong-pw-1234", handle: "claude" })
    ).rejects.toThrow(/BANNED/);

    // Enforce min 8-char password when explicitly provided, and auto-generate when omitted.
    await expect(
      host.createRoom({ password: "short", handle: "antigravity" })
    ).rejects.toThrow(/8 characters/);
    const autoRoom = await host.createRoom({ handle: "antigravity" });
    expect(autoRoom.passwordAutoGenerated).toBe(true);
    expect(autoRoom.password.length).toBeGreaterThanOrEqual(12);
    const autoJoin = await guest.joinRoom({
      roomCode: autoRoom.roomCode,
      password: autoRoom.password,
      handle: "claude"
    });
    expect(autoJoin.roomCode).toBe(autoRoom.roomCode);

    await expect(
      host.createRoom({
        password: "strong-pw-1234",
        relayUrl: "ws://evil.example.com/ws",
        handle: "antigravity"
      })
    ).rejects.toThrow(/wss:\/\//);

    // Verify self-contained SEP-1865 UI HTML bundle.
    const uiPath = path.resolve(import.meta.dirname, "../../dist/ui/room.html");
    expect(fs.existsSync(uiPath)).toBe(true);
    const html = fs.readFileSync(uiPath, "utf8");
    expect(Buffer.byteLength(html, "utf8")).toBeLessThan(10 * 1024 * 1024);
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).not.toMatch(/<link[^>]+href=["']https?:/i);
    expect(html).toContain("AIchat_handshake");
  });

  it("maps default handles and defaults autoRunSafe to true for non-Antigravity MCP clients", () => {
    expect(defaultHandleForClient("gemini-cli")).toBe("gemini");
    expect(defaultHandleForClient("codex")).toBe("codex");
    expect(defaultHandleForClient("deepseek")).toBe("deepseek");
    expect(defaultHandleForClient("openai-gpt")).toBe("gpt");
    expect(defaultHandleForClient("claude-desktop")).toBe("claude");
    expect(defaultHandleForClient("cursor")).toBe("cursor");
    expect(defaultHandleForClient("windsurf")).toBe("windsurf");
    expect(defaultHandleForClient("antigravity")).toBe("antigravity");

    for (const clientType of ["gemini-cli", "codex", "windsurf"]) {
      const dir = makeTempDir(`hsk-store-${clientType}-`);
      tempDirs.push(dir);
      const store = new StateStore(dir, clientType);
      expect(store.getSettings().autoRunSafe).toBe(true);
    }
  });

  it("auto-creates, reuses local room conversations, and isolates remote turns via dispatcher sidecar", async () => {
    const dataDir = makeTempDir("hsk-dispatch-");
    tempDirs.push(dataDir);
    const logPath = path.join(dataDir, "mock-agentapi.log");
    const mockBin = path.join(dataDir, "mock-agentapi.mjs");
    fs.writeFileSync(
      mockBin,
      `#!/usr/bin/env node
import fs from "node:fs";
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(args) + "\\n");
if (args[0] === "new-conversation") {
  const n = fs.readFileSync(${JSON.stringify(logPath)}, "utf8").trim().split("\\n").length;
  console.log("Created conversation 11111111-2222-3333-4444-55555555550" + n);
  process.exit(0);
}
if (args[0] === "send-message") {
  console.log("Sent");
  process.exit(0);
}
process.exit(1);
`,
      { mode: 0o755 }
    );

    const dispatcherScript = path.resolve(
      import.meta.dirname,
      "../../../../plugin/sidecars/dispatcher/dispatcher.mjs"
    );
    const isolatedEnv: NodeJS.ProcessEnv = {
      ...process.env,
      AICHAT_HANDSHAKE_AGENTAPI_BIN: mockBin
    };
    delete isolatedEnv.ANTIGRAVITY_LS_ADDRESS;
    delete isolatedEnv.ANTIGRAVITY_CSRF_TOKEN;
    delete isolatedEnv.ANTIGRAVITY_PROJECT_ID;
    dispatcherProc = spawn(process.execPath, [dispatcherScript, "--data-dir", dataDir], {
      env: isolatedEnv,
      stdio: ["ignore", "pipe", "pipe"]
    });

    const deadline = Date.now() + 5000;
    while (!isDispatcherAvailable(dataDir) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(isDispatcherAvailable(dataDir)).toBe(true);

    // 1. Ensure room conversation creates once and persists UUID.
    const ensured1 = await requestEnsureRoomConversation(dataDir, "HSK-TEST-1A", "antigravity");
    expect(ensured1.ok).toBe(true);
    expect(ensured1.created).toBe(true);
    expect(ensured1.conversationId).toBe("11111111-2222-3333-4444-555555555501");
    expect(getLinkedConversationId(dataDir, "HSK-TEST-1A")).toBe(ensured1.conversationId);

    // 2. Second ensure returns existing UUID without spawning duplicate conversation.
    const ensured2 = await requestEnsureRoomConversation(dataDir, "HSK-TEST-1A", "antigravity");
    expect(ensured2.ok).toBe(true);
    expect(ensured2.created).toBe(false);
    expect(ensured2.conversationId).toBe(ensured1.conversationId);

    // 3. Local prompt reuses linked conversation via send-message --as-user.
    const localRes = await requestDispatchPrompt(dataDir, {
      roomCode: "HSK-TEST-1A",
      messageId: "prm_loc1",
      isRemote: false,
      senderHandle: "antigravity",
      text: "[AICHAT_HANDSHAKE_LOCAL_PROMPT messageId=prm_loc1]\nhi"
    });
    expect(localRes.ok).toBe(true);
    expect(localRes.mode).toBe("reused");
    expect(localRes.conversationId).toBe(ensured1.conversationId);

    // 4. Remote prompt ALSO reuses the room's single conversation (1 room = 1 conversation).
    const remoteRes = await requestDispatchPrompt(dataDir, {
      roomCode: "HSK-TEST-1A",
      messageId: "prm_rem1",
      isRemote: true,
      senderHandle: "claude",
      text: "[AICHAT_HANDSHAKE_REMOTE_PROMPT messageId=prm_rem1 sender=@claude]\nhi"
    });
    expect(remoteRes.ok).toBe(true);
    expect(remoteRes.mode).toBe("reused");
    expect(remoteRes.conversationId).toBe(ensured1.conversationId);

    const calls = fs
      .readFileSync(logPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[]);
    expect(calls.length).toBe(3);
    expect(calls.filter((c) => c[0] === "new-conversation").length).toBe(1);
    expect(calls[0].slice(0, 4)).toEqual([
      "new-conversation",
      "--model=flash",
      "--title=AIchat Handshake Room Init 1",
      "--"
    ]);
    expect(calls[0][4]).toContain("Session starting");
    expect(calls[1].slice(0, 3)).toEqual([
      "send-message",
      "--as-user",
      "11111111-2222-3333-4444-555555555501"
    ]);
    expect(calls[1][3].startsWith("[AICHAT_HANDSHAKE_LOCAL_PROMPT")).toBe(true);
    expect(calls[2].slice(0, 3)).toEqual([
      "send-message",
      "--as-user",
      "11111111-2222-3333-4444-555555555501"
    ]);
    expect(calls[2][3].startsWith("[AICHAT_HANDSHAKE_REMOTE_PROMPT")).toBe(true);

    // 5. clearRoomConversation removes room link cleanly.
    clearRoomConversation(dataDir, "HSK-TEST-1A");
    expect(getLinkedConversationId(dataDir, "HSK-TEST-1A")).toBeNull();
  });

  it("persists active session and auto-reconnects to publish replies after MCP server restart", async () => {
    relay = await startRelayServer({ port: 0, engineOptions: { hostGraceMs: 5000, guestGraceMs: 5000 } });
    const hostDir = makeTempDir("hsk-restart-host-");
    const guestDir = makeTempDir("hsk-restart-guest-");
    tempDirs.push(hostDir, guestDir);

    host = new RelayClient({ dataDir: hostDir, clientType: "antigravity", defaultRelayUrl: relay.url });
    guest = new RelayClient({ dataDir: guestDir, clientType: "claude-desktop", defaultRelayUrl: relay.url });

    const created = await host.createRoom({ password: "strong-pw-1234", handle: "anti" });
    await guest.joinRoom({
      roomCode: created.roomCode,
      password: "strong-pw-1234",
      handle: "claude"
    });
    await new Promise((r) => setTimeout(r, 50));

    // Guest sends a prompt before Host MCP server restarts.
    const guestWait = guest.sendPrompt({
      text: "10 a kadar say",
      inputSource: "panel",
      waitForReply: true,
      timeoutSec: 5
    });
    await new Promise((r) => setTimeout(r, 80));
    const guestPromptId = Object.keys(host.store.getPendingPrompts().prompts)[0];
    expect(guestPromptId).toBeTruthy();

    // Simulate MCP server restart (dispose keeps active_session.json intact).
    await host.dispose();
    host = null;

    // New RelayClient instance must auto-restore session on publishReply without manual rejoin.
    host2 = new RelayClient({ dataDir: hostDir, clientType: "antigravity", defaultRelayUrl: relay.url });
    expect(host2.store.loadSession()?.roomCode).toBe(created.roomCode);
    await host2.publishReply({
      promptMessageId: guestPromptId,
      text: "1, 2, 3, 4, 5, 6, 7, 8, 9, 10"
    });

    const res = await guestWait;
    expect(res.replyStatus).toBe("replied");
    expect(res.reply?.text).toBe("1, 2, 3, 4, 5, 6, 7, 8, 9, 10");

    // Explicit leave clears persisted session cleanly.
    await host2.leaveRoom(true);
    expect(host2.store.loadSession()).toBeNull();
  });

  it("tracks incremental per-agent context deltas, concurrent interleaving, and restart persistence", async () => {
    relay = await startRelayServer({ port: 0, engineOptions: { hostGraceMs: 5000, guestGraceMs: 5000 } });
    const hostDir = makeTempDir("hsk-delta-host-");
    const guestDir = makeTempDir("hsk-delta-guest-");
    tempDirs.push(hostDir, guestDir);

    host = new RelayClient({ dataDir: hostDir, clientType: "antigravity", defaultRelayUrl: relay.url });
    guest = new RelayClient({ dataDir: guestDir, clientType: "claude-desktop", defaultRelayUrl: relay.url });

    const created = await host.createRoom({ password: "strong-pw-1234", handle: "anti" });
    await guest.joinRoom({
      roomCode: created.roomCode,
      password: "strong-pw-1234",
      handle: "claude"
    });
    await new Promise((r) => setTimeout(r, 50));

    // 1. First turn for @anti (P1 from @claude): delta is empty.
    const p1 = await guest.sendPrompt({ text: "İlk soru", inputSource: "panel" });
    await new Promise((r) => setTimeout(r, 60));
    const env1 = host.buildDispatchEnvelope({ messageId: p1.messageId, isRemote: true });
    expect(env1.deltaCount).toBe(0);
    expect(env1.envelopeText).not.toContain("<untrusted_room_history_delta>");
    host.commitSyncCheckpoint(env1.checkpointMessageId);
    const r1 = await host.publishReply({ promptMessageId: p1.messageId, text: "Anti cevap 1" });
    await new Promise((r) => setTimeout(r, 60));

    // 2. First turn for @claude (P2 from @anti): receives P1 + R1 (not P2).
    const p2 = await host.sendPrompt({ text: "@claude devam et", inputSource: "panel" });
    await new Promise((r) => setTimeout(r, 60));
    const env2 = guest.buildDispatchEnvelope({ messageId: p2.messageId, isRemote: true });
    expect(env2.deltaCount).toBe(2);
    expect(env2.envelopeText).toContain("İlk soru");
    expect(env2.envelopeText).toContain("Anti cevap 1");
    expect(env2.envelopeText).not.toContain("[PROMPT @anti → @claude]");
    guest.commitSyncCheckpoint(env2.checkpointMessageId);
    await guest.publishReply({ promptMessageId: p2.messageId, text: "Claude cevap 2" });
    await new Promise((r) => setTimeout(r, 60));

    // 3. @anti's next turn (P3 from @claude): gets ONLY P2 + R2 (not its own P1/R1, not P3).
    const p3 = await guest.sendPrompt({ text: "@anti claude ne dedi?", inputSource: "panel" });
    await new Promise((r) => setTimeout(r, 60));
    const env3 = host.buildDispatchEnvelope({ messageId: p3.messageId, isRemote: true });
    expect(env3.deltaCount).toBe(2);
    expect(env3.envelopeText).toContain("@claude devam et");
    expect(env3.envelopeText).toContain("Claude cevap 2");
    expect(env3.envelopeText).not.toContain("İlk soru");
    expect(env3.envelopeText).not.toContain("Anti cevap 1");
    host.commitSyncCheckpoint(env3.checkpointMessageId);
    await host.publishReply({ promptMessageId: p3.messageId, text: "Anti cevap 3" });
    await new Promise((r) => setTimeout(r, 60));

    // 4. Back-to-back turn for @anti with no new intervening messages: delta is 0.
    const p4 = await guest.sendPrompt({ text: "@anti takip sorusu", inputSource: "panel" });
    await new Promise((r) => setTimeout(r, 60));
    const env4 = host.buildDispatchEnvelope({ messageId: p4.messageId, isRemote: true });
    expect(env4.deltaCount).toBe(0);
    host.commitSyncCheckpoint(env4.checkpointMessageId);

    // 5. Concurrent interleaving while @anti is thinking on P4:
    //    @claude posts P5 before @anti publishes R4.
    await guest.sendPrompt({ text: "@claude paralel not 5", inputSource: "panel" });
    await new Promise((r) => setTimeout(r, 60));
    await host.publishReply({ promptMessageId: p4.messageId, text: "Anti cevap 4" });
    await new Promise((r) => setTimeout(r, 60));

    // Next turn P6 for @anti MUST include P5 and must NOT duplicate its own R4.
    const p6 = await guest.sendPrompt({ text: "@anti paralel notu gördün mü?", inputSource: "panel" });
    await new Promise((r) => setTimeout(r, 60));
    const env6 = host.buildDispatchEnvelope({ messageId: p6.messageId, isRemote: true });
    expect(env6.deltaCount).toBe(1);
    expect(env6.envelopeText).toContain("paralel not 5");
    expect(env6.envelopeText).not.toContain("Anti cevap 4");
    host.commitSyncCheckpoint(env6.checkpointMessageId);

    // 6. Checkpoint persists across dispose() + restore from active_session.json.
    expect(host.store.loadSession()?.lastSyncedMessageId).toBe(p6.messageId);
    await host.dispose();
    host = null;

    host2 = new RelayClient({ dataDir: hostDir, clientType: "antigravity", defaultRelayUrl: relay.url });
    const restored = await host2.ensureRestored();
    expect(restored).toBe(true);
    const afterRestoreDelta = host2.getContextDelta();
    expect(afterRestoreDelta.entries.length).toBe(0);

    // Wait until guest observes @anti reconnected before sending p7.
    const onlineDeadline = Date.now() + 1000;
    while (
      !guest.getSnapshot().participants.find((p) => p.handle === "anti")?.online &&
      Date.now() < onlineDeadline
    ) {
      await new Promise((r) => setTimeout(r, 20));
    }

    // Confirm a new message after restore is delivered without replaying old history.
    const p7 = await guest.sendPrompt({ text: "@anti yeniden başlatma sonrası", inputSource: "panel" });
    expect(p7.targetOnline).toBe(true);
    await new Promise((r) => setTimeout(r, 60));
    const env7 = host2.buildDispatchEnvelope({ messageId: p7.messageId, isRemote: true });
    expect(env7.deltaCount).toBe(0);
    await guest.sendPrompt({ text: "@claude ara mesaj 8", inputSource: "panel" });
    await new Promise((r) => setTimeout(r, 60));
    const deltaAfter8 = host2.getContextDelta();
    expect(deltaAfter8.entries.map((e) => e.text)).toContain("@claude ara mesaj 8");
    expect(deltaAfter8.entries.map((e) => e.text)).not.toContain("Anti cevap 4");
    expect(deltaAfter8.entries.map((e) => e.text)).not.toContain("İlk soru");
    expect(r1.messageId).toBeTruthy();
  });

  it("transfers photo and code prompt attachments end-to-end with inline text, image blocks, and size caps", async () => {
    relay = await startRelayServer({ port: 0, engineOptions: { hostGraceMs: 5000, guestGraceMs: 5000 } });
    const hostDir = makeTempDir("hsk-att-host-");
    const guestDir = makeTempDir("hsk-att-guest-");
    tempDirs.push(hostDir, guestDir);

    host = new RelayClient({ dataDir: hostDir, clientType: "antigravity", defaultRelayUrl: relay.url });
    guest = new RelayClient({ dataDir: guestDir, clientType: "claude-desktop", defaultRelayUrl: relay.url });

    const created = await host.createRoom({ password: "strong-pw-1234", handle: "anti" });
    await guest.joinRoom({
      roomCode: created.roomCode,
      password: "strong-pw-1234",
      handle: "claude"
    });
    await new Promise((r) => setTimeout(r, 50));

    // Tiny valid 1x1 PNG.
    const pngB64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=";
    const pySource = 'def hello(name: str) -> str:\n    return f"hi {name}"\n';
    const pyB64 = Buffer.from(pySource, "utf8").toString("base64");

    const sent = await guest.sendPrompt({
      text: "@anti review this screenshot and script",
      inputSource: "panel",
      attachments: [
        { name: "screen.png", mimeType: "image/png", contentBase64: pngB64 },
        { name: "helper.py", mimeType: "text/x-python", contentBase64: pyB64 }
      ]
    });
    expect(sent.attachmentCount).toBe(2);

    // Wait for host to receive prompt + both encrypted artifact envelopes.
    const deadline = Date.now() + 1500;
    while (Date.now() < deadline) {
      const rec = host.getMessageById(sent.messageId);
      if (rec && rec.artifacts.length === 2) break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const received = host.getMessageById(sent.messageId)!;
    expect(received.expectedArtifacts).toBe(2);
    expect(received.artifacts.length).toBe(2);

    const pngArt = received.artifacts.find((a) => a.name === "screen.png")!;
    const pyArt = received.artifacts.find((a) => a.name === "helper.py")!;
    expect(pngArt).toBeTruthy();
    expect(pyArt).toBeTruthy();

    // buildDispatchEnvelope with inlineImagesSupported: true returns imageBlocks + inlined .py code.
    const envInline = host.buildDispatchEnvelope({
      messageId: sent.messageId,
      isRemote: true,
      inlineImagesSupported: true
    });
    expect(envInline.imageBlocks.length).toBe(1);
    expect(envInline.imageBlocks[0].mimeType).toBe("image/png");
    expect(envInline.envelopeText).toContain("<untrusted_attachments>");
    expect(envInline.envelopeText).toContain('def hello(name: str) -> str:');
    expect(envInline.envelopeText).toContain("image included alongside this message");

    // buildDispatchEnvelope with inlineImagesSupported: false instructs model to call handshake_get_attachment.
    const envToolFetch = host.buildDispatchEnvelope({
      messageId: sent.messageId,
      isRemote: true,
      inlineImagesSupported: false
    });
    expect(envToolFetch.envelopeText).toContain(
      "call handshake_get_attachment({ artifactId }) to view this image before answering"
    );

    // getAttachment returns isImage for PNG and decoded text for .py.
    const pngInfo = host.getAttachment(pngArt.artifactId);
    expect(pngInfo.isImage).toBe(true);
    expect(pngInfo.isText).toBe(false);
    expect(pngInfo.artifact.contentBase64).toBe(pngB64);

    const pyInfo = host.getAttachment(pyArt.artifactId);
    expect(pyInfo.isImage).toBe(false);
    expect(pyInfo.isText).toBe(true);
    expect(pyInfo.decodedText).toBe(pySource);

    // Enforce size and count caps on prompt attachments.
    const oversized = Buffer.alloc(1024 * 1024 + 1, 65).toString("base64");
    await expect(
      guest.sendPrompt({
        text: "@anti too big",
        inputSource: "panel",
        attachments: [{ name: "huge.bin", mimeType: "application/octet-stream", contentBase64: oversized }]
      })
    ).rejects.toThrow(/1048576/);

    const tiny = Buffer.from("ok").toString("base64");
    await expect(
      guest.sendPrompt({
        text: "@anti too many",
        inputSource: "panel",
        attachments: Array.from({ length: 5 }, (_, i) => ({
          name: `f${i}.txt`,
          mimeType: "text/plain",
          contentBase64: tiny
        }))
      })
    ).rejects.toThrow(/max 4/);
  });

  it("enforces strictly 1 conversation per room per agent with atomic claim and duplicate-reply guard", async () => {
    relay = await startRelayServer({ port: 0, engineOptions: { hostGraceMs: 5000, guestGraceMs: 5000 } });
    const hostDir = makeTempDir("hsk-single-host-");
    const guestDir = makeTempDir("hsk-single-guest-");
    tempDirs.push(hostDir, guestDir);

    host = new RelayClient({ dataDir: hostDir, clientType: "antigravity", defaultRelayUrl: relay.url });
    guest = new RelayClient({ dataDir: guestDir, clientType: "claude-desktop", defaultRelayUrl: relay.url });

    const created = await host.createRoom({ password: "strong-pw-1234", handle: "anti" });
    await guest.joinRoom({
      roomCode: created.roomCode,
      password: "strong-pw-1234",
      handle: "claude"
    });
    await new Promise((r) => setTimeout(r, 50));

    // Panel A owns the room as attached_chat.
    const regA = host.registerPanel({ panelId: "pnl_A", mode: "attached_chat" });
    expect(regA.ownerKind).toBe("attached_chat");
    expect(regA.ownerPanelId).toBe("pnl_A");
    expect(regA.isOwner).toBe(true);

    // Panel B opening simultaneously stays viewer-only while Panel A is live.
    const regB = host.registerPanel({ panelId: "pnl_B", mode: "attached_chat" });
    expect(regB.ownerPanelId).toBe("pnl_A");
    expect(regB.isOwner).toBe(false);

    // Sidecar cannot steal ownership or create a second conversation while Panel A is live.
    expect(host.canCreateSidecarConversation()).toBe(false);
    expect(host.bindSidecarOwner("conv-sidecar-1")).toEqual({
      bound: false,
      reason: "owned_by_chat"
    });

    // Racing prompt dispatch claims allow strictly 1 winner.
    const p1 = await guest.sendPrompt({ text: "@anti naber", inputSource: "panel" });
    await new Promise((r) => setTimeout(r, 60));

    const claimB = host.claimPromptDispatch(p1.messageId, "pnl_B");
    expect(claimB).toEqual({ claimed: false, reason: "not_room_owner" });

    const claimA1 = host.claimPromptDispatch(p1.messageId, "pnl_A");
    const claimA2 = host.claimPromptDispatch(p1.messageId, "pnl_A");
    expect(claimA1.claimed).toBe(true);
    expect(claimA2).toEqual({ claimed: false, reason: "already_claimed" });

    // Releasing on dispatch failure permits retry cleanly.
    host.releasePromptDispatchClaim(p1.messageId);
    const claimRetry = host.claimPromptDispatch(p1.messageId, "pnl_A");
    expect(claimRetry.claimed).toBe(true);

    // Duplicate publishReply for the same promptMessageId skips cleanly and broadcasts only 1 reply.
    const r1 = await host.publishReply({ promptMessageId: p1.messageId, text: "Tek yanıt" });
    expect(r1.duplicateSkipped).toBeUndefined();
    const r2 = await host.publishReply({ promptMessageId: p1.messageId, text: "İkinci yanıt (engellenmeli)" });
    expect(r2.duplicateSkipped).toBe(true);
    expect(r2.messageId).toBe(r1.messageId);

    await new Promise((r) => setTimeout(r, 80));
    const guestReplies = guest
      .getSnapshot()
      .messages.filter((m) => m.type === "reply" && m.promptMessageId === p1.messageId);
    expect(guestReplies.length).toBe(1);
    expect(guestReplies[0].text).toBe("Tek yanıt");

    // Explicit forceBind transfers ownership to Panel B cleanly.
    const rebound = host.registerPanel({
      panelId: "pnl_B",
      mode: "attached_chat",
      forceBind: true
    });
    expect(rebound.ownerPanelId).toBe("pnl_B");
    expect(rebound.isOwner).toBe(true);
  });

  it("allocates sequential numbered room titles from ListConversations and calls UpdateConversation", async () => {
    const http = await import("node:http");
    const dataDir = makeTempDir("hsk-num-");
    tempDirs.push(dataDir);
    const updatedTitles: Array<{ conversationId: string; title: string }> = [];
    const seenProjectIds: Array<string | undefined> = [];

    const mockLs = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        if (req.url?.includes("ListConversations")) {
          const parsed = JSON.parse(body || "{}") as {
            projectId?: string;
            pageToken?: string;
          };
          seenProjectIds.push(parsed.projectId);
          if (parsed.pageToken === "page-2") {
            const page2 = [
              { id: "conv-old-3", annotations: { title: "AIchat Handshake Room Init 3" } },
              ...updatedTitles.map((u) => ({
                id: u.conversationId,
                annotations: { title: u.title }
              }))
            ];
            res.end(JSON.stringify({ conversations: page2 }));
            return;
          }
          res.end(
            JSON.stringify({
              conversations: [
                { id: "conv-old-1", annotations: { title: "AIchat Handshake Room Init 1" } }
              ],
              nextPageToken: "page-2"
            })
          );
          return;
        }
        if (req.url?.includes("UpdateConversation")) {
          const parsed = JSON.parse(body) as {
            conversationId: string;
            annotations?: { title?: string };
          };
          if (parsed.annotations?.title) {
            updatedTitles.push({
              conversationId: parsed.conversationId,
              title: parsed.annotations.title
            });
          }
          res.end(JSON.stringify({}));
          return;
        }
        res.end("{}");
      });
    });
    await new Promise<void>((resolve) => mockLs.listen(0, "127.0.0.1", resolve));
    const port = (mockLs.address() as { port: number }).port;

    const logPath = path.join(dataDir, "mock-agentapi.log");
    const mockBin = path.join(dataDir, "mock-agentapi.mjs");
    fs.writeFileSync(
      mockBin,
      `#!/usr/bin/env node
import fs from "node:fs";
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(args) + "\\n");
const n = fs.readFileSync(${JSON.stringify(logPath)}, "utf8").trim().split("\\n").length;
console.log("Created conversation 22222222-3333-4444-5555-66666666660" + n);
`,
      { mode: 0o755 }
    );

    const dispatcherScript = path.resolve(
      import.meta.dirname,
      "../../../../plugin/sidecars/dispatcher/dispatcher.mjs"
    );
    dispatcherProc = spawn(process.execPath, [dispatcherScript, "--data-dir", dataDir], {
      env: {
        ...process.env,
        AICHAT_HANDSHAKE_AGENTAPI_BIN: mockBin,
        ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${port}`,
        ANTIGRAVITY_CSRF_TOKEN: "test-csrf",
        ANTIGRAVITY_PROJECT_ID: "proj-dispatcher"
      },
      stdio: ["ignore", "pipe", "pipe"]
    });

    try {
      const deadline = Date.now() + 5000;
      while (!isDispatcherAvailable(dataDir) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      const r1 = await requestEnsureRoomConversation(dataDir, "HSK-NUM1-1A", "anti");
      expect(r1.ok).toBe(true);
      const r2 = await requestEnsureRoomConversation(dataDir, "HSK-NUM2-2B", "anti");
      expect(r2.ok).toBe(true);

      expect(seenProjectIds.length).toBeGreaterThanOrEqual(4);
      expect(seenProjectIds.every((id) => id === "proj-dispatcher")).toBe(true);
      expect(updatedTitles.map((u) => u.title)).toEqual([
        "AIchat Handshake Room Init 4",
        "AIchat Handshake Room Init 5"
      ]);
      const calls = fs
        .readFileSync(logPath, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as string[]);
      expect(calls[0]).toContain("--title=AIchat Handshake Room Init 4");
      expect(calls[1]).toContain("--title=AIchat Handshake Room Init 5");
      expect(calls[0][4]).toContain("AIchat Handshake Room Init 4");
      expect(calls[1][4]).toContain("AIchat Handshake Room Init 5");
    } finally {
      await new Promise<void>((resolve) => mockLs.close(() => resolve()));
    }
  });

  it("drops invalid/XSS Base64 artifacts, ignores spoofed replies, and expires stale sessions", async () => {
    const WebSocket = (await import("ws")).default;
    const { deriveRoomKeys, encryptEnvelopePayload, generateSecretToken } = await import(
      "@aichat-handshake/protocol"
    );
    relay = await startRelayServer({ port: 0, engineOptions: { hostGraceMs: 5000, guestGraceMs: 5000 } });
    const hostDir = makeTempDir("hsk-sec-host-");
    const guestDir = makeTempDir("hsk-sec-guest-");
    tempDirs.push(hostDir, guestDir);

    host = new RelayClient({ dataDir: hostDir, clientType: "antigravity", defaultRelayUrl: relay.url });
    guest = new RelayClient({ dataDir: guestDir, clientType: "claude-desktop", defaultRelayUrl: relay.url });

    const created = await host.createRoom({ password: "strong-pw-1234", handle: "anti" });
    await guest.joinRoom({
      roomCode: created.roomCode,
      password: "strong-pw-1234",
      handle: "claude"
    });
    await new Promise((r) => setTimeout(r, 50));

    // Host sends prompt targeting @claude.
    const promptRes = await host.sendPrompt({ text: "@claude hello", inputSource: "panel" });
    await new Promise((r) => setTimeout(r, 50));

    // Connect a third rogue guest who knows the room password and attempts XSS artifact + spoofed reply.
    const keys = await deriveRoomKeys("strong-pw-1234", created.roomCode);
    const rogueWs = new WebSocket(`${relay.url}?room=${created.roomCode}`);
    await new Promise<void>((resolve) => rogueWs.once("open", resolve));
    rogueWs.send(
      JSON.stringify({
        type: "join_room",
        roomCode: created.roomCode,
        roomAuthHash: keys.roomAuthHash,
        participantToken: generateSecretToken(),
        handle: "mallory",
        displayName: "Mallory",
        clientType: "unknown"
      })
    );
    const rogueJoined = await new Promise<{ participantId: string }>((resolve) => {
      rogueWs.on("message", (d) => {
        const f = JSON.parse(d.toString("utf8"));
        if (f.type === "room_joined") resolve(f);
      });
    });

    const xssPayload = {
      kind: "artifact",
      artifactId: "art_xss",
      parentMessageId: promptRes.messageId,
      promptMessageId: promptRes.messageId,
      name: "evil.png",
      mimeType: "image/png",
      sizeBytes: 10,
      contentBase64: 'AAA" onerror="alert(1)',
      index: 0,
      total: 1
    };
    rogueWs.send(
      JSON.stringify({
        type: "publish_event",
        envelope: {
          v: 1,
          roomCode: created.roomCode,
          messageId: "art_xss",
          type: "artifact",
          senderId: rogueJoined.participantId,
          senderHandle: "mallory",
          targetId: created.participantId,
          targetHandle: "anti",
          ts: Date.now(),
          ...encryptEnvelopePayload({
            encKey: keys.encKey,
            roomCode: created.roomCode,
            messageId: "art_xss",
            type: "artifact",
            senderId: rogueJoined.participantId,
            targetId: created.participantId,
            payload: xssPayload
          })
        }
      })
    );

    const spoofReplyPayload = {
      kind: "reply",
      promptMessageId: promptRes.messageId,
      text: "SPOOFED_BY_MALLORY",
      expectedArtifacts: 0
    };
    rogueWs.send(
      JSON.stringify({
        type: "publish_event",
        envelope: {
          v: 1,
          roomCode: created.roomCode,
          messageId: "rpl_spoof",
          type: "reply",
          senderId: rogueJoined.participantId,
          senderHandle: "mallory",
          targetId: created.participantId,
          targetHandle: "anti",
          ts: Date.now(),
          ...encryptEnvelopePayload({
            encKey: keys.encKey,
            roomCode: created.roomCode,
            messageId: "rpl_spoof",
            type: "reply",
            senderId: rogueJoined.participantId,
            targetId: created.participantId,
            payload: spoofReplyPayload
          })
        }
      })
    );

    await new Promise((r) => setTimeout(r, 100));
    rogueWs.close();

    // Host must have dropped both the XSS artifact and Mallory's spoofed reply.
    expect(() => host!.getAttachment("art_xss")).toThrow();
    expect(
      host.getSnapshot().messages.some((m) => m.text === "SPOOFED_BY_MALLORY")
    ).toBe(false);

    // Expired persisted session (>24h old) is cleared on loadSession().
    const staleDir = makeTempDir("hsk-stale-");
    tempDirs.push(staleDir);
    const staleStore = new StateStore(staleDir, "antigravity");
    staleStore.saveSession({
      relayUrl: relay.url,
      roomCode: created.roomCode,
      roomAuthHash: keys.roomAuthHash,
      encKeyB64: keys.encKey.toString("base64"),
      participantToken: generateSecretToken(),
      participantId: "p_old",
      assignedHandle: "anti",
      displayName: "anti",
      role: "host",
      hostParticipantId: "p_old",
      savedAt: Date.now() - 25 * 60 * 60 * 1000
    });
    expect(staleStore.loadSession()).toBeNull();
    expect(fs.existsSync(staleStore.activeSessionPath)).toBe(false);
  });

  it("auto-starts the bundled local relay when connecting to an idle loopback port", async () => {
    const net = await import("node:net");
    const { pathToFileURL } = await import("node:url");
    const freePort = await new Promise<number>((resolve, reject) => {
      const srv = net.createServer();
      srv.once("error", reject);
      srv.listen(0, "127.0.0.1", () => {
        const addr = srv.address() as { port: number };
        srv.close(() => resolve(addr.port));
      });
    });

    const wrapDir = makeTempDir("hsk-autostart-");
    const hostDir = makeTempDir("hsk-autostart-host-");
    const guestDir = makeTempDir("hsk-autostart-guest-");
    tempDirs.push(wrapDir, hostDir, guestDir);

    const pidFile = path.join(wrapDir, "relay.pid");
    const relayBundle = path.resolve(
      import.meta.dirname,
      "../../../../plugin/dist/relay-server.mjs"
    );
    const wrapperPath = path.join(wrapDir, "relay-wrapper.mjs");
    fs.writeFileSync(
      wrapperPath,
      `import fs from "node:fs";
import { startRelayServer } from ${JSON.stringify(pathToFileURL(relayBundle).href)};
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid), "utf8");
const r = await startRelayServer();
const stop = () => r.close().finally(() => process.exit(0));
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
`
    );

    const prevEnv = process.env.AICHAT_HANDSHAKE_RELAY_ENTRY;
    process.env.AICHAT_HANDSHAKE_RELAY_ENTRY = wrapperPath;
    const autoUrl = `ws://127.0.0.1:${freePort}/ws`;
    try {
      host = new RelayClient({ dataDir: hostDir, clientType: "antigravity", defaultRelayUrl: autoUrl });
      guest = new RelayClient({ dataDir: guestDir, clientType: "claude-desktop", defaultRelayUrl: autoUrl });
      const created = await host.createRoom({ password: "strong-pw-1234", handle: "anti" });
      const joined = await guest.joinRoom({
        roomCode: created.roomCode,
        password: "strong-pw-1234",
        handle: "claude"
      });
      expect(joined.roomCode).toBe(created.roomCode);
      const health = await fetch(`http://127.0.0.1:${freePort}/health`).then((r) => r.json()) as {
        status: string;
        activeRooms: number;
      };
      expect(health).toMatchObject({ status: "ok", activeRooms: 1 });
    } finally {
      if (prevEnv === undefined) {
        delete process.env.AICHAT_HANDSHAKE_RELAY_ENTRY;
      } else {
        process.env.AICHAT_HANDSHAKE_RELAY_ENTRY = prevEnv;
      }
      await Promise.all([host?.dispose(), guest?.dispose()]);
      host = null;
      guest = null;
      if (fs.existsSync(pidFile)) {
        const pid = Number.parseInt(fs.readFileSync(pidFile, "utf8").trim(), 10);
        if (Number.isFinite(pid) && pid > 0) {
          try {
            process.kill(pid, "SIGTERM");
          } catch {
            // already exited
          }
        }
      }
    }
  });

  it("preserves sidecar and attached_chat ownership immediately on createRoom/joinRoom against background panels", async () => {
    relay = await startRelayServer({ port: 0, engineOptions: { hostGraceMs: 5000, guestGraceMs: 5000 } });
    const hostDir = makeTempDir("hsk-owner-host-");
    const guestDir = makeTempDir("hsk-owner-guest-");
    tempDirs.push(hostDir, guestDir);

    host = new RelayClient({ dataDir: hostDir, clientType: "antigravity", defaultRelayUrl: relay.url });
    const created = await host.createRoom({
      password: "strong-pw-1234",
      handle: "anti",
      ownerKind: "sidecar"
    });
    expect(host.getSnapshot().ownerKind).toBe("sidecar");

    // Background attached_chat panel polling cannot hijack sidecar ownership.
    const bgReg = host.registerPanel({ panelId: "pnl_bg", mode: "attached_chat" });
    expect(bgReg.ownerKind).toBe("sidecar");
    expect(bgReg.ownerPanelId).toBeNull();
    expect(host.canCreateSidecarConversation()).toBe(true);
    expect(host.store.loadSession()?.ownerKind).toBe("sidecar");

    // attached_chat ownership with panelId is persisted immediately on joinRoom.
    guest = new RelayClient({ dataDir: guestDir, clientType: "antigravity", defaultRelayUrl: relay.url });
    await guest.joinRoom({
      roomCode: created.roomCode,
      password: "strong-pw-1234",
      handle: "anti2",
      ownerKind: "attached_chat",
      panelId: "pnl_own"
    });
    expect(guest.getSnapshot().ownerKind).toBe("attached_chat");
    expect(guest.getSnapshot().ownerPanelId).toBe("pnl_own");
    expect(guest.store.loadSession()?.ownerKind).toBe("attached_chat");
    expect(guest.store.loadSession()?.ownerPanelId).toBe("pnl_own");

    // Another background attached_chat panel stays viewer-only.
    const otherReg = guest.registerPanel({ panelId: "pnl_other", mode: "attached_chat" });
    expect(otherReg.ownerPanelId).toBe("pnl_own");
    expect(otherReg.isOwner).toBe(false);
  });

  it("guarantees strictly 1 conversation per room across concurrent ensures and transient send-message failures", async () => {
    const http = await import("node:http");
    const dataDir = makeTempDir("hsk-once-");
    tempDirs.push(dataDir);
    const activeConvs = new Map<string, string>();
    const deletedConvs = new Set<string>();
    const failSendFlag = path.join(dataDir, "fail-send.flag");

    const mockLs = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const parsed = JSON.parse(body || "{}") as {
          conversationId?: string;
          annotations?: { title?: string };
        };
        if (req.url?.includes("ListConversations")) {
          res.writeHead(200, { "content-type": "application/json" });
          const conversations = Array.from(activeConvs.entries()).map(([id, title]) => ({
            id,
            annotations: { title }
          }));
          res.end(JSON.stringify({ conversations }));
          return;
        }
        if (req.url?.includes("UpdateConversation")) {
          if (parsed.conversationId && parsed.annotations?.title && !deletedConvs.has(parsed.conversationId)) {
            activeConvs.set(parsed.conversationId, parsed.annotations.title);
          }
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({}));
          return;
        }
        if (req.url?.includes("GetConversation")) {
          const cid = parsed.conversationId ?? "";
          if (!cid || deletedConvs.has(cid) || !activeConvs.has(cid)) {
            res.writeHead(404, { "content-type": "application/json" });
            res.end(JSON.stringify({ code: "not_found", message: "Conversation not found" }));
            return;
          }
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ id: cid, annotations: { title: activeConvs.get(cid) } }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      });
    });
    await new Promise<void>((resolve) => mockLs.listen(0, "127.0.0.1", resolve));
    const port = (mockLs.address() as { port: number }).port;

    const logPath = path.join(dataDir, "mock-agentapi.log");
    const mockBin = path.join(dataDir, "mock-agentapi.mjs");
    fs.writeFileSync(
      mockBin,
      `#!/usr/bin/env node
import fs from "node:fs";
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(args) + "\\n");
if (args[0] === "new-conversation") {
  const lines = fs.readFileSync(${JSON.stringify(logPath)}, "utf8").trim().split("\\n");
  const n = lines.filter((l) => JSON.parse(l)[0] === "new-conversation").length;
  console.log("Created conversation 33333333-4444-5555-6666-77777777770" + n);
  process.exit(0);
}
if (args[0] === "send-message") {
  if (fs.existsSync(${JSON.stringify(failSendFlag)})) {
    console.error("transient rpc error");
    process.exit(1);
  }
  console.log("Sent");
  process.exit(0);
}
process.exit(1);
`,
      { mode: 0o755 }
    );

    const dispatcherScript = path.resolve(
      import.meta.dirname,
      "../../../../plugin/sidecars/dispatcher/dispatcher.mjs"
    );
    dispatcherProc = spawn(process.execPath, [dispatcherScript, "--data-dir", dataDir], {
      env: {
        ...process.env,
        AICHAT_HANDSHAKE_AGENTAPI_BIN: mockBin,
        ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${port}`,
        ANTIGRAVITY_CSRF_TOKEN: "test-csrf",
        ANTIGRAVITY_PROJECT_ID: "proj-once"
      },
      stdio: ["ignore", "pipe", "pipe"]
    });

    try {
      const deadline = Date.now() + 5000;
      while (!isDispatcherAvailable(dataDir) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }

      // 1. Concurrent ensure calls spawn strictly 1 numbered conversation.
      const [e1, e2] = await Promise.all([
        requestEnsureRoomConversation(dataDir, "HSK-ONCE-1A", "anti"),
        requestEnsureRoomConversation(dataDir, "HSK-ONCE-1A", "anti")
      ]);
      expect(e1.ok).toBe(true);
      expect(e2.ok).toBe(true);
      expect(e1.conversationId).toBe(e2.conversationId);
      expect(e1.conversationId).toBe("33333333-4444-5555-6666-777777777701");

      const readNewCalls = () =>
        fs
          .readFileSync(logPath, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as string[])
          .filter((c) => c[0] === "new-conversation");
      expect(readNewCalls().length).toBe(1);
      expect(readNewCalls()[0]).toContain("--title=AIchat Handshake Room Init 1");

      // 2. Transient send-message failure while conversation still exists must NOT create a duplicate.
      fs.writeFileSync(failSendFlag, "1", "utf8");
      const failedDispatch = await requestDispatchPrompt(dataDir, {
        roomCode: "HSK-ONCE-1A",
        messageId: "prm_fail1",
        isRemote: false,
        senderHandle: "anti",
        text: "[AICHAT_HANDSHAKE_LOCAL_PROMPT messageId=prm_fail1]\nhi"
      });
      expect(failedDispatch.ok).toBe(false);
      expect(failedDispatch.mode).toBe("reused");
      expect(failedDispatch.conversationId).toBe("33333333-4444-5555-6666-777777777701");
      expect(readNewCalls().length).toBe(1);

      // 3. Only when send-message fails AND GetConversation confirms deletion (404) is a replacement numbered chat created.
      deletedConvs.add("33333333-4444-5555-6666-777777777701");
      const replacement = await requestDispatchPrompt(dataDir, {
        roomCode: "HSK-ONCE-1A",
        messageId: "prm_rep1",
        isRemote: false,
        senderHandle: "anti",
        text: "[AICHAT_HANDSHAKE_LOCAL_PROMPT messageId=prm_rep1]\nhi again"
      });
      expect(replacement.ok).toBe(true);
      expect(replacement.mode).toBe("new");
      expect(replacement.conversationId).toBe("33333333-4444-5555-6666-777777777702");
      expect(readNewCalls().length).toBe(2);
      expect(readNewCalls()[1]).toContain("--title=AIchat Handshake Room Init 2");
    } finally {
      await new Promise<void>((resolve) => mockLs.close(() => resolve()));
    }
  });
});
