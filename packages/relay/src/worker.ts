import {
  LIMITS,
  PROTOCOL_VERSION,
  ROOM_CODE_REGEX,
  assignUniqueHandle,
  normalizeHandle,
  type EncryptedEnvelope,
  type ParticipantInfo,
  type Role,
  type ServerFrame
} from "@aichat-handshake/protocol/browser";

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
  deleteAll(): Promise<void>;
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
  ALLOW_BROWSER_ORIGIN?: string;
}

interface StoredParticipant extends ParticipantInfo {
  participantTokenHash: string;
  lastIpHash: string;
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
  failedJoinsByIp: Record<string, number[]>;
  seqOrder: number[];
  seqToMessageId: Record<string, string>;
  historyBytes?: number;
  seqByteSizes?: Record<string, number>;
  recentEventTimestampsByParticipant?: Record<string, number[]>;
}

const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;

function toPublicParticipant(p: StoredParticipant): ParticipantInfo {
  return {
    id: p.id,
    handle: p.handle,
    displayName: p.displayName,
    role: p.role,
    clientType: p.clientType,
    online: p.online,
    joinedAt: p.joinedAt,
    ...(p.disconnectedAt !== undefined ? { disconnectedAt: p.disconnectedAt } : {})
  };
}

function splitChunks(text: string, maxBytes = LIMITS.doChunkBytes): string[] {
  const enc = new TextEncoder();
  const bytes = enc.encode(text);
  const chunks: string[] = [];
  const dec = new TextDecoder();
  let offset = 0;
  while (offset < bytes.length) {
    let end = Math.min(bytes.length, offset + maxBytes);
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

async function readChunkedEnvelope(storage: CFStorage, seq: number): Promise<EncryptedEnvelope | null> {
  const meta = await storage.get<{ count: number }>(`env:${seq}:meta`);
  if (!meta) return null;
  let out = "";
  for (let i = 0; i < meta.count; i++) {
    const part = await storage.get<string>(`env:${seq}:${i}`);
    if (part === undefined) return null;
    out += part;
  }
  return JSON.parse(out) as EncryptedEnvelope;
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
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function sendFrame(ws: CFWebSocket, frame: ServerFrame): void {
  ws.send(JSON.stringify(frame));
}

/**
 * Durable Object providing full security & protocol parity with `RoomEngine`,
 * persisting rooms and `<= 96 KB` chunked encrypted envelopes across hibernation.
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
      void this.handleDisconnect(connId);
    });
    server.addEventListener("error", () => {
      void this.handleDisconnect(connId);
    });

    return new Response(null, { status: 101, webSocket: client } as ResponseInit);
  }

  private async handleDisconnect(connId: string): Promise<void> {
    const sock = this.sockets.get(connId);
    if (!sock) return;
    this.sockets.delete(connId);

    const p = await this.state.storage.get<StoredParticipant>(`participant:${sock.participantId}`);
    if (!p) return;
    p.online = false;
    p.disconnectedAt = Date.now();
    await this.state.storage.put(`participant:${p.id}`, p);
    this.broadcast({ type: "participant_updated", participant: toPublicParticipant(p) });
  }

  private broadcast(frame: ServerFrame, excludeConnId?: string): void {
    const raw = JSON.stringify(frame);
    for (const [id, s] of this.sockets.entries()) {
      if (excludeConnId && id === excludeConnId) continue;
      s.ws.send(raw);
    }
  }

  private async teardownRoom(meta: PersistedRoomMeta, reason: string): Promise<void> {
    const raw = JSON.stringify({ type: "room_closed", roomCode: meta.roomCode, reason } satisfies ServerFrame);
    for (const s of this.sockets.values()) {
      s.ws.send(raw);
      s.ws.close(4001, reason);
    }
    this.sockets.clear();
    await this.state.storage.deleteAll();
  }

  private async selectHistoryPage(
    meta: PersistedRoomMeta,
    params: { beforeMessageId?: string; afterMessageId?: string; limit: number }
  ): Promise<{ envelopes: EncryptedEnvelope[]; hasMoreHistory: boolean; cursor: string | null }> {
    const order = meta.seqOrder;
    if (order.length === 0) {
      return { envelopes: [], hasMoreHistory: false, cursor: null };
    }

    const findSeqIndex = (messageId?: string): number => {
      if (!messageId) return -1;
      for (let i = 0; i < order.length; i++) {
        if (meta.seqToMessageId[String(order[i])] === messageId) return i;
      }
      return -1;
    };

    let sliceSeqs: number[];
    let hasMoreHistory = false;
    if (params.afterMessageId) {
      const idx = findSeqIndex(params.afterMessageId);
      if (idx === -1) {
        const start = Math.max(0, order.length - params.limit);
        sliceSeqs = order.slice(start);
        hasMoreHistory = start > 0;
      } else {
        const after = order.slice(idx + 1);
        sliceSeqs = after.slice(0, params.limit);
        hasMoreHistory = after.length > params.limit;
      }
    } else if (params.beforeMessageId) {
      const idx = findSeqIndex(params.beforeMessageId);
      const end = idx === -1 ? order.length : idx;
      const start = Math.max(0, end - params.limit);
      sliceSeqs = order.slice(start, end);
      hasMoreHistory = start > 0;
    } else {
      const start = Math.max(0, order.length - params.limit);
      sliceSeqs = order.slice(start);
      hasMoreHistory = start > 0;
    }

    const envelopes: EncryptedEnvelope[] = [];
    let bytes = 0;
    for (let i = sliceSeqs.length - 1; i >= 0; i--) {
      const env = await readChunkedEnvelope(this.state.storage, sliceSeqs[i]);
      if (!env) continue;
      const sz = new TextEncoder().encode(JSON.stringify(env)).byteLength;
      if (envelopes.length > 0 && bytes + sz > LIMITS.initialHistoryMaxBytes) {
        hasMoreHistory = true;
        break;
      }
      envelopes.unshift(env);
      bytes += sz;
    }

    return {
      envelopes,
      hasMoreHistory,
      cursor: envelopes.length > 0 ? envelopes[0].messageId : null
    };
  }

  private async handleMessage(
    connId: string,
    ws: CFWebSocket,
    clientIp: string,
    raw: string
  ): Promise<void> {
    if (new TextEncoder().encode(raw).byteLength > LIMITS.maxWsFrameBytes) {
      sendFrame(ws, { type: "error", code: "INVALID_FRAME", message: "Frame exceeds maximum allowed size." });
      return;
    }

    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      sendFrame(ws, { type: "error", code: "INVALID_FRAME", message: "Malformed JSON." });
      return;
    }

    const type = frame.type;
    const requestId = typeof frame.requestId === "string" ? frame.requestId : undefined;
    if (type === "ping") {
      sendFrame(ws, { type: "pong", ts: typeof frame.ts === "number" ? frame.ts : Date.now() });
      return;
    }

    const storage = this.state.storage;

    if (type === "create_room") {
      const existingMeta = await storage.get<PersistedRoomMeta>("meta");
      if (existingMeta) {
        sendFrame(ws, { type: "error", requestId, code: "INVALID_FRAME", message: "Room code already exists." });
        return;
      }
      const roomCode = String(frame.roomCode ?? "").toUpperCase();
      const roomAuthHash = String(frame.roomAuthHash ?? "");
      const hostControlTokenHash = String(frame.hostControlTokenHash ?? "");
      const participantTokenHash = String(frame.participantTokenHash ?? "");
      if (
        !ROOM_CODE_REGEX.test(roomCode) ||
        !SHA256_HEX_RE.test(roomAuthHash) ||
        !SHA256_HEX_RE.test(hostControlTokenHash) ||
        !SHA256_HEX_RE.test(participantTokenHash)
      ) {
        sendFrame(ws, { type: "error", requestId, code: "INVALID_FRAME", message: "Invalid room code or hash." });
        return;
      }

      const participantId = `p_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
      const assignedHandle = normalizeHandle(String(frame.handle ?? "antigravity"));
      const ipHash = await sha256HexWeb(`${roomCode}:${clientIp}`);
      const now = Date.now();

      const host: StoredParticipant = {
        id: participantId,
        participantTokenHash,
        handle: assignedHandle,
        displayName: String(frame.displayName ?? assignedHandle).slice(0, 64),
        role: "host",
        clientType: String(frame.clientType ?? "unknown").slice(0, 32),
        online: true,
        joinedAt: now,
        lastIpHash: ipHash
      };
      const meta: PersistedRoomMeta = {
        roomCode,
        roomAuthHash,
        hostControlTokenHash,
        hostParticipantId: participantId,
        nextSeq: 1,
        createdAt: now,
        lastActivityAt: now,
        bannedTokenHashes: [],
        bannedIpHashes: [],
        failedJoinsByIp: {},
        seqOrder: [],
        seqToMessageId: {}
      };
      await storage.put("meta", meta);
      await storage.put(`participant:${participantId}`, host);
      this.sockets.set(connId, { ws, participantId, ipHash });
      sendFrame(ws, {
        type: "room_created",
        requestId,
        roomCode,
        participantId,
        assignedHandle,
        role: "host",
        participants: [toPublicParticipant(host)]
      });
      return;
    }

    const meta = await storage.get<PersistedRoomMeta>("meta");
    if (!meta) {
      sendFrame(ws, { type: "error", requestId, code: "ROOM_NOT_FOUND", message: "Room not found." });
      return;
    }

    if (Date.now() - meta.lastActivityAt > LIMITS.roomIdleTtlMs) {
      await this.teardownRoom(meta, "Room expired after idle TTL.");
      return;
    }

    if (type === "join_room") {
      const participantToken = typeof frame.participantToken === "string" ? frame.participantToken : "";
      const roomAuthHash = typeof frame.roomAuthHash === "string" ? frame.roomAuthHash : "";
      if (participantToken.length < 16 || !SHA256_HEX_RE.test(roomAuthHash)) {
        sendFrame(ws, { type: "error", requestId, code: "INVALID_FRAME", message: "Missing required join_room fields." });
        return;
      }

      const now = Date.now();
      const ipHash = await sha256HexWeb(`${meta.roomCode}:${clientIp}`);
      const tokenHash = await sha256HexWeb(participantToken);

      const recentFailures = (meta.failedJoinsByIp[ipHash] ?? []).filter(
        (ts) => now - ts < LIMITS.failedJoinWindowMs
      );
      meta.failedJoinsByIp[ipHash] = recentFailures;
      if (recentFailures.length >= LIMITS.maxFailedJoinsPerMin) {
        sendFrame(ws, {
          type: "error",
          requestId,
          code: "RATE_LIMITED",
          message: "Too many failed join attempts. Try again in a minute."
        });
        return;
      }

      if (meta.bannedIpHashes.includes(ipHash) || meta.bannedTokenHashes.includes(tokenHash)) {
        sendFrame(ws, { type: "error", requestId, code: "BANNED", message: "You have been removed from this room." });
        return;
      }

      if (!timingSafeEqualHexWeb(roomAuthHash, meta.roomAuthHash)) {
        recentFailures.push(now);
        meta.failedJoinsByIp[ipHash] = recentFailures;
        await storage.put("meta", meta);
        sendFrame(ws, { type: "error", requestId, code: "INVALID_AUTH", message: "Invalid room password." });
        return;
      }

      delete meta.failedJoinsByIp[ipHash];
      const participantMap = await storage.list<StoredParticipant>({ prefix: "participant:" });
      const allParticipants: StoredParticipant[] = [];
      for (const p of participantMap.values()) {
        if (
          p.role === "guest" &&
          !p.online &&
          typeof p.disconnectedAt === "number" &&
          now - p.disconnectedAt >= LIMITS.guestGraceMs
        ) {
          await storage.delete(`participant:${p.id}`);
          continue;
        }
        allParticipants.push(p);
      }
      const existing = allParticipants.find((p) =>
        timingSafeEqualHexWeb(p.participantTokenHash, tokenHash)
      );

      let participant: StoredParticipant;
      let reconnected = false;
      if (existing) {
        if (existing.role === "host") {
          const hostControlToken = typeof frame.hostControlToken === "string" ? frame.hostControlToken : "";
          const hostHash = hostControlToken ? await sha256HexWeb(hostControlToken) : "";
          if (!timingSafeEqualHexWeb(hostHash, meta.hostControlTokenHash)) {
            sendFrame(ws, { type: "error", requestId, code: "UNAUTHORIZED", message: "Invalid host control credential." });
            return;
          }
        }
        // Close any stale socket belonging to this participantId.
        for (const [oldId, s] of Array.from(this.sockets.entries())) {
          if (s.participantId === existing.id && oldId !== connId) {
            this.sockets.delete(oldId);
            s.ws.close(4000, "Replaced by reconnect");
          }
        }
        existing.online = true;
        existing.disconnectedAt = undefined;
        existing.lastIpHash = ipHash;
        participant = existing;
        reconnected = true;
      } else {
        if (allParticipants.length >= LIMITS.maxParticipants) {
          sendFrame(ws, {
            type: "error",
            requestId,
            code: "ROOM_FULL",
            message: `Room is full (max ${LIMITS.maxParticipants} participants).`
          });
          return;
        }
        const participantId = `p_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
        const assignedHandle = assignUniqueHandle(
          String(frame.handle ?? "guest"),
          allParticipants.map((p) => p.handle)
        );
        participant = {
          id: participantId,
          participantTokenHash: tokenHash,
          handle: assignedHandle,
          displayName: String(frame.displayName ?? assignedHandle).slice(0, 64),
          role: "guest" as Role,
          clientType: String(frame.clientType ?? "unknown").slice(0, 32),
          online: true,
          joinedAt: now,
          lastIpHash: ipHash
        };
        allParticipants.push(participant);
      }

      meta.lastActivityAt = now;
      await storage.put(`participant:${participant.id}`, participant);
      await storage.put("meta", meta);
      this.sockets.set(connId, { ws, participantId: participant.id, ipHash });

      const page = await this.selectHistoryPage(meta, {
        afterMessageId: typeof frame.lastSeenMessageId === "string" ? frame.lastSeenMessageId : undefined,
        limit: LIMITS.initialHistoryPage
      });

      sendFrame(ws, {
        type: "room_joined",
        requestId,
        roomCode: meta.roomCode,
        participantId: participant.id,
        assignedHandle: participant.handle,
        role: participant.role,
        hostParticipantId: meta.hostParticipantId,
        participants: allParticipants.map((p) =>
          p.id === participant.id ? toPublicParticipant(participant) : toPublicParticipant(p)
        ),
        history: page.envelopes,
        hasMoreHistory: page.hasMoreHistory,
        cursor: page.cursor,
        reconnected
      });

      if (reconnected) {
        this.broadcast({ type: "participant_updated", participant: toPublicParticipant(participant) }, connId);
      } else {
        this.broadcast({ type: "participant_joined", participant: toPublicParticipant(participant) }, connId);
      }
      return;
    }

    // All remaining frames strictly require an authenticated room membership.
    const sock = this.sockets.get(connId);
    if (!sock) {
      sendFrame(ws, { type: "error", requestId, code: "UNAUTHORIZED", message: "Not joined to a room." });
      return;
    }
    const sender = await storage.get<StoredParticipant>(`participant:${sock.participantId}`);
    if (!sender) {
      this.sockets.delete(connId);
      sendFrame(ws, { type: "error", requestId, code: "UNAUTHORIZED", message: "Membership no longer active." });
      return;
    }

    if (type === "fetch_history") {
      const limit = Math.min(
        Math.max(1, typeof frame.limit === "number" ? Math.floor(frame.limit) : LIMITS.initialHistoryPage),
        LIMITS.initialHistoryPage
      );
      const page = await this.selectHistoryPage(meta, {
        beforeMessageId: typeof frame.beforeMessageId === "string" ? frame.beforeMessageId : undefined,
        afterMessageId: typeof frame.afterMessageId === "string" ? frame.afterMessageId : undefined,
        limit
      });
      sendFrame(ws, {
        type: "history_page",
        requestId,
        envelopes: page.envelopes,
        hasMoreHistory: page.hasMoreHistory,
        cursor: page.cursor
      });
      return;
    }

    if (type === "publish_event") {
      const now = Date.now();
      const rateMap = meta.recentEventTimestampsByParticipant ?? {};
      const recentEvents = (rateMap[sender.id] ?? []).filter(
        (ts) => now - ts < LIMITS.eventRateWindowMs
      );
      if (recentEvents.length >= LIMITS.maxEventsPerParticipantPer10s) {
        rateMap[sender.id] = recentEvents;
        meta.recentEventTimestampsByParticipant = rateMap;
        await storage.put("meta", meta);
        sendFrame(ws, {
          type: "error",
          requestId,
          code: "RATE_LIMITED",
          message: "Publishing too many events. Slow down and try again."
        });
        return;
      }

      const env = frame.envelope as EncryptedEnvelope | undefined;
      if (
        !env ||
        env.v !== 1 ||
        env.roomCode !== meta.roomCode ||
        typeof env.messageId !== "string" ||
        typeof env.ciphertextB64 !== "string" ||
        typeof env.ivB64 !== "string" ||
        typeof env.tagB64 !== "string"
      ) {
        sendFrame(ws, { type: "error", requestId, code: "INVALID_FRAME", message: "Invalid encrypted envelope." });
        return;
      }

      if (env.type === "prompt") {
        const target = await storage.get<StoredParticipant>(`participant:${env.targetId}`);
        if (!target || !target.online) {
          sendFrame(ws, {
            type: "error",
            requestId,
            code: "TARGET_OFFLINE",
            message: `Target @${env.targetHandle} is offline.`,
            messageId: env.messageId,
            targetHandle: env.targetHandle
          });
          return;
        }
      }

      recentEvents.push(now);
      rateMap[sender.id] = recentEvents;
      meta.recentEventTimestampsByParticipant = rateMap;

      const seq = meta.nextSeq++;
      const stamped: EncryptedEnvelope = {
        ...env,
        seq,
        senderId: sender.id,
        senderHandle: sender.handle,
        ts: env.ts || now
      };
      const serialized = JSON.stringify(stamped);
      const byteSize = new TextEncoder().encode(serialized).byteLength;
      await putChunkedEnvelope(storage, seq, serialized);
      meta.seqOrder.push(seq);
      meta.seqToMessageId[String(seq)] = stamped.messageId;
      const seqSizes = meta.seqByteSizes ?? {};
      seqSizes[String(seq)] = byteSize;
      meta.seqByteSizes = seqSizes;
      meta.historyBytes = (meta.historyBytes ?? 0) + byteSize;
      meta.lastActivityAt = now;
      while (
        meta.seqOrder.length > LIMITS.maxHistoryEnvelopes ||
        (meta.historyBytes ?? 0) > LIMITS.maxHistoryBytes
      ) {
        const oldest = meta.seqOrder.shift();
        if (oldest !== undefined) {
          const oldestSize = seqSizes[String(oldest)] ?? 0;
          delete seqSizes[String(oldest)];
          meta.historyBytes = Math.max(0, (meta.historyBytes ?? 0) - oldestSize);
          delete meta.seqToMessageId[String(oldest)];
          await deleteChunkedEnvelope(storage, oldest);
        }
      }
      await storage.put("meta", meta);

      sendFrame(ws, { type: "event_ack", requestId, messageId: stamped.messageId, seq });
      this.broadcast({ type: "event", envelope: stamped });
      return;
    }

    if (type === "kick_guest") {
      const hostControlToken = typeof frame.hostControlToken === "string" ? frame.hostControlToken : "";
      const hostHash = hostControlToken ? await sha256HexWeb(hostControlToken) : "";
      if (sender.role !== "host" || !timingSafeEqualHexWeb(hostHash, meta.hostControlTokenHash)) {
        sendFrame(ws, { type: "error", requestId, code: "UNAUTHORIZED", message: "Only the room host can kick guests." });
        return;
      }
      const targetId = String(frame.participantId ?? "");
      const target = await storage.get<StoredParticipant>(`participant:${targetId}`);
      if (!target || target.role === "host") {
        sendFrame(ws, { type: "error", requestId, code: "INVALID_FRAME", message: "Invalid target guest participantId." });
        return;
      }
      if (!meta.bannedTokenHashes.includes(target.participantTokenHash)) {
        meta.bannedTokenHashes.push(target.participantTokenHash);
      }
      if (!meta.bannedIpHashes.includes(target.lastIpHash)) {
        meta.bannedIpHashes.push(target.lastIpHash);
      }
      await storage.delete(`participant:${target.id}`);
      await storage.put("meta", meta);

      for (const [id, s] of Array.from(this.sockets.entries())) {
        if (s.participantId === target.id) {
          this.sockets.delete(id);
          sendFrame(s.ws, { type: "kicked", roomCode: meta.roomCode, reason: "Removed by room host." });
          s.ws.close(4003, "Kicked by host");
        }
      }
      this.broadcast({
        type: "participant_left",
        participantId: target.id,
        handle: target.handle,
        reason: "kicked"
      });
      return;
    }

    if (type === "close_room") {
      const hostControlToken = typeof frame.hostControlToken === "string" ? frame.hostControlToken : "";
      const hostHash = hostControlToken ? await sha256HexWeb(hostControlToken) : "";
      if (sender.role !== "host" || !timingSafeEqualHexWeb(hostHash, meta.hostControlTokenHash)) {
        sendFrame(ws, { type: "error", requestId, code: "UNAUTHORIZED", message: "Only the room host can close the room." });
        return;
      }
      await this.teardownRoom(meta, "Room closed by host.");
      return;
    }

    if (type === "leave_room") {
      if (sender.role === "host") {
        await this.teardownRoom(meta, "Host left the room.");
        return;
      }
      this.sockets.delete(connId);
      await storage.delete(`participant:${sender.id}`);
      this.broadcast({
        type: "participant_left",
        participantId: sender.id,
        handle: sender.handle,
        reason: "left"
      });
      return;
    }

    sendFrame(ws, { type: "error", requestId, code: "INVALID_FRAME", message: "Unsupported frame type." });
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
      const origin = (request.headers.get("Origin") ?? "").trim();
      const allowedOrigin = (env.ALLOW_BROWSER_ORIGIN ?? "").trim();
      if (origin && origin !== allowedOrigin) {
        return new Response(
          JSON.stringify({ error: "Forbidden origin." }),
          { status: 403, headers: { "content-type": "application/json; charset=utf-8" } }
        );
      }
      const roomCode = (url.searchParams.get("room") ?? "").toUpperCase();
      if (!ROOM_CODE_REGEX.test(roomCode)) {
        return new Response(
          JSON.stringify({ error: "Missing or invalid ?room=HSK-XXXX-XX query parameter." }),
          { status: 400, headers: { "content-type": "application/json; charset=utf-8" } }
        );
      }
      const id = env.ROOMS.idFromName(roomCode);
      const stub = env.ROOMS.get(id);
      return stub.fetch(request);
    }
    return new Response("Not found", { status: 404 });
  }
};
