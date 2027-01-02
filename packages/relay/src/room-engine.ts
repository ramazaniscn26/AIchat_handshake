import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import {
  LIMITS,
  ROOM_CODE_REGEX,
  assignUniqueHandle,
  normalizeHandle,
  type ClientFrame,
  type EncryptedEnvelope,
  type ParticipantInfo,
  type RelayErrorCode,
  type Role,
  type ServerFrame
} from "@aichat-handshake/protocol/browser";

export interface ConnectionSink {
  id: string;
  clientIp: string;
  send(frame: ServerFrame): void;
  close(code?: number, reason?: string): void;
}

interface StoredParticipant {
  id: string;
  participantTokenHash: string;
  handle: string;
  displayName: string;
  role: Role;
  clientType: string;
  online: boolean;
  joinedAt: number;
  disconnectedAt?: number;
  socketId?: string;
  lastIpHash: string;
  recentEventTimestamps: number[];
  graceTimer?: ReturnType<typeof setTimeout>;
}

interface RelayRoom {
  roomCode: string;
  roomAuthHash: string;
  hostControlTokenHash: string;
  hostParticipantId: string;
  participants: Map<string, StoredParticipant>;
  bannedTokenHashes: Set<string>;
  bannedIpHashes: Set<string>;
  encryptedHistory: EncryptedEnvelope[];
  historyBytes: number;
  nextSeq: number;
  createdAt: number;
  lastActivityAt: number;
  failedJoinsByIp: Map<string, number[]>;
}

export interface RoomEngineOptions {
  hostGraceMs?: number;
  guestGraceMs?: number;
  roomIdleTtlMs?: number;
  maxParticipants?: number;
  maxRooms?: number;
  maxCreatesPerIpPerMin?: number;
  createRoomWindowMs?: number;
  maxHistoryEnvelopes?: number;
  maxHistoryBytes?: number;
  maxFailedJoinsPerMin?: number;
  failedJoinWindowMs?: number;
  maxEventsPerParticipantPer10s?: number;
  eventRateWindowMs?: number;
  initialHistoryPage?: number;
  initialHistoryMaxBytes?: number;
}

const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;

function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length || a.length === 0 || a.length % 2 !== 0) return false;
  if (!/^[0-9a-fA-F]+$/.test(a) || !/^[0-9a-fA-F]+$/.test(b)) return false;
  const bufA = Buffer.from(a, "hex");
  const bufB = Buffer.from(b, "hex");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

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

function makeParticipantId(): string {
  return `p_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

/**
 * Transport-agnostic E2EE room relay engine.
 * Never decrypts messages and never persists room passwords.
 */
export class RoomEngine {
  private readonly rooms = new Map<string, RelayRoom>();
  private readonly connections = new Map<string, ConnectionSink>();
  private readonly socketMembership = new Map<string, { roomCode: string; participantId: string }>();
  private readonly createsByIp = new Map<string, number[]>();
  private readonly opts: Required<RoomEngineOptions>;
  private readonly sweepTimer: ReturnType<typeof setInterval>;

  constructor(options: RoomEngineOptions = {}) {
    this.opts = {
      hostGraceMs: options.hostGraceMs ?? LIMITS.hostGraceMs,
      guestGraceMs: options.guestGraceMs ?? LIMITS.guestGraceMs,
      roomIdleTtlMs: options.roomIdleTtlMs ?? LIMITS.roomIdleTtlMs,
      maxParticipants: options.maxParticipants ?? LIMITS.maxParticipants,
      maxRooms: options.maxRooms ?? LIMITS.maxRooms,
      maxCreatesPerIpPerMin: options.maxCreatesPerIpPerMin ?? LIMITS.maxCreatesPerIpPerMin,
      createRoomWindowMs: options.createRoomWindowMs ?? LIMITS.createRoomWindowMs,
      maxHistoryEnvelopes: options.maxHistoryEnvelopes ?? LIMITS.maxHistoryEnvelopes,
      maxHistoryBytes: options.maxHistoryBytes ?? LIMITS.maxHistoryBytes,
      maxFailedJoinsPerMin: options.maxFailedJoinsPerMin ?? LIMITS.maxFailedJoinsPerMin,
      failedJoinWindowMs: options.failedJoinWindowMs ?? LIMITS.failedJoinWindowMs,
      maxEventsPerParticipantPer10s:
        options.maxEventsPerParticipantPer10s ?? LIMITS.maxEventsPerParticipantPer10s,
      eventRateWindowMs: options.eventRateWindowMs ?? LIMITS.eventRateWindowMs,
      initialHistoryPage: options.initialHistoryPage ?? LIMITS.initialHistoryPage,
      initialHistoryMaxBytes: options.initialHistoryMaxBytes ?? LIMITS.initialHistoryMaxBytes
    };

    this.sweepTimer = setInterval(() => this.sweepIdleRooms(), 60_000);
    this.sweepTimer.unref?.();
  }

  get activeRoomCount(): number {
    return this.rooms.size;
  }

  /** Test & inspection helper returning raw stored envelopes (always encrypted). */
  getStoredEnvelopes(roomCode: string): ReadonlyArray<EncryptedEnvelope> {
    return this.rooms.get(roomCode)?.encryptedHistory ?? [];
  }

  registerConnection(conn: ConnectionSink): void {
    this.connections.set(conn.id, conn);
  }

  handleMessage(connId: string, rawText: string): void {
    const conn = this.connections.get(connId);
    if (!conn) return;

    if (Buffer.byteLength(rawText, "utf8") > LIMITS.maxWsFrameBytes) {
      this.sendError(conn, "INVALID_FRAME", "Frame exceeds maximum allowed size.");
      return;
    }

    let frame: ClientFrame;
    try {
      frame = JSON.parse(rawText) as ClientFrame;
    } catch {
      this.sendError(conn, "INVALID_FRAME", "Malformed JSON frame.");
      return;
    }

    if (!frame || typeof frame !== "object" || typeof frame.type !== "string") {
      this.sendError(conn, "INVALID_FRAME", "Missing frame type.");
      return;
    }

    switch (frame.type) {
      case "ping":
        conn.send({ type: "pong", ts: typeof frame.ts === "number" ? frame.ts : Date.now() });
        break;
      case "create_room":
        this.onCreateRoom(conn, frame);
        break;
      case "join_room":
        this.onJoinRoom(conn, frame);
        break;
      case "fetch_history":
        this.onFetchHistory(conn, frame);
        break;
      case "publish_event":
        this.onPublishEvent(conn, frame);
        break;
      case "kick_guest":
        this.onKickGuest(conn, frame);
        break;
      case "close_room":
        this.onCloseRoom(conn, frame);
        break;
      case "leave_room":
        this.onLeaveRoom(conn, frame);
        break;
      default:
        this.sendError(conn, "INVALID_FRAME", "Unsupported frame type.");
    }
  }

  handleDisconnect(connId: string): void {
    this.connections.delete(connId);
    const membership = this.socketMembership.get(connId);
    if (!membership) return;
    this.socketMembership.delete(connId);

    const room = this.rooms.get(membership.roomCode);
    if (!room) return;
    const participant = room.participants.get(membership.participantId);
    if (!participant || participant.socketId !== connId) return;

    participant.online = false;
    participant.socketId = undefined;
    participant.disconnectedAt = Date.now();
    this.broadcast(room, { type: "participant_updated", participant: toPublicParticipant(participant) });

    if (participant.graceTimer) clearTimeout(participant.graceTimer);
    const graceMs = participant.role === "host" ? this.opts.hostGraceMs : this.opts.guestGraceMs;
    participant.graceTimer = setTimeout(() => {
      if (participant.online) return;
      if (participant.role === "host") {
        this.teardownRoom(room, "Host did not reconnect within grace window.");
      } else {
        room.participants.delete(participant.id);
        this.broadcast(room, {
          type: "participant_left",
          participantId: participant.id,
          handle: participant.handle,
          reason: "expired"
        });
      }
    }, graceMs);
    participant.graceTimer.unref?.();
  }

  sweepIdleRooms(now = Date.now()): void {
    for (const room of Array.from(this.rooms.values())) {
      if (now - room.lastActivityAt > this.opts.roomIdleTtlMs) {
        this.teardownRoom(room, "Room expired after idle TTL.");
      }
    }
  }

  dispose(): void {
    clearInterval(this.sweepTimer);
    for (const room of this.rooms.values()) {
      for (const p of room.participants.values()) {
        if (p.graceTimer) clearTimeout(p.graceTimer);
      }
    }
    this.rooms.clear();
    this.connections.clear();
    this.socketMembership.clear();
    this.createsByIp.clear();
  }

  private onCreateRoom(
    conn: ConnectionSink,
    frame: Extract<ClientFrame, { type: "create_room" }>
  ): void {
    if (
      typeof frame.roomCode !== "string" ||
      typeof frame.roomAuthHash !== "string" ||
      typeof frame.hostControlTokenHash !== "string" ||
      typeof frame.participantTokenHash !== "string"
    ) {
      this.sendError(conn, "INVALID_FRAME", "Missing required create_room fields.", frame.requestId);
      return;
    }

    const roomCode = frame.roomCode.toUpperCase();
    if (
      !ROOM_CODE_REGEX.test(roomCode) ||
      !SHA256_HEX_RE.test(frame.roomAuthHash) ||
      !SHA256_HEX_RE.test(frame.hostControlTokenHash) ||
      !SHA256_HEX_RE.test(frame.participantTokenHash)
    ) {
      this.sendError(conn, "INVALID_FRAME", "Invalid room code or auth hash format.", frame.requestId);
      return;
    }

    const now = Date.now();
    const createKey = sha256Hex(`create:${conn.clientIp}`);
    const recentCreates = (this.createsByIp.get(createKey) ?? []).filter(
      (ts) => now - ts < this.opts.createRoomWindowMs
    );
    if (recentCreates.length >= this.opts.maxCreatesPerIpPerMin) {
      this.createsByIp.set(createKey, recentCreates);
      this.sendError(
        conn,
        "RATE_LIMITED",
        "Too many rooms created recently. Try again in a minute.",
        frame.requestId
      );
      return;
    }

    if (this.rooms.size >= this.opts.maxRooms) {
      this.sendError(
        conn,
        "ROOM_FULL",
        "Relay has reached maximum active room capacity.",
        frame.requestId
      );
      return;
    }

    if (this.rooms.has(roomCode)) {
      this.sendError(conn, "INVALID_FRAME", "Room code already exists.", frame.requestId);
      return;
    }

    recentCreates.push(now);
    this.createsByIp.set(createKey, recentCreates);

    this.detachExistingMembership(conn.id);

    const participantId = makeParticipantId();
    const assignedHandle = normalizeHandle(frame.handle || "antigravity");
    const ipHash = sha256Hex(`${roomCode}:${conn.clientIp}`);

    const host: StoredParticipant = {
      id: participantId,
      participantTokenHash: frame.participantTokenHash,
      handle: assignedHandle,
      displayName: (frame.displayName || assignedHandle).slice(0, 64),
      role: "host",
      clientType: (frame.clientType || "unknown").slice(0, 32),
      online: true,
      joinedAt: now,
      socketId: conn.id,
      lastIpHash: ipHash,
      recentEventTimestamps: []
    };

    const room: RelayRoom = {
      roomCode,
      roomAuthHash: frame.roomAuthHash,
      hostControlTokenHash: frame.hostControlTokenHash,
      hostParticipantId: participantId,
      participants: new Map([[participantId, host]]),
      bannedTokenHashes: new Set(),
      bannedIpHashes: new Set(),
      encryptedHistory: [],
      historyBytes: 0,
      nextSeq: 1,
      createdAt: now,
      lastActivityAt: now,
      failedJoinsByIp: new Map()
    };

    this.rooms.set(roomCode, room);
    this.socketMembership.set(conn.id, { roomCode, participantId });

    conn.send({
      type: "room_created",
      requestId: frame.requestId,
      roomCode,
      participantId,
      assignedHandle,
      role: "host",
      participants: [toPublicParticipant(host)]
    });
  }

  private onJoinRoom(
    conn: ConnectionSink,
    frame: Extract<ClientFrame, { type: "join_room" }>
  ): void {
    if (
      typeof frame.roomCode !== "string" ||
      typeof frame.roomAuthHash !== "string" ||
      typeof frame.participantToken !== "string" ||
      frame.participantToken.length < 16
    ) {
      this.sendError(conn, "INVALID_FRAME", "Missing required join_room fields.", frame.requestId);
      return;
    }

    const roomCode = frame.roomCode.toUpperCase();
    const room = this.rooms.get(roomCode);
    if (!room) {
      this.sendError(conn, "ROOM_NOT_FOUND", `Room ${roomCode} was not found.`, frame.requestId);
      return;
    }

    const participantTokenHash = sha256Hex(frame.participantToken);
    const now = Date.now();
    const ipHash = sha256Hex(`${roomCode}:${conn.clientIp}`);

    // Rate-limit failed join attempts per IP per room.
    const recentFailures = (room.failedJoinsByIp.get(ipHash) ?? []).filter(
      (ts) => now - ts < this.opts.failedJoinWindowMs
    );
    room.failedJoinsByIp.set(ipHash, recentFailures);
    if (recentFailures.length >= this.opts.maxFailedJoinsPerMin) {
      this.sendError(
        conn,
        "RATE_LIMITED",
        "Too many failed join attempts. Try again in a minute.",
        frame.requestId
      );
      return;
    }

    // Check bans before admitting.
    if (
      room.bannedTokenHashes.has(participantTokenHash) ||
      room.bannedIpHashes.has(ipHash)
    ) {
      this.sendError(conn, "BANNED", "You have been removed from this room.", frame.requestId);
      return;
    }

    if (!constantTimeEqualHex(frame.roomAuthHash, room.roomAuthHash)) {
      recentFailures.push(now);
      room.failedJoinsByIp.set(ipHash, recentFailures);
      this.sendError(conn, "INVALID_AUTH", "Invalid room password.", frame.requestId);
      return;
    }

    // Successful auth clears failure history for this IP.
    room.failedJoinsByIp.delete(ipHash);
    this.detachExistingMembership(conn.id);
    this.pruneExpiredOfflineGuests(room, now);

    // Check if this is a reconnect matching an existing participantTokenHash.
    let existing: StoredParticipant | undefined;
    for (const p of room.participants.values()) {
      if (constantTimeEqualHex(p.participantTokenHash, participantTokenHash)) {
        existing = p;
        break;
      }
    }

    let participant: StoredParticipant;
    let reconnected = false;

    if (existing) {
      // Host reconnect requires matching raw hostControlToken (server hashes before compare).
      if (
        existing.role === "host" &&
        (typeof frame.hostControlToken !== "string" ||
          !constantTimeEqualHex(sha256Hex(frame.hostControlToken), room.hostControlTokenHash))
      ) {
        this.sendError(conn, "UNAUTHORIZED", "Invalid host control credential.", frame.requestId);
        return;
      }

      if (existing.graceTimer) {
        clearTimeout(existing.graceTimer);
        existing.graceTimer = undefined;
      }
      if (existing.socketId && existing.socketId !== conn.id) {
        this.socketMembership.delete(existing.socketId);
        this.connections.get(existing.socketId)?.close(4000, "Replaced by reconnect");
      }

      existing.online = true;
      existing.socketId = conn.id;
      existing.disconnectedAt = undefined;
      existing.lastIpHash = ipHash;
      participant = existing;
      reconnected = true;
    } else {
      if (room.participants.size >= this.opts.maxParticipants) {
        this.sendError(
          conn,
          "ROOM_FULL",
          `Room is full (max ${this.opts.maxParticipants} participants).`,
          frame.requestId
        );
        return;
      }

      const participantId = makeParticipantId();
      const existingHandles = Array.from(room.participants.values(), (p) => p.handle);
      const assignedHandle = assignUniqueHandle(frame.handle || "guest", existingHandles);

      participant = {
        id: participantId,
        participantTokenHash,
        handle: assignedHandle,
        displayName: (frame.displayName || assignedHandle).slice(0, 64),
        role: "guest",
        clientType: (frame.clientType || "unknown").slice(0, 32),
        online: true,
        joinedAt: now,
        socketId: conn.id,
        lastIpHash: ipHash,
        recentEventTimestamps: []
      };
      room.participants.set(participantId, participant);
    }

    room.lastActivityAt = now;
    this.socketMembership.set(conn.id, { roomCode, participantId: participant.id });

    const page = this.selectHistoryPage(room, {
      afterMessageId: frame.lastSeenMessageId,
      limit: this.opts.initialHistoryPage
    });

    conn.send({
      type: "room_joined",
      requestId: frame.requestId,
      roomCode,
      participantId: participant.id,
      assignedHandle: participant.handle,
      role: participant.role,
      hostParticipantId: room.hostParticipantId,
      participants: Array.from(room.participants.values(), toPublicParticipant),
      history: page.envelopes,
      hasMoreHistory: page.hasMoreHistory,
      cursor: page.cursor,
      reconnected
    });

    if (reconnected) {
      this.broadcastExcept(room, conn.id, {
        type: "participant_updated",
        participant: toPublicParticipant(participant)
      });
    } else {
      this.broadcastExcept(room, conn.id, {
        type: "participant_joined",
        participant: toPublicParticipant(participant)
      });
    }
  }

  private onFetchHistory(
    conn: ConnectionSink,
    frame: Extract<ClientFrame, { type: "fetch_history" }>
  ): void {
    const ctx = this.requireMember(conn, frame.requestId);
    if (!ctx) return;

    const limit = Math.min(
      Math.max(1, typeof frame.limit === "number" ? Math.floor(frame.limit) : this.opts.initialHistoryPage),
      this.opts.initialHistoryPage
    );

    const page = this.selectHistoryPage(ctx.room, {
      beforeMessageId: frame.beforeMessageId,
      afterMessageId: frame.afterMessageId,
      limit
    });

    conn.send({
      type: "history_page",
      requestId: frame.requestId,
      envelopes: page.envelopes,
      hasMoreHistory: page.hasMoreHistory,
      cursor: page.cursor
    });
  }

  private onPublishEvent(
    conn: ConnectionSink,
    frame: Extract<ClientFrame, { type: "publish_event" }>
  ): void {
    const ctx = this.requireMember(conn, frame.requestId);
    if (!ctx) return;
    const { room, participant } = ctx;

    const now = Date.now();
    participant.recentEventTimestamps = participant.recentEventTimestamps.filter(
      (ts) => now - ts < this.opts.eventRateWindowMs
    );
    if (participant.recentEventTimestamps.length >= this.opts.maxEventsPerParticipantPer10s) {
      this.sendError(
        conn,
        "RATE_LIMITED",
        "Publishing too many events. Slow down and try again.",
        frame.requestId
      );
      return;
    }

    const env = frame.envelope;
    if (
      !env ||
      env.v !== 1 ||
      env.roomCode !== room.roomCode ||
      typeof env.messageId !== "string" ||
      typeof env.ciphertextB64 !== "string" ||
      typeof env.ivB64 !== "string" ||
      typeof env.tagB64 !== "string"
    ) {
      this.sendError(conn, "INVALID_FRAME", "Invalid encrypted envelope.", frame.requestId);
      return;
    }
    participant.recentEventTimestamps.push(now);

    // Fail fast if a prompt targets an offline participant.
    if (env.type === "prompt") {
      const target = room.participants.get(env.targetId);
      if (!target || !target.online) {
        conn.send({
          type: "error",
          requestId: frame.requestId,
          code: "TARGET_OFFLINE",
          message: `Target @${env.targetHandle} is offline.`,
          messageId: env.messageId,
          targetHandle: env.targetHandle
        });
        return;
      }
    }

    // Stamp authoritative sender fields and monotonic seq.
    const stamped: EncryptedEnvelope = {
      ...env,
      seq: room.nextSeq++,
      senderId: participant.id,
      senderHandle: participant.handle,
      ts: env.ts || Date.now()
    };

    const byteSize = Buffer.byteLength(JSON.stringify(stamped), "utf8");
    room.encryptedHistory.push(stamped);
    room.historyBytes += byteSize;
    room.lastActivityAt = Date.now();

    while (
      room.encryptedHistory.length > this.opts.maxHistoryEnvelopes ||
      room.historyBytes > this.opts.maxHistoryBytes
    ) {
      const removed = room.encryptedHistory.shift();
      if (!removed) break;
      room.historyBytes -= Buffer.byteLength(JSON.stringify(removed), "utf8");
    }

    conn.send({
      type: "event_ack",
      requestId: frame.requestId,
      messageId: stamped.messageId,
      seq: stamped.seq!
    });

    this.broadcast(room, { type: "event", envelope: stamped });
  }

  private onKickGuest(
    conn: ConnectionSink,
    frame: Extract<ClientFrame, { type: "kick_guest" }>
  ): void {
    const ctx = this.requireMember(conn, frame.requestId);
    if (!ctx) return;
    const { room, participant } = ctx;

    if (
      participant.role !== "host" ||
      typeof frame.hostControlToken !== "string" ||
      !constantTimeEqualHex(sha256Hex(frame.hostControlToken), room.hostControlTokenHash)
    ) {
      this.sendError(conn, "UNAUTHORIZED", "Only the room host can kick guests.", frame.requestId);
      return;
    }

    const target = room.participants.get(frame.participantId);
    if (!target || target.role === "host") {
      this.sendError(conn, "INVALID_FRAME", "Invalid target guest participantId.", frame.requestId);
      return;
    }

    if (target.graceTimer) clearTimeout(target.graceTimer);
    room.bannedTokenHashes.add(target.participantTokenHash);
    room.bannedIpHashes.add(target.lastIpHash);
    room.participants.delete(target.id);

    if (target.socketId) {
      this.socketMembership.delete(target.socketId);
      const targetConn = this.connections.get(target.socketId);
      if (targetConn) {
        targetConn.send({
          type: "kicked",
          roomCode: room.roomCode,
          reason: "Removed by room host."
        });
        targetConn.close(4003, "Kicked by host");
      }
    }

    this.broadcast(room, {
      type: "participant_left",
      participantId: target.id,
      handle: target.handle,
      reason: "kicked"
    });
  }

  private onCloseRoom(
    conn: ConnectionSink,
    frame: Extract<ClientFrame, { type: "close_room" }>
  ): void {
    const ctx = this.requireMember(conn, frame.requestId);
    if (!ctx) return;
    const { room, participant } = ctx;

    if (
      participant.role !== "host" ||
      typeof frame.hostControlToken !== "string" ||
      !constantTimeEqualHex(sha256Hex(frame.hostControlToken), room.hostControlTokenHash)
    ) {
      this.sendError(conn, "UNAUTHORIZED", "Only the room host can close the room.", frame.requestId);
      return;
    }

    this.teardownRoom(room, "Room closed by host.");
  }

  private onLeaveRoom(
    conn: ConnectionSink,
    frame: Extract<ClientFrame, { type: "leave_room" }>
  ): void {
    const ctx = this.requireMember(conn, frame.requestId);
    if (!ctx) return;
    const { room, participant } = ctx;

    if (participant.role === "host") {
      this.teardownRoom(room, "Host left the room.");
      return;
    }

    if (participant.graceTimer) clearTimeout(participant.graceTimer);
    this.socketMembership.delete(conn.id);
    room.participants.delete(participant.id);

    this.broadcast(room, {
      type: "participant_left",
      participantId: participant.id,
      handle: participant.handle,
      reason: "left"
    });
  }

  private teardownRoom(room: RelayRoom, reason: string): void {
    this.rooms.delete(room.roomCode);
    for (const p of room.participants.values()) {
      if (p.graceTimer) clearTimeout(p.graceTimer);
      if (p.socketId) {
        this.socketMembership.delete(p.socketId);
        const c = this.connections.get(p.socketId);
        if (c) {
          c.send({ type: "room_closed", roomCode: room.roomCode, reason });
          c.close(4001, reason);
        }
      }
    }
    room.participants.clear();
  }

  private selectHistoryPage(
    room: RelayRoom,
    params: { beforeMessageId?: string; afterMessageId?: string; limit: number }
  ): { envelopes: EncryptedEnvelope[]; hasMoreHistory: boolean; cursor: string | null } {
    const all = room.encryptedHistory;
    if (all.length === 0) {
      return { envelopes: [], hasMoreHistory: false, cursor: null };
    }

    let slice: EncryptedEnvelope[];
    let hasMoreHistory = false;

    if (params.afterMessageId) {
      const idx = all.findIndex((e) => e.messageId === params.afterMessageId);
      if (idx === -1) {
        // Missed cursor evicted; return latest page.
        const start = Math.max(0, all.length - params.limit);
        slice = all.slice(start);
        hasMoreHistory = start > 0;
      } else {
        const after = all.slice(idx + 1);
        slice = after.slice(0, params.limit);
        hasMoreHistory = after.length > params.limit;
      }
    } else if (params.beforeMessageId) {
      const idx = all.findIndex((e) => e.messageId === params.beforeMessageId);
      const end = idx === -1 ? all.length : idx;
      const start = Math.max(0, end - params.limit);
      slice = all.slice(start, end);
      hasMoreHistory = start > 0;
    } else {
      const start = Math.max(0, all.length - params.limit);
      slice = all.slice(start);
      hasMoreHistory = start > 0;
    }

    // Enforce max byte cap for a single history page.
    let bytes = 0;
    const bounded: EncryptedEnvelope[] = [];
    for (let i = slice.length - 1; i >= 0; i--) {
      const env = slice[i];
      const sz = Buffer.byteLength(JSON.stringify(env), "utf8");
      if (bounded.length > 0 && bytes + sz > this.opts.initialHistoryMaxBytes) {
        hasMoreHistory = true;
        break;
      }
      bounded.unshift(env);
      bytes += sz;
    }

    const cursor = bounded.length > 0 ? bounded[0].messageId : null;
    return { envelopes: bounded, hasMoreHistory, cursor };
  }

  private pruneExpiredOfflineGuests(room: RelayRoom, now: number): void {
    for (const [id, p] of Array.from(room.participants.entries())) {
      if (
        p.role === "guest" &&
        !p.online &&
        p.disconnectedAt !== undefined &&
        now - p.disconnectedAt >= this.opts.guestGraceMs
      ) {
        if (p.graceTimer) clearTimeout(p.graceTimer);
        room.participants.delete(id);
      }
    }
  }

  private detachExistingMembership(connId: string): void {
    if (this.socketMembership.has(connId)) {
      this.handleDisconnect(connId);
    }
  }

  private requireMember(
    conn: ConnectionSink,
    requestId?: string
  ): { room: RelayRoom; participant: StoredParticipant } | null {
    const membership = this.socketMembership.get(conn.id);
    if (!membership) {
      this.sendError(conn, "UNAUTHORIZED", "Not joined to a room.", requestId);
      return null;
    }
    const room = this.rooms.get(membership.roomCode);
    const participant = room?.participants.get(membership.participantId);
    if (!room || !participant) {
      this.socketMembership.delete(conn.id);
      this.sendError(conn, "ROOM_NOT_FOUND", "Room is no longer active.", requestId);
      return null;
    }
    return { room, participant };
  }

  private broadcast(room: RelayRoom, frame: ServerFrame): void {
    for (const p of room.participants.values()) {
      if (p.online && p.socketId) {
        this.connections.get(p.socketId)?.send(frame);
      }
    }
  }

  private broadcastExcept(room: RelayRoom, excludedSocketId: string, frame: ServerFrame): void {
    for (const p of room.participants.values()) {
      if (p.online && p.socketId && p.socketId !== excludedSocketId) {
        this.connections.get(p.socketId)?.send(frame);
      }
    }
  }

  private sendError(
    conn: ConnectionSink,
    code: RelayErrorCode,
    message: string,
    requestId?: string
  ): void {
    conn.send({ type: "error", requestId, code, message });
  }
}
