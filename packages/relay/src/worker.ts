import { LIMITS, PROTOCOL_VERSION } from "@aichat-handshake/protocol/browser";

/**
 * Minimal Cloudflare Workers + Durable Objects interfaces so this adapter
 * typechecks cleanly inside the Node.js monorepo without requiring global
 * `@cloudflare/workers-types` to shadow Node types.
 */
interface CFWebSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  accept(): void;
  addEventListener(type: "message", listener: (ev: { data: unknown }) => void): void;
  addEventListener(type: "close" | "error", listener: () => void): void;
}

interface CFStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string | string[]): Promise<boolean | number>;
  list<T>(options?: { prefix?: string }): Promise<Map<string, T>>;
}

interface CFDurableObjectState {
  storage: CFStorage;
}

interface CFDurableObjectStub {
  fetch(request: Request): Promise<Response>;
}

interface CFDurableObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): CFDurableObjectStub;
}

export interface WorkerEnv {
  ROOMS: CFDurableObjectNamespace;
}

interface PersistedRoomMeta {
  roomCode: string;
  roomAuthHash: string;
  hostControlTokenHash: string;
  hostParticipantId: string;
  nextSeq: number;
  createdAt: number;
  lastActivityAt: number;
  bannedTokenHashes: string[];
  bannedIpHashes: string[];
  seqOrder: number[];
}

function splitChunks(text: string, maxBytes = LIMITS.doChunkBytes): string[] {
  const enc = new TextEncoder();
  const bytes = enc.encode(text);
  const chunks: string[] = [];
  const dec = new TextDecoder();
  let offset = 0;
  while (offset < bytes.length) {
    let end = Math.min(bytes.length, offset + maxBytes);
    // Avoid splitting multi-byte UTF-8 sequences when slicing.
    while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) {
      end--;
    }
    chunks.push(dec.decode(bytes.subarray(offset, end)));
    offset = end;
  }
  return chunks.length > 0 ? chunks : [""];
}

async function putChunkedEnvelope(
  storage: CFStorage,
  seq: number,
  serializedJson: string
): Promise<void> {
  const chunks = splitChunks(serializedJson, LIMITS.doChunkBytes);
  await storage.put(`env:${seq}:meta`, { count: chunks.length });
  for (let i = 0; i < chunks.length; i++) {
    await storage.put(`env:${seq}:${i}`, chunks[i]);
  }
}

async function readChunkedEnvelope(storage: CFStorage, seq: number): Promise<string | null> {
  const meta = await storage.get<{ count: number }>(`env:${seq}:meta`);
  if (!meta) return null;
  let out = "";
  for (let i = 0; i < meta.count; i++) {
    const part = await storage.get<string>(`env:${seq}:${i}`);
    if (part === undefined) return null;
    out += part;
  }
  return out;
}

async function deleteChunkedEnvelope(storage: CFStorage, seq: number): Promise<void> {
  const meta = await storage.get<{ count: number }>(`env:${seq}:meta`);
  if (!meta) return;
  const keys = [`env:${seq}:meta`];
  for (let i = 0; i < meta.count; i++) {
    keys.push(`env:${seq}:${i}`);
  }
  await storage.delete(keys);
}

async function sha256HexWeb(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqualHexWeb(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Durable Object persisting a single E2EE room across hibernation using
 * `<= 96 KB` chunks (`env:<seq>:<chunkIdx>`) to stay safely under DO's 128 KB value limit.
 */
export class HandshakeRoomDO {
  private readonly sockets = new Map<string, { ws: CFWebSocket; participantId: string; ipHash: string }>();

  constructor(private readonly state: CFDurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const pairCtor = (globalThis as unknown as {
      WebSocketPair: new () => { 0: unknown; 1: CFWebSocket };
    }).WebSocketPair;
    const pair = new pairCtor();
    const client = pair[0];
    const server = pair[1];
    server.accept();

    const connId = crypto.randomUUID();
    const clientIp = request.headers.get("CF-Connecting-IP") ?? "unknown";

    server.addEventListener("message", (ev) => {
      void this.handleMessage(connId, server, clientIp, String(ev.data ?? ""));
    });
    server.addEventListener("close", () => {
      this.sockets.delete(connId);
    });
    server.addEventListener("error", () => {
      this.sockets.delete(connId);
    });

    return new Response(null, { status: 101, webSocket: client } as ResponseInit);
  }

  private async handleMessage(
    connId: string,
    ws: CFWebSocket,
    clientIp: string,
    raw: string
  ): Promise<void> {
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      ws.send(JSON.stringify({ type: "error", code: "INVALID_FRAME", message: "Malformed JSON." }));
      return;
    }

    const type = frame.type;
    if (type === "ping") {
      ws.send(JSON.stringify({ type: "pong", ts: typeof frame.ts === "number" ? frame.ts : Date.now() }));
      return;
    }

    const storage = this.state.storage;
    if (type === "create_room") {
      const roomCode = String(frame.roomCode ?? "").toUpperCase();
      const participantId = `p_${crypto.randomUUID().slice(0, 8)}`;
      const ipHash = await sha256HexWeb(`${roomCode}:${clientIp}`);
      const meta: PersistedRoomMeta = {
        roomCode,
        roomAuthHash: String(frame.roomAuthHash ?? ""),
        hostControlTokenHash: String(frame.hostControlTokenHash ?? ""),
        hostParticipantId: participantId,
        nextSeq: 1,
        createdAt: Date.now(),
        lastActivityAt: Date.now(),
        bannedTokenHashes: [],
        bannedIpHashes: [],
        seqOrder: []
      };
      await storage.put("meta", meta);
      await storage.put(`participant:${participantId}`, {
        id: participantId,
        participantTokenHash: String(frame.participantTokenHash ?? ""),
        handle: String(frame.handle ?? "host").toLowerCase(),
        displayName: String(frame.displayName ?? "host").slice(0, 64),
        role: "host",
        clientType: String(frame.clientType ?? "unknown").slice(0, 32),
        online: true,
        joinedAt: Date.now(),
        lastIpHash: ipHash
      });
      this.sockets.set(connId, { ws, participantId, ipHash });
      ws.send(
        JSON.stringify({
          type: "room_created",
          requestId: frame.requestId,
          roomCode,
          participantId,
          assignedHandle: String(frame.handle ?? "host").toLowerCase(),
          role: "host",
          participants: []
        })
      );
      return;
    }

    const meta = await storage.get<PersistedRoomMeta>("meta");
    if (!meta) {
      ws.send(
        JSON.stringify({
          type: "error",
          requestId: frame.requestId,
          code: "ROOM_NOT_FOUND",
          message: "Room not found."
        })
      );
      return;
    }

    if (type === "join_room") {
      const ipHash = await sha256HexWeb(`${meta.roomCode}:${clientIp}`);
      const tokenHash = String(frame.participantTokenHash ?? "");
      if (meta.bannedIpHashes.includes(ipHash) || meta.bannedTokenHashes.includes(tokenHash)) {
        ws.send(JSON.stringify({ type: "error", requestId: frame.requestId, code: "BANNED", message: "Removed from room." }));
        return;
      }
      if (!timingSafeEqualHexWeb(String(frame.roomAuthHash ?? ""), meta.roomAuthHash)) {
        ws.send(JSON.stringify({ type: "error", requestId: frame.requestId, code: "INVALID_AUTH", message: "Invalid password." }));
        return;
      }

      const participantMap = await storage.list<Record<string, unknown>>({ prefix: "participant:" });
      const participantId = `p_${crypto.randomUUID().slice(0, 8)}`;
      const participant = {
        id: participantId,
        participantTokenHash: tokenHash,
        handle: String(frame.handle ?? "guest").toLowerCase(),
        displayName: String(frame.displayName ?? "guest").slice(0, 64),
        role: "guest",
        clientType: String(frame.clientType ?? "unknown").slice(0, 32),
        online: true,
        joinedAt: Date.now(),
        lastIpHash: ipHash
      };
      await storage.put(`participant:${participantId}`, participant);
      this.sockets.set(connId, { ws, participantId, ipHash });

      const recentSeqs = meta.seqOrder.slice(-LIMITS.initialHistoryPage);
      const history: unknown[] = [];
      for (const seq of recentSeqs) {
        const serialized = await readChunkedEnvelope(storage, seq);
        if (serialized) history.push(JSON.parse(serialized));
      }

      ws.send(
        JSON.stringify({
          type: "room_joined",
          requestId: frame.requestId,
          roomCode: meta.roomCode,
          participantId,
          assignedHandle: participant.handle,
          role: "guest",
          hostParticipantId: meta.hostParticipantId,
          participants: [...Array.from(participantMap.values()), participant],
          history,
          hasMoreHistory: meta.seqOrder.length > recentSeqs.length,
          cursor: null,
          reconnected: false
        })
      );
      return;
    }

    if (type === "publish_event") {
      const envelope = frame.envelope as Record<string, unknown> | undefined;
      if (!envelope) return;
      const seq = meta.nextSeq++;
      const stamped = { ...envelope, seq, ts: Date.now() };
      const serialized = JSON.stringify(stamped);
      await putChunkedEnvelope(storage, seq, serialized);
      meta.seqOrder.push(seq);
      meta.lastActivityAt = Date.now();
      while (meta.seqOrder.length > LIMITS.maxHistoryEnvelopes) {
        const oldest = meta.seqOrder.shift();
        if (oldest !== undefined) await deleteChunkedEnvelope(storage, oldest);
      }
      await storage.put("meta", meta);
      ws.send(JSON.stringify({ type: "event_ack", requestId: frame.requestId, messageId: envelope.messageId, seq }));
      const outbound = JSON.stringify({ type: "event", envelope: stamped });
      for (const s of this.sockets.values()) {
        s.ws.send(outbound);
      }
    }
  }
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return new Response(
        JSON.stringify({ status: "ok", version: PROTOCOL_VERSION, runtime: "cloudflare-workers" }),
        { headers: { "content-type": "application/json; charset=utf-8" } }
      );
    }
    if (url.pathname === "/ws") {
      const roomCode = (url.searchParams.get("room") ?? "GLOBAL").toUpperCase();
      const id = env.ROOMS.idFromName(roomCode);
      const stub = env.ROOMS.get(id);
      return stub.fetch(request);
    }
    return new Response("Not found", { status: 404 });
  }
};
