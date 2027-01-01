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
    const oversized = Buffer.alloc(512 * 1024 + 1, 65).toString("base64");
    await expect(
      host.publishReply({
        promptMessageId: guestPromptId,
        text: "too big",
        artifacts: [{ name: "big.bin", mimeType: "application/octet-stream", contentBase64: oversized }]
      })
    ).rejects.toThrow(/524288/);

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
    dispatcherProc = spawn(process.execPath, [dispatcherScript, "--data-dir", dataDir], {
      env: { ...process.env, AICHAT_HANDSHAKE_AGENTAPI_BIN: mockBin },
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
    expect(calls[0].slice(0, 3)).toEqual(["new-conversation", "--model=flash", "--"]);
    expect(calls[0][3]).toContain("Session starting");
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
});
