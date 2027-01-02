import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  deriveRoomKeys,
  encryptEnvelopePayload,
  generateRoomCode,
  generateSecretToken,
  sha256Hex,
  type ServerFrame
} from "@aichat-handshake/protocol";
import { startRelayServer, type RunningRelayServer } from "../node-server.js";

function createTestSocket(url: string, headers?: Record<string, string>) {
  return new Promise<{
    ws: WebSocket;
    send: (frame: unknown) => void;
    nextFrame: (predicate?: (f: ServerFrame) => boolean, timeoutMs?: number) => Promise<ServerFrame>;
    close: () => Promise<void>;
  }>((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const queue: ServerFrame[] = [];
    const waiters: Array<{
      predicate: (f: ServerFrame) => boolean;
      resolve: (f: ServerFrame) => void;
      timer: ReturnType<typeof setTimeout>;
    }> = [];

    ws.on("message", (data) => {
      const frame = JSON.parse(data.toString("utf8")) as ServerFrame;
      const idx = waiters.findIndex((w) => w.predicate(frame));
      if (idx >= 0) {
        const [w] = waiters.splice(idx, 1);
        clearTimeout(w.timer);
        w.resolve(frame);
      } else {
        queue.push(frame);
      }
    });

    ws.once("open", () => {
      resolve({
        ws,
        send: (frame) => ws.send(JSON.stringify(frame)),
        nextFrame: (predicate = () => true, timeoutMs = 4000) => {
          const idx = queue.findIndex(predicate);
          if (idx >= 0) {
            return Promise.resolve(queue.splice(idx, 1)[0]);
          }
          return new Promise<ServerFrame>((res, rej) => {
            const timer = setTimeout(
              () => rej(new Error(`Timed out waiting for relay frame`)),
              timeoutMs
            );
            waiters.push({ predicate, resolve: res, timer });
          });
        },
        close: () =>
          new Promise<void>((res) => {
            if (ws.readyState === WebSocket.CLOSED) {
              res();
              return;
            }
            ws.once("close", () => res());
            ws.close();
          })
      });
    });

    ws.once("error", reject);
  });
}

describe("relay server", () => {
  let relay: RunningRelayServer | null = null;

  afterEach(async () => {
    if (relay) {
      await relay.close();
      relay = null;
    }
  });

  it("handles create, join, handle collisions, encrypted publish with zero plaintext, and kick ban", async () => {
    relay = await startRelayServer({
      port: 0,
      engineOptions: { guestGraceMs: 5000, hostGraceMs: 5000 }
    });

    const health = await fetch(`http://127.0.0.1:${relay.port}/health`).then((r) => r.json());
    expect(health).toMatchObject({ status: "ok", activeRooms: 0 });

    const roomCode = generateRoomCode();
    const keys = await deriveRoomKeys("room-pass-123", roomCode);
    const hostCtrl = generateSecretToken();
    const hostToken = generateSecretToken();
    const guest1Token = generateSecretToken();
    const guest2Token = generateSecretToken();

    const host = await createTestSocket(`${relay.url}?room=${roomCode}`);
    host.send({
      type: "create_room",
      roomCode,
      roomAuthHash: keys.roomAuthHash,
      hostControlTokenHash: sha256Hex(hostCtrl),
      participantTokenHash: sha256Hex(hostToken),
      handle: "antigravity",
      displayName: "Antigravity Host",
      clientType: "antigravity"
    });
    const created = (await host.nextFrame((f) => f.type === "room_created")) as Extract<
      ServerFrame,
      { type: "room_created" }
    >;
    expect(created.type).toBe("room_created");
    expect(created.participants.length).toBe(1);

    const g1 = await createTestSocket(`${relay.url}?room=${roomCode}`);
    g1.send({
      type: "join_room",
      roomCode,
      roomAuthHash: keys.roomAuthHash,
      participantToken: guest1Token,
      handle: "claude",
      displayName: "Claude 1",
      clientType: "claude-desktop"
    });
    const joined1 = (await g1.nextFrame((f) => f.type === "room_joined")) as Extract<
      ServerFrame,
      { type: "room_joined" }
    >;
    expect(joined1.assignedHandle).toBe("claude");

    const g2 = await createTestSocket(`${relay.url}?room=${roomCode}`);
    g2.send({
      type: "join_room",
      roomCode,
      roomAuthHash: keys.roomAuthHash,
      participantToken: guest2Token,
      handle: "claude",
      displayName: "Claude 2",
      clientType: "claude-desktop"
    });
    const joined2 = (await g2.nextFrame((f) => f.type === "room_joined")) as Extract<
      ServerFrame,
      { type: "room_joined" }
    >;
    expect(joined2.assignedHandle).toBe("claude-2");

    // Publish encrypted message with sender/target AAD and verify zero plaintext leaks.
    const secretText = "TOP_SECRET_CANARY_STRING_99812";
    const enc = encryptEnvelopePayload({
      encKey: keys.encKey,
      roomCode,
      messageId: "m-1",
      type: "prompt",
      senderId: created.participantId,
      targetId: joined1.participantId,
      payload: { kind: "prompt", text: secretText, inputSource: "panel", matchedMention: "@claude" }
    });
    host.send({
      type: "publish_event",
      envelope: {
        v: 1,
        roomCode,
        messageId: "m-1",
        type: "prompt",
        senderId: created.participantId,
        senderHandle: "antigravity",
        targetId: joined1.participantId,
        targetHandle: "claude",
        ts: Date.now(),
        ...enc
      }
    });
    const evOnG1 = await g1.nextFrame((f) => f.type === "event");
    expect(evOnG1.type).toBe("event");
    const rawStored = JSON.stringify(relay.engine.getStoredEnvelopes(roomCode));
    expect(rawStored).not.toContain(secretText);

    // Kick guest1 and verify spoofed X-Forwarded-For does NOT bypass BANNED.
    host.send({
      type: "kick_guest",
      participantId: joined1.participantId,
      hostControlToken: hostCtrl
    });
    const kicked = await g1.nextFrame((f) => f.type === "kicked");
    expect(kicked.type).toBe("kicked");

    const g1Retry = await createTestSocket(`${relay.url}?room=${roomCode}`, {
      "X-Forwarded-For": "203.0.113.99"
    });
    g1Retry.send({
      type: "join_room",
      roomCode,
      roomAuthHash: keys.roomAuthHash,
      participantToken: generateSecretToken(),
      handle: "claude-spoof",
      displayName: "Claude Spoof",
      clientType: "claude-desktop"
    });
    const bannedErr = (await g1Retry.nextFrame((f) => f.type === "error")) as Extract<
      ServerFrame,
      { type: "error" }
    >;
    expect(bannedErr.code).toBe("BANNED");

    await Promise.all([host.close(), g1.close(), g2.close(), g1Retry.close()]);
  });

  it("ignores spoofed X-Forwarded-For for rate limits and supports reconnect + delta sync + TARGET_OFFLINE", async () => {
    relay = await startRelayServer({
      port: 0,
      trustProxy: false,
      engineOptions: {
        maxFailedJoinsPerMin: 5,
        maxHistoryEnvelopes: 5,
        initialHistoryPage: 3,
        guestGraceMs: 5000,
        hostGraceMs: 5000
      }
    });

    const roomCode = generateRoomCode();
    const keys = await deriveRoomKeys("good-pass-123", roomCode);
    const badKeys = await deriveRoomKeys("bad-pass-123", roomCode);
    const hostCtrl = generateSecretToken();
    const hostToken = generateSecretToken();
    const gToken = generateSecretToken();

    const host = await createTestSocket(relay.url);
    host.send({
      type: "create_room",
      roomCode,
      roomAuthHash: keys.roomAuthHash,
      hostControlTokenHash: sha256Hex(hostCtrl),
      participantTokenHash: sha256Hex(hostToken),
      handle: "antigravity",
      displayName: "Host",
      clientType: "antigravity"
    });
    await host.nextFrame((f) => f.type === "room_created");

    for (let i = 0; i < 5; i++) {
      const attacker = await createTestSocket(relay.url, {
        "X-Forwarded-For": `198.51.100.${i + 1}`
      });
      attacker.send({
        type: "join_room",
        roomCode,
        roomAuthHash: badKeys.roomAuthHash,
        participantToken: generateSecretToken(),
        handle: "evil",
        displayName: "Evil",
        clientType: "unknown"
      });
      const err = (await attacker.nextFrame((f) => f.type === "error")) as Extract<
        ServerFrame,
        { type: "error" }
      >;
      expect(err.code).toBe("INVALID_AUTH");
      await attacker.close();
    }
    const attacker6 = await createTestSocket(relay.url, {
      "X-Forwarded-For": "198.51.100.250"
    });
    attacker6.send({
      type: "join_room",
      roomCode,
      roomAuthHash: badKeys.roomAuthHash,
      participantToken: generateSecretToken(),
      handle: "evil",
      displayName: "Evil",
      clientType: "unknown"
    });
    const rateLimited = (await attacker6.nextFrame((f) => f.type === "error")) as Extract<
      ServerFrame,
      { type: "error" }
    >;
    expect(rateLimited.code).toBe("RATE_LIMITED");
    await attacker6.close();

    const relay2 = await startRelayServer({
      port: 0,
      engineOptions: { maxParticipants: 2, maxHistoryEnvelopes: 5, initialHistoryPage: 3 }
    });
    try {
      const h2 = await createTestSocket(relay2.url);
      h2.send({
        type: "create_room",
        roomCode,
        roomAuthHash: keys.roomAuthHash,
        hostControlTokenHash: sha256Hex(hostCtrl),
        participantTokenHash: sha256Hex(hostToken),
        handle: "antigravity",
        displayName: "Host",
        clientType: "antigravity"
      });
      const c2 = (await h2.nextFrame((f) => f.type === "room_created")) as Extract<
        ServerFrame,
        { type: "room_created" }
      >;

      const g = await createTestSocket(relay2.url);
      g.send({
        type: "join_room",
        roomCode,
        roomAuthHash: keys.roomAuthHash,
        participantToken: gToken,
        handle: "claude",
        displayName: "Guest",
        clientType: "claude-desktop"
      });
      const gj = (await g.nextFrame((f) => f.type === "room_joined")) as Extract<
        ServerFrame,
        { type: "room_joined" }
      >;
      await g.close();
      await h2.nextFrame((f) => f.type === "participant_updated");

      // Prompt targeting offline guest fails fast with TARGET_OFFLINE.
      const encPrompt = encryptEnvelopePayload({
        encKey: keys.encKey,
        roomCode,
        messageId: "m-offline",
        type: "prompt",
        senderId: c2.participantId,
        targetId: gj.participantId,
        payload: { kind: "prompt", text: "@claude ping", inputSource: "panel" }
      });
      h2.send({
        type: "publish_event",
        envelope: {
          v: 1,
          roomCode,
          messageId: "m-offline",
          type: "prompt",
          senderId: c2.participantId,
          senderHandle: "antigravity",
          targetId: gj.participantId,
          targetHandle: "claude",
          ts: Date.now(),
          ...encPrompt
        }
      });
      const offErr = (await h2.nextFrame((f) => f.type === "error")) as Extract<
        ServerFrame,
        { type: "error" }
      >;
      expect(offErr.code).toBe("TARGET_OFFLINE");

      for (let i = 1; i <= 6; i++) {
        const enc = encryptEnvelopePayload({
          encKey: keys.encKey,
          roomCode,
          messageId: `msg-${i}`,
          type: "status",
          senderId: c2.participantId,
          targetId: c2.participantId,
          payload: { kind: "status", promptMessageId: "x", status: "executing" }
        });
        h2.send({
          type: "publish_event",
          envelope: {
            v: 1,
            roomCode,
            messageId: `msg-${i}`,
            type: "status",
            senderId: c2.participantId,
            senderHandle: "antigravity",
            targetId: c2.participantId,
            targetHandle: "antigravity",
            ts: Date.now(),
            ...enc
          }
        });
        await h2.nextFrame((f) => f.type === "event_ack");
      }
      expect(relay2.engine.getStoredEnvelopes(roomCode).length).toBe(5);

      const gRe = await createTestSocket(relay2.url);
      gRe.send({
        type: "join_room",
        roomCode,
        roomAuthHash: keys.roomAuthHash,
        participantToken: gToken,
        handle: "claude",
        displayName: "Guest",
        clientType: "claude-desktop",
        lastSeenMessageId: "msg-3"
      });
      const gReJoined = (await gRe.nextFrame((f) => f.type === "room_joined")) as Extract<
        ServerFrame,
        { type: "room_joined" }
      >;
      expect(gReJoined.reconnected).toBe(true);
      expect(gReJoined.participantId).toBe(gj.participantId);
      expect(gReJoined.assignedHandle).toBe("claude");
      expect(gReJoined.history.map((h) => h.messageId)).toEqual(["msg-4", "msg-5", "msg-6"]);

      gRe.send({ type: "fetch_history", beforeMessageId: "msg-4", limit: 3 });
      const older = (await gRe.nextFrame((f) => f.type === "history_page")) as Extract<
        ServerFrame,
        { type: "history_page" }
      >;
      expect(older.envelopes.map((h) => h.messageId)).toEqual(["msg-2", "msg-3"]);

      h2.send({ type: "leave_room" });
      const closed = await gRe.nextFrame((f) => f.type === "room_closed");
      expect(closed.type).toBe("room_closed");

      await Promise.all([h2.close(), gRe.close()]);
    } finally {
      await relay2.close();
    }

    await host.close();
  });

  it("enforces create_room per-IP rate limit and maxRooms cap against DoS floods", async () => {
    relay = await startRelayServer({
      port: 0,
      engineOptions: { maxCreatesPerIpPerMin: 2, maxRooms: 2 }
    });

    const createOne = async (sock: Awaited<ReturnType<typeof createTestSocket>>) => {
      const code = generateRoomCode();
      const keys = await deriveRoomKeys("pw-strong-123", code);
      sock.send({
        type: "create_room",
        roomCode: code,
        roomAuthHash: keys.roomAuthHash,
        hostControlTokenHash: sha256Hex(generateSecretToken()),
        participantTokenHash: sha256Hex(generateSecretToken()),
        handle: "host",
        displayName: "Host",
        clientType: "antigravity"
      });
      return sock.nextFrame((f) => f.type === "room_created" || f.type === "error");
    };

    const s1 = await createTestSocket(relay.url);
    const s2 = await createTestSocket(relay.url);
    const s3 = await createTestSocket(relay.url);
    expect((await createOne(s1)).type).toBe("room_created");
    expect((await createOne(s2)).type).toBe("room_created");
    const r3 = (await createOne(s3)) as Extract<ServerFrame, { type: "error" }>;
    expect(r3.code).toBe("RATE_LIMITED");
    await Promise.all([s1.close(), s2.close(), s3.close()]);

    // Verify maxRooms cap when different IPs are trusted behind a proxy.
    const relayCap = await startRelayServer({
      port: 0,
      trustProxy: true,
      engineOptions: { maxCreatesPerIpPerMin: 10, maxRooms: 1 }
    });
    try {
      const a = await createTestSocket(relayCap.url, { "X-Forwarded-For": "192.0.2.1" });
      const b = await createTestSocket(relayCap.url, { "X-Forwarded-For": "192.0.2.2" });
      expect((await createOne(a)).type).toBe("room_created");
      const capErr = (await createOne(b)) as Extract<ServerFrame, { type: "error" }>;
      expect(capErr.code).toBe("ROOM_FULL");
      await Promise.all([a.close(), b.close()]);
    } finally {
      await relayCap.close();
    }
  });

  it("blocks cross-origin browser WebSocket upgrades and enforces publish_event rate limiting", async () => {
    relay = await startRelayServer({
      port: 0,
      engineOptions: { maxEventsPerParticipantPer10s: 2, eventRateWindowMs: 10_000 }
    });

    // Browser Origin header is rejected with HTTP 403 on upgrade.
    await expect(
      createTestSocket(relay.url, { Origin: "https://evil.example.com" })
    ).rejects.toThrow(/403/);

    const roomCode = generateRoomCode();
    const keys = await deriveRoomKeys("pw-strong-123", roomCode);
    const host = await createTestSocket(`${relay.url}?room=${roomCode}`);
    host.send({
      type: "create_room",
      roomCode,
      roomAuthHash: keys.roomAuthHash,
      hostControlTokenHash: sha256Hex(generateSecretToken()),
      participantTokenHash: sha256Hex(generateSecretToken()),
      handle: "host",
      displayName: "Host",
      clientType: "antigravity"
    });
    const created = (await host.nextFrame((f) => f.type === "room_created")) as Extract<
      ServerFrame,
      { type: "room_created" }
    >;

    const publishStatus = async (id: string) => {
      const enc = encryptEnvelopePayload({
        encKey: keys.encKey,
        roomCode,
        messageId: id,
        type: "status",
        senderId: created.participantId,
        targetId: created.participantId,
        payload: { kind: "status", promptMessageId: "x", status: "executing" }
      });
      host.send({
        type: "publish_event",
        envelope: {
          v: 1,
          roomCode,
          messageId: id,
          type: "status",
          senderId: created.participantId,
          senderHandle: "host",
          targetId: created.participantId,
          targetHandle: "host",
          ts: Date.now(),
          ...enc
        }
      });
      return host.nextFrame((f) => f.type === "event_ack" || f.type === "error");
    };

    expect((await publishStatus("ev-1")).type).toBe("event_ack");
    expect((await publishStatus("ev-2")).type).toBe("event_ack");
    const floodErr = (await publishStatus("ev-3")) as Extract<ServerFrame, { type: "error" }>;
    expect(floodErr.code).toBe("RATE_LIMITED");
    await host.close();
  });
});
