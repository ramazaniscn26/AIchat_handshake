import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import {
  DEFAULT_RELAY_URL,
  LIMITS,
  SAFE_INLINE_IMAGE_MIME_TYPES,
  decryptEnvelopePayload,
  deriveRoomKeys,
  encryptEnvelopePayload,
  formatLocalPromptEnvelope,
  formatRemotePromptEnvelope,
  formatRoomHistoryDelta,
  generateRoomCode,
  generateRoomPassword,
  generateSecretToken,
  normalizeHandle,
  normalizeStrictBase64,
  parseTargetHandle,
  sha256Hex,
  validateRelayUrl,
  type ArtifactPayload,
  type ClientFrame,
  type ContextDeltaEntry,
  type DecryptedArtifact,
  type DecryptedPayload,
  type EncryptedEnvelope,
  type EventType,
  type InputSource,
  type LocalMessageRecord,
  type ParticipantInfo,
  type PromptAttachmentSummary,
  type PromptPayload,
  type ReplyPayload,
  type Role,
  type SecurityMode,
  type SecuritySettings,
  type ServerFrame,
  type StatusKind,
  type StatusPayload
} from "@aichat-handshake/protocol";
import {
  clearRoomConversation,
  getLinkedConversationId,
  isDispatcherAvailable
} from "./dispatch-bridge.js";
import { StateStore } from "./state-store.js";

export interface ArtifactInput {
  name: string;
  mimeType: string;
  contentBase64: string;
}

export interface WaitReplyResult {
  status:
    | "replied"
    | "target_offline"
    | "target_disabled"
    | "declined"
    | "timeout"
    | "room_closed"
    | "kicked";
  reply?: LocalMessageRecord;
  artifacts?: DecryptedArtifact[];
  detail?: string;
}

export interface RoomSnapshot {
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
  sidecarDispatchAvailable: boolean;
  linkedConversationId: string | null;
  ownerKind: "attached_chat" | "sidecar" | null;
  ownerPanelId: string | null;
  ownerConversationId: string | null;
}

interface PendingRequest {
  resolve: (frame: ServerFrame) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface SessionInfo {
  relayUrl: string;
  roomCode: string;
  roomAuthHash: string;
  encKey: Buffer;
  participantToken: string;
  hostControlToken?: string;
  participantId: string;
  assignedHandle: string;
  displayName: string;
  role: Role;
  hostParticipantId: string;
  lastSeenMessageId?: string;
  lastSyncedMessageId?: string;
  lastSyncedTs?: number;
  selfSyncedMessageIds: string[];
  ownerKind?: "attached_chat" | "sidecar";
  ownerPanelId?: string;
  ownerConversationId?: string;
}

export interface RelayClientOptions {
  dataDir: string;
  clientType: string;
  defaultRelayUrl?: string;
  autoStartLocalRelay?: boolean;
}

function makeMessageId(prefix = "msg"): string {
  return `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

const TEXT_EXTENSIONS = new Set([
  ".txt", ".md", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".rs",
  ".go", ".java", ".c", ".cpp", ".h", ".hpp", ".cs", ".rb", ".php", ".sql",
  ".sh", ".zsh", ".bash", ".yml", ".yaml", ".toml", ".ini", ".csv", ".tsv",
  ".json", ".xml", ".html", ".css", ".scss", ".log"
]);

const TEXT_MIME_EXACT = new Set([
  "application/json",
  "application/xml",
  "application/javascript",
  "application/typescript",
  "application/x-yaml",
  "application/yaml",
  "application/toml",
  "application/sql",
  "application/x-sh",
  "image/svg+xml"
]);

function isLikelyTextAttachment(name: string, mimeType: string, raw: Buffer): boolean {
  const mime = mimeType.toLowerCase().split(";")[0].trim();
  const dot = name.lastIndexOf(".");
  const ext = dot >= 0 ? name.slice(dot).toLowerCase() : "";
  const matchesType = mime.startsWith("text/") || TEXT_MIME_EXACT.has(mime) || TEXT_EXTENSIONS.has(ext);
  if (!matchesType) return false;
  const checkLen = Math.min(raw.byteLength, 8192);
  for (let i = 0; i < checkLen; i++) {
    if (raw[i] === 0) return false;
  }
  return true;
}

export interface InlineImageBlock {
  type: "image";
  data: string;
  mimeType: string;
  name: string;
  artifactId: string;
}

export function defaultHandleForClient(clientType: string): string {
  const t = clientType.toLowerCase();
  if (t.includes("claude")) return "claude";
  if (t.includes("gemini")) return "gemini";
  if (t.includes("codex")) return "codex";
  if (t.includes("gpt") || t.includes("openai")) return "gpt";
  if (t.includes("deepseek")) return "deepseek";
  if (t.includes("cursor")) return "cursor";
  if (t.includes("windsurf")) return "windsurf";
  return "antigravity";
}

function withRoomQuery(validatedRelayUrl: string, roomCode: string): string {
  const url = new URL(validatedRelayUrl);
  url.searchParams.set("room", roomCode.toUpperCase());
  return url.toString();
}

/**
 * Persistent background WebSocket + E2EE client driving both MCP tools and
 * zero-token SEP-1865 app-only long-polling.
 */
export class RelayClient {
  readonly store: StateStore;
  readonly clientType: string;
  readonly defaultRelayUrl: string;
  private readonly autoStartLocalRelay: boolean;

  private ws: WebSocket | null = null;
  private session: SessionInfo | null = null;
  private participants: ParticipantInfo[] = [];
  private messages: LocalMessageRecord[] = [];
  private messageById = new Map<string, LocalMessageRecord>();
  private artifactById = new Map<string, DecryptedArtifact>();
  private replyByPromptId = new Map<string, LocalMessageRecord>();
  private pendingRequests = new Map<string, PendingRequest>();
  private eventCursor = 0;
  private eventLog: Array<{ cursor: number; kind: string; payload: unknown }> = [];
  private pollWaiters = new Set<() => void>();
  private replyWaiters = new Map<string, Set<(res: WaitReplyResult) => void>>();
  private claimedPromptIds = new Set<string>();
  private publishingPromptIds = new Set<string>();
  private panels = new Map<
    string,
    { mode: "attached_chat" | "sidecar"; lastSeen: number; inFlightPolls: number }
  >();

  private connected = false;
  private reconnecting = false;
  private manualClose = false;
  private lastError: string | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private restorePromise: Promise<boolean> | null = null;
  private reconnectAttempt = 0;
  private requestSeq = 1;

  constructor(options: RelayClientOptions) {
    this.store = new StateStore(options.dataDir, options.clientType);
    this.clientType = options.clientType;
    this.defaultRelayUrl =
      options.defaultRelayUrl ?? process.env.AICHAT_HANDSHAKE_RELAY_URL ?? DEFAULT_RELAY_URL;
    this.autoStartLocalRelay = options.autoStartLocalRelay ?? true;
  }

  getSnapshot(): RoomSnapshot {
    const host = this.participants.find((p) => p.id === this.session?.hostParticipantId);
    const pendingMap = this.store.getPendingPrompts().prompts;
    const linkedConversationId =
      this.clientType === "antigravity"
        ? getLinkedConversationId(this.store.dataDir, this.session?.roomCode ?? null)
        : null;
    const ownerKind = this.session?.ownerKind ?? (linkedConversationId ? "sidecar" : null);
    const ownerPanelId = this.session?.ownerPanelId ?? null;
    const ownerConversationId = this.session?.ownerConversationId ?? linkedConversationId ?? null;
    return {
      connected: this.connected,
      reconnecting: this.reconnecting,
      roomCode: this.session?.roomCode ?? null,
      relayUrl: this.session?.relayUrl ?? this.defaultRelayUrl,
      role: this.session?.role ?? null,
      participantId: this.session?.participantId ?? null,
      assignedHandle: this.session?.assignedHandle ?? null,
      hostParticipantId: this.session?.hostParticipantId ?? null,
      hostHandle: host?.handle ?? null,
      participants: this.participants.map((p) => ({ ...p })),
      messages: this.messages.map((m) => {
        const pendingStatus = pendingMap[m.messageId]?.status;
        const hasReply = this.replyByPromptId.has(m.messageId);
        const dispatched = Boolean(
          m.dispatched ||
            this.claimedPromptIds.has(m.messageId) ||
            pendingStatus === "dispatched" ||
            pendingStatus === "in_progress" ||
            pendingStatus === "completed" ||
            pendingStatus === "declined" ||
            pendingStatus === "disabled"
        );
        return {
          ...m,
          hasReply,
          dispatched,
          artifacts: m.artifacts.map((a) => ({ ...a }))
        };
      }),
      settings: this.store.getSettings(),
      pendingCount: this.store.countPendingPrompts(),
      cursor: this.eventCursor,
      lastError: this.lastError,
      sidecarDispatchAvailable:
        this.clientType === "antigravity" && isDispatcherAvailable(this.store.dataDir),
      linkedConversationId,
      ownerKind,
      ownerPanelId,
      ownerConversationId
    };
  }

  getMessageById(messageId: string): LocalMessageRecord | undefined {
    return this.messageById.get(messageId);
  }

  async createRoom(params: {
    password?: string;
    handle?: string;
    displayName?: string;
    relayUrl?: string;
    securityMode?: SecurityMode;
    ownerKind?: "attached_chat" | "sidecar";
    panelId?: string;
  }): Promise<{
    roomCode: string;
    password: string;
    passwordAutoGenerated: boolean;
    participantId: string;
    assignedHandle: string;
    role: "host";
    securityMode: SecurityMode;
    relayUrl: string;
  }> {
    const rawPassword = params.password?.trim() ?? "";
    const passwordAutoGenerated = rawPassword.length === 0;
    const effectivePassword = passwordAutoGenerated ? generateRoomPassword() : rawPassword;
    if (!passwordAutoGenerated && effectivePassword.length < LIMITS.minPasswordLength) {
      throw new Error(`Room password must be at least ${LIMITS.minPasswordLength} characters.`);
    }
    const relayUrl = validateRelayUrl(params.relayUrl || this.defaultRelayUrl);
    if (params.securityMode) {
      this.store.updateSettings({ securityMode: params.securityMode });
    }

    if (this.session?.roomCode) {
      clearRoomConversation(this.store.dataDir, this.session.roomCode);
    }
    await this.teardownSocket(true);
    this.resetTimeline();

    const roomCode = generateRoomCode();
    const keys = await deriveRoomKeys(effectivePassword, roomCode);
    const hostControlToken = generateSecretToken();
    const participantToken = generateSecretToken();
    const handle = normalizeHandle(
      params.handle || defaultHandleForClient(this.clientType)
    );
    const displayName = (params.displayName || handle).trim().slice(0, 64);

    this.manualClose = false;
    await this.ensureLocalRelayRunning(relayUrl);
    await this.openSocket(withRoomQuery(relayUrl, roomCode));

    const resp = await this.sendRequest({
      type: "create_room",
      roomCode,
      roomAuthHash: keys.roomAuthHash,
      hostControlTokenHash: sha256Hex(hostControlToken),
      participantTokenHash: sha256Hex(participantToken),
      handle,
      displayName,
      clientType: this.clientType
    });

    if (resp.type !== "room_created") {
      await this.teardownSocket(true);
      throw new Error(resp.type === "error" ? `${resp.code}: ${resp.message}` : "Failed to create room.");
    }

    this.session = {
      relayUrl,
      roomCode: resp.roomCode,
      roomAuthHash: keys.roomAuthHash,
      encKey: keys.encKey,
      participantToken,
      hostControlToken,
      participantId: resp.participantId,
      assignedHandle: resp.assignedHandle,
      displayName,
      role: "host",
      hostParticipantId: resp.participantId,
      selfSyncedMessageIds: [],
      ...(params.ownerKind === "sidecar"
        ? { ownerKind: "sidecar" as const }
        : params.ownerKind === "attached_chat" && params.panelId
          ? { ownerKind: "attached_chat" as const, ownerPanelId: params.panelId }
          : {})
    };
    this.participants = resp.participants;
    this.connected = true;
    this.reconnecting = false;
    this.lastError = null;
    this.reconnectAttempt = 0;
    if (params.ownerKind === "attached_chat" && params.panelId) {
      const existing = this.panels.get(params.panelId);
      this.panels.set(params.panelId, {
        mode: "attached_chat",
        lastSeen: Date.now(),
        inFlightPolls: existing?.inFlightPolls ?? 0
      });
    }
    this.persistSession();
    this.emitLocalEvent("room_state", { roomCode: resp.roomCode, role: "host" });

    return {
      roomCode: resp.roomCode,
      password: effectivePassword,
      passwordAutoGenerated,
      participantId: resp.participantId,
      assignedHandle: resp.assignedHandle,
      role: "host",
      securityMode: this.store.getSettings().securityMode,
      relayUrl
    };
  }

  async joinRoom(params: {
    roomCode: string;
    password: string;
    handle?: string;
    displayName?: string;
    relayUrl?: string;
    ownerKind?: "attached_chat" | "sidecar";
    panelId?: string;
  }): Promise<{
    roomCode: string;
    participantId: string;
    assignedHandle: string;
    role: Role;
    participants: ParticipantInfo[];
    hostHandle: string | null;
    relayUrl: string;
  }> {
    if (!params.roomCode || !params.password) {
      throw new Error("Both roomCode and password are required.");
    }
    const relayUrl = validateRelayUrl(params.relayUrl || this.defaultRelayUrl);

    if (this.session?.roomCode) {
      clearRoomConversation(this.store.dataDir, this.session.roomCode);
    }
    await this.teardownSocket(true);
    this.resetTimeline();

    const roomCode = params.roomCode.trim().toUpperCase();
    const keys = await deriveRoomKeys(params.password, roomCode);
    const participantToken = generateSecretToken();
    const handle = normalizeHandle(
      params.handle || defaultHandleForClient(this.clientType)
    );
    const displayName = (params.displayName || handle).trim().slice(0, 64);

    this.manualClose = false;
    await this.ensureLocalRelayRunning(relayUrl);
    await this.openSocket(withRoomQuery(relayUrl, roomCode));

    const resp = await this.sendRequest({
      type: "join_room",
      roomCode,
      roomAuthHash: keys.roomAuthHash,
      participantToken,
      handle,
      displayName,
      clientType: this.clientType
    });

    if (resp.type !== "room_joined") {
      await this.teardownSocket(true);
      throw new Error(resp.type === "error" ? `${resp.code}: ${resp.message}` : "Failed to join room.");
    }

    this.session = {
      relayUrl,
      roomCode: resp.roomCode,
      roomAuthHash: keys.roomAuthHash,
      encKey: keys.encKey,
      participantToken,
      participantId: resp.participantId,
      assignedHandle: resp.assignedHandle,
      displayName,
      role: resp.role,
      hostParticipantId: resp.hostParticipantId,
      selfSyncedMessageIds: [],
      ...(params.ownerKind === "sidecar"
        ? { ownerKind: "sidecar" as const }
        : params.ownerKind === "attached_chat" && params.panelId
          ? { ownerKind: "attached_chat" as const, ownerPanelId: params.panelId }
          : {})
    };
    this.participants = resp.participants;
    this.connected = true;
    this.reconnecting = false;
    this.lastError = null;
    this.reconnectAttempt = 0;

    for (const env of resp.history) {
      this.ingestEnvelope(env, true);
    }

    if (params.ownerKind === "attached_chat" && params.panelId) {
      const existing = this.panels.get(params.panelId);
      this.panels.set(params.panelId, {
        mode: "attached_chat",
        lastSeen: Date.now(),
        inFlightPolls: existing?.inFlightPolls ?? 0
      });
    }
    this.persistSession();
    this.emitLocalEvent("room_state", { roomCode: resp.roomCode, role: resp.role });
    const host = this.participants.find((p) => p.id === resp.hostParticipantId);
    return {
      roomCode: resp.roomCode,
      participantId: resp.participantId,
      assignedHandle: resp.assignedHandle,
      role: resp.role,
      participants: this.participants.map((p) => ({ ...p })),
      hostHandle: host?.handle ?? null,
      relayUrl
    };
  }

  async sendPrompt(params: {
    text: string;
    inputSource: InputSource;
    waitForReply?: boolean;
    timeoutSec?: number;
    attachments?: ArtifactInput[];
  }): Promise<{
    messageId: string;
    targetHandle: string;
    targetParticipantId: string;
    routedToSelf: boolean;
    targetOnline: boolean;
    replyStatus?: WaitReplyResult["status"];
    reply?: LocalMessageRecord;
    artifacts?: DecryptedArtifact[];
    attachmentCount?: number;
  }> {
    if (!this.session) {
      await this.ensureRestored();
    }
    const session = this.requireSession();
    const validated = this.validateArtifacts(params.attachments ?? []);
    const rawTrimmed = params.text.trim();
    if (!rawTrimmed && validated.length === 0) {
      throw new Error("Prompt text cannot be empty.");
    }
    const trimmed = rawTrimmed || "[Attachment]";

    const routing = parseTargetHandle(trimmed, this.participants, session.hostParticipantId);
    const routedToSelf = routing.targetParticipantId === session.participantId;
    const targetInfo = this.participants.find((p) => p.id === routing.targetParticipantId);
    const targetOnline = Boolean(targetInfo?.online);
    const messageId = makeMessageId("prm");

    if (!routedToSelf && !targetOnline) {
      // Record local fail-fast prompt status without queuing stale prompt on relay.
      const localRecord: LocalMessageRecord = {
        messageId,
        type: "prompt",
        senderId: session.participantId,
        senderHandle: session.assignedHandle,
        targetId: routing.targetParticipantId,
        targetHandle: routing.targetHandle,
        ts: Date.now(),
        origin: "local_self",
        inputSource: params.inputSource,
        text: trimmed,
        status: "target_offline",
        statusDetail: `@${routing.targetHandle} is currently offline.`,
        artifacts: []
      };
      this.pushMessage(localRecord);
      this.emitLocalEvent("message", localRecord);
      return {
        messageId,
        targetHandle: routing.targetHandle,
        targetParticipantId: routing.targetParticipantId,
        routedToSelf,
        targetOnline: false,
        replyStatus: "target_offline"
      };
    }

    const payload: PromptPayload = {
      kind: "prompt",
      text: trimmed,
      inputSource: params.inputSource,
      matchedMention: routing.matchedMention,
      ...(validated.length > 0 ? { expectedArtifacts: validated.length } : {})
    };
    const envelope = this.buildEncryptedEnvelope({
      messageId,
      type: "prompt",
      targetId: routing.targetParticipantId,
      targetHandle: routing.targetHandle,
      payload
    });

    // If native_chat routed to self, mark locally before ack so UI suppresses dispatch.
    const resp = await this.sendRequest({ type: "publish_event", envelope });
    if (resp.type === "error") {
      if (resp.code === "TARGET_OFFLINE") {
        return {
          messageId,
          targetHandle: routing.targetHandle,
          targetParticipantId: routing.targetParticipantId,
          routedToSelf,
          targetOnline: false,
          replyStatus: "target_offline"
        };
      }
      throw new Error(`${resp.code}: ${resp.message}`);
    }

    const localArtifacts: DecryptedArtifact[] = validated.map((art) => {
      const dec: DecryptedArtifact = {
        artifactId: art.artifactId,
        parentMessageId: messageId,
        promptMessageId: messageId,
        name: art.name,
        mimeType: art.mimeType,
        sizeBytes: art.sizeBytes,
        contentBase64: art.contentBase64,
        senderHandle: session.assignedHandle,
        ts: envelope.ts
      };
      this.artifactById.set(dec.artifactId, dec);
      return dec;
    });

    // Ensure local state exists immediately even before broadcast echo.
    const existingRecord = this.messageById.get(messageId);
    if (!existingRecord) {
      const localRecord: LocalMessageRecord = {
        seq: resp.type === "event_ack" ? resp.seq : undefined,
        messageId,
        type: "prompt",
        senderId: session.participantId,
        senderHandle: session.assignedHandle,
        targetId: routing.targetParticipantId,
        targetHandle: routing.targetHandle,
        ts: envelope.ts,
        origin: "local_self",
        inputSource: params.inputSource,
        text: trimmed,
        ...(validated.length > 0 ? { expectedArtifacts: validated.length } : {}),
        artifacts: localArtifacts
      };
      this.pushMessage(localRecord);
      this.emitLocalEvent("message", localRecord);
    } else {
      if (validated.length > 0) existingRecord.expectedArtifacts = validated.length;
      for (const dec of localArtifacts) {
        if (!existingRecord.artifacts.some((a) => a.artifactId === dec.artifactId)) {
          existingRecord.artifacts.push(dec);
        }
      }
    }

    // Transmit each prompt attachment as its own encrypted envelope (stays strictly under 2 MB WS limit).
    for (const art of validated) {
      const artPayload: ArtifactPayload = {
        kind: "artifact",
        artifactId: art.artifactId,
        parentMessageId: messageId,
        promptMessageId: messageId,
        name: art.name,
        mimeType: art.mimeType,
        sizeBytes: art.sizeBytes,
        contentBase64: art.contentBase64,
        index: art.index,
        total: art.total
      };
      const artEnv = this.buildEncryptedEnvelope({
        messageId: art.artifactId,
        type: "artifact",
        targetId: routing.targetParticipantId,
        targetHandle: routing.targetHandle,
        parentMessageId: messageId,
        payload: artPayload
      });
      const artAck = await this.sendRequest({ type: "publish_event", envelope: artEnv });
      if (artAck.type === "error") {
        throw new Error(`${artAck.code}: ${artAck.message}`);
      }
    }

    if (params.waitForReply && !routedToSelf) {
      const waited = await this.waitForReply(messageId, params.timeoutSec ?? 120);
      return {
        messageId,
        targetHandle: routing.targetHandle,
        targetParticipantId: routing.targetParticipantId,
        routedToSelf,
        targetOnline: true,
        replyStatus: waited.status,
        reply: waited.reply,
        artifacts: waited.artifacts,
        ...(validated.length > 0 ? { attachmentCount: validated.length } : {})
      };
    }

    return {
      messageId,
      targetHandle: routing.targetHandle,
      targetParticipantId: routing.targetParticipantId,
      routedToSelf,
      targetOnline: true,
      ...(validated.length > 0 ? { attachmentCount: validated.length } : {})
    };
  }

  private validateArtifacts(artifacts: ArtifactInput[]) {
    if (artifacts.length > LIMITS.maxArtifactsPerReply) {
      throw new Error(`Too many artifacts (max ${LIMITS.maxArtifactsPerReply} per reply).`);
    }

    let totalBytes = 0;
    return artifacts.map((art, index) => {
      const raw = Buffer.from(art.contentBase64, "base64");
      if (raw.byteLength > LIMITS.maxArtifactBytes) {
        throw new Error(
          `Artifact "${art.name}" exceeds ${LIMITS.maxArtifactBytes} byte limit (${raw.byteLength} bytes).`
        );
      }
      totalBytes += raw.byteLength;
      if (totalBytes > LIMITS.maxReplyArtifactsBytes) {
        throw new Error(
          `Combined artifacts exceed ${LIMITS.maxReplyArtifactsBytes} byte limit per reply.`
        );
      }
      return {
        artifactId: makeMessageId("art"),
        name: art.name.trim().slice(0, 128) || `artifact-${index + 1}.txt`,
        mimeType: art.mimeType.trim().slice(0, 128) || "text/plain",
        sizeBytes: raw.byteLength,
        contentBase64: art.contentBase64,
        index,
        total: artifacts.length
      };
    });
  }

  async publishReply(params: {
    promptMessageId: string;
    text: string;
    artifacts?: ArtifactInput[];
  }): Promise<{
    messageId: string;
    deliveredAt: number;
    artifactCount: number;
    duplicateSkipped?: boolean;
  }> {
    if (!this.session) {
      await this.ensureRestored();
    }
    const session = this.requireSession();
    const validated = this.validateArtifacts(params.artifacts ?? []);

    const existingReply = this.replyByPromptId.get(params.promptMessageId);
    if (existingReply) {
      return {
        messageId: existingReply.messageId,
        deliveredAt: existingReply.ts,
        artifactCount: existingReply.artifacts.length,
        duplicateSkipped: true
      };
    }
    if (this.publishingPromptIds.has(params.promptMessageId)) {
      return {
        messageId: params.promptMessageId,
        deliveredAt: Date.now(),
        artifactCount: 0,
        duplicateSkipped: true
      };
    }

    this.publishingPromptIds.add(params.promptMessageId);
    try {
      const promptRecord = this.messageById.get(params.promptMessageId);
      const targetId = promptRecord?.senderId ?? session.hostParticipantId;
      const targetHandle = promptRecord?.senderHandle ?? session.assignedHandle;
      const replyMessageId = makeMessageId("rpl");
      const ts = Date.now();

      const replyPayload: ReplyPayload = {
        kind: "reply",
        promptMessageId: params.promptMessageId,
        text: params.text,
        expectedArtifacts: validated.length
      };
      const replyEnv = this.buildEncryptedEnvelope({
        messageId: replyMessageId,
        type: "reply",
        targetId,
        targetHandle,
        parentMessageId: params.promptMessageId,
        ts,
        payload: replyPayload
      });
      const ack = await this.sendRequest({ type: "publish_event", envelope: replyEnv });
      if (ack.type === "error") {
        throw new Error(`${ack.code}: ${ack.message}`);
      }

      if (!this.messageById.has(replyMessageId)) {
        const localReply: LocalMessageRecord = {
          seq: ack.type === "event_ack" ? ack.seq : undefined,
          messageId: replyMessageId,
          type: "reply",
          senderId: session.participantId,
          senderHandle: session.assignedHandle,
          targetId,
          targetHandle,
          parentMessageId: params.promptMessageId,
          promptMessageId: params.promptMessageId,
          ts,
          origin: "local_self",
          text: params.text,
          expectedArtifacts: validated.length,
          artifacts: []
        };
        this.pushMessage(localReply);
        if (!this.replyByPromptId.has(params.promptMessageId)) {
          this.replyByPromptId.set(params.promptMessageId, localReply);
        }
        this.emitLocalEvent("message", localReply);
      }
      this.commitSyncCheckpoint(replyMessageId, { isOwnReply: true });

      // Transmit each artifact as its own encrypted envelope (stays strictly under 2 MB WS limit).
      for (const art of validated) {
        const artPayload: ArtifactPayload = {
          kind: "artifact",
          artifactId: art.artifactId,
          parentMessageId: replyMessageId,
          promptMessageId: params.promptMessageId,
          name: art.name,
          mimeType: art.mimeType,
          sizeBytes: art.sizeBytes,
          contentBase64: art.contentBase64,
          index: art.index,
          total: art.total
        };
        const artEnv = this.buildEncryptedEnvelope({
          messageId: art.artifactId,
          type: "artifact",
          targetId,
          targetHandle,
          parentMessageId: replyMessageId,
          payload: artPayload
        });
        const artAck = await this.sendRequest({ type: "publish_event", envelope: artEnv });
        if (artAck.type === "error") {
          throw new Error(`${artAck.code}: ${artAck.message}`);
        }
      }

      this.store.setPendingPromptStatus(params.promptMessageId, "completed");
      return { messageId: replyMessageId, deliveredAt: ts, artifactCount: validated.length };
    } finally {
      this.publishingPromptIds.delete(params.promptMessageId);
    }
  }

  async publishStatus(params: {
    promptMessageId: string;
    status: StatusKind;
    detail?: string;
  }): Promise<void> {
    const session = this.requireSession();
    const promptRecord = this.messageById.get(params.promptMessageId);
    const targetId = promptRecord?.senderId ?? session.hostParticipantId;
    const targetHandle = promptRecord?.senderHandle ?? session.assignedHandle;
    const statusId = makeMessageId("sts");
    const payload: StatusPayload = {
      kind: "status",
      promptMessageId: params.promptMessageId,
      status: params.status,
      ...(params.detail ? { detail: params.detail } : {})
    };
    const env = this.buildEncryptedEnvelope({
      messageId: statusId,
      type: "status",
      targetId,
      targetHandle,
      parentMessageId: params.promptMessageId,
      payload
    });
    const resp = await this.sendRequest({ type: "publish_event", envelope: env });
    if (resp.type === "error") {
      throw new Error(`${resp.code}: ${resp.message}`);
    }
  }

  async declinePrompt(messageId: string, reason = "Declined by recipient."): Promise<void> {
    const msg = this.messageById.get(messageId);
    if (msg) {
      msg.declined = true;
      msg.status = "declined";
      msg.statusDetail = reason;
    }
    this.store.setPendingPromptStatus(messageId, "declined");
    await this.publishStatus({ promptMessageId: messageId, status: "declined", detail: reason });
    this.emitLocalEvent("prompt_updated", { messageId, status: "declined" });
  }

  private isPanelLive(panelId: string): boolean {
    const info = this.panels.get(panelId);
    if (!info) return false;
    return info.inFlightPolls > 0 || Date.now() - info.lastSeen < 4000;
  }

  notePollStart(panelId?: string): void {
    if (!panelId) return;
    const info = this.panels.get(panelId);
    if (info) {
      info.inFlightPolls++;
      info.lastSeen = Date.now();
    }
  }

  notePollEnd(panelId?: string): void {
    if (!panelId) return;
    const info = this.panels.get(panelId);
    if (info) {
      info.inFlightPolls = Math.max(0, info.inFlightPolls - 1);
      info.lastSeen = Date.now();
    }
  }

  registerPanel(params: {
    panelId: string;
    mode: "attached_chat" | "sidecar";
    forceBind?: boolean;
  }): {
    ownerKind: "attached_chat" | "sidecar" | null;
    ownerPanelId: string | null;
    ownerConversationId: string | null;
    isOwner: boolean;
  } {
    const existing = this.panels.get(params.panelId);
    this.panels.set(params.panelId, {
      mode: params.mode,
      lastSeen: Date.now(),
      inFlightPolls: existing?.inFlightPolls ?? 0
    });

    if (!this.session) {
      return {
        ownerKind: null,
        ownerPanelId: null,
        ownerConversationId: null,
        isOwner: false
      };
    }

    const linkedConv =
      this.clientType === "antigravity"
        ? getLinkedConversationId(this.store.dataDir, this.session.roomCode)
        : null;

    if (params.forceBind && params.mode === "attached_chat") {
      if (this.session.roomCode && this.clientType === "antigravity") {
        clearRoomConversation(this.store.dataDir, this.session.roomCode);
      }
      this.session.ownerKind = "attached_chat";
      this.session.ownerPanelId = params.panelId;
      delete this.session.ownerConversationId;
      this.persistSession();
    } else if (!this.session.ownerKind) {
      if (linkedConv) {
        this.session.ownerKind = "sidecar";
        this.session.ownerConversationId = linkedConv;
        delete this.session.ownerPanelId;
        this.persistSession();
      } else if (params.mode === "attached_chat") {
        this.session.ownerKind = "attached_chat";
        this.session.ownerPanelId = params.panelId;
        delete this.session.ownerConversationId;
        this.persistSession();
      }
    } else if (
      this.session.ownerKind === "attached_chat" &&
      params.mode === "attached_chat" &&
      this.session.ownerPanelId !== params.panelId &&
      (!this.session.ownerPanelId || !this.isPanelLive(this.session.ownerPanelId))
    ) {
      this.session.ownerPanelId = params.panelId;
      this.persistSession();
    }

    const ownerKind = this.session.ownerKind ?? null;
    const ownerPanelId = this.session.ownerPanelId ?? null;
    const ownerConversationId = this.session.ownerConversationId ?? null;
    const isOwner =
      ownerKind === "sidecar"
        ? this.clientType === "antigravity" && isDispatcherAvailable(this.store.dataDir)
        : ownerKind === "attached_chat"
          ? ownerPanelId === params.panelId
          : false;

    return { ownerKind, ownerPanelId, ownerConversationId, isOwner };
  }

  canCreateSidecarConversation(): boolean {
    if (this.session?.ownerKind === "sidecar") {
      return true;
    }
    if (
      this.session?.ownerKind === "attached_chat" &&
      this.session.ownerPanelId &&
      this.isPanelLive(this.session.ownerPanelId)
    ) {
      return false;
    }
    if (!this.session?.ownerKind) {
      for (const [panelId, info] of this.panels.entries()) {
        if (info.mode === "attached_chat" && this.isPanelLive(panelId)) {
          return false;
        }
      }
    }
    return true;
  }

  bindSidecarOwner(conversationId: string): { bound: boolean; reason?: string } {
    if (!this.session) {
      return { bound: false, reason: "no_room" };
    }
    if (!this.canCreateSidecarConversation()) {
      return { bound: false, reason: "owned_by_chat" };
    }
    this.session.ownerKind = "sidecar";
    this.session.ownerConversationId = conversationId;
    delete this.session.ownerPanelId;
    this.persistSession();
    return { bound: true };
  }

  claimPromptDispatch(
    messageId: string,
    panelId?: string
  ): { claimed: boolean; reason?: string } {
    const session = this.session;
    if (!session) {
      return { claimed: false, reason: "no_room" };
    }
    const msg = this.messageById.get(messageId);
    if (!msg || msg.type !== "prompt" || msg.targetId !== session.participantId) {
      return { claimed: false, reason: "not_targeting_self" };
    }
    if (this.replyByPromptId.has(messageId)) {
      return { claimed: false, reason: "already_replied" };
    }
    if (this.claimedPromptIds.has(messageId)) {
      return { claimed: false, reason: "already_claimed" };
    }
    const pending = this.store.getPendingPrompt(messageId);
    if (
      pending &&
      (pending.status === "dispatched" ||
        pending.status === "in_progress" ||
        pending.status === "completed" ||
        pending.status === "declined" ||
        pending.status === "disabled")
    ) {
      return { claimed: false, reason: "already_dispatched" };
    }
    if (
      panelId &&
      session.ownerKind === "attached_chat" &&
      session.ownerPanelId &&
      session.ownerPanelId !== panelId &&
      this.isPanelLive(session.ownerPanelId)
    ) {
      return { claimed: false, reason: "not_room_owner" };
    }

    this.claimedPromptIds.add(messageId);
    msg.dispatched = true;
    this.store.setPendingPromptStatus(messageId, "dispatched");
    this.emitLocalEvent("prompt_updated", { messageId, dispatched: true });
    return { claimed: true };
  }

  releasePromptDispatchClaim(messageId: string): void {
    this.claimedPromptIds.delete(messageId);
    if (this.replyByPromptId.has(messageId)) return;
    const msg = this.messageById.get(messageId);
    if (msg) {
      msg.dispatched = false;
    }
    const pending = this.store.getPendingPrompt(messageId);
    if (pending && pending.status === "dispatched") {
      this.store.setPendingPromptStatus(messageId, "pending");
    }
    this.emitLocalEvent("prompt_updated", { messageId, dispatched: false });
  }

  markPromptDispatched(messageId: string): void {
    this.claimPromptDispatch(messageId);
  }

  getContextDelta(opts?: {
    upToMessageId?: string;
    excludeMessageId?: string;
    maxMessages?: number;
  }): {
    entries: ContextDeltaEntry[];
    omittedCount: number;
    checkpointMessageId: string | null;
  } {
    const session = this.session;
    if (!session) {
      return { entries: [], omittedCount: 0, checkpointMessageId: null };
    }

    const endIdx = opts?.upToMessageId
      ? this.messages.findIndex((m) => m.messageId === opts.upToMessageId)
      : this.messages.length;
    const boundedEnd = endIdx >= 0 ? endIdx : this.messages.length;

    let startIdx = 0;
    if (session.lastSyncedMessageId) {
      const lastIdx = this.messages.findIndex(
        (m) => m.messageId === session.lastSyncedMessageId
      );
      if (lastIdx >= 0) {
        startIdx = lastIdx + 1;
      } else if (typeof session.lastSyncedTs === "number") {
        const afterTs = this.messages.findIndex((m) => m.ts > session.lastSyncedTs!);
        startIdx = afterTs >= 0 ? afterTs : this.messages.length;
      }
    } else if (typeof session.lastSyncedTs === "number") {
      const afterTs = this.messages.findIndex((m) => m.ts > session.lastSyncedTs!);
      startIdx = afterTs >= 0 ? afterTs : this.messages.length;
    }

    const selfSet = new Set(session.selfSyncedMessageIds);
    const slice = this.messages.slice(startIdx, Math.max(startIdx, boundedEnd));
    const filtered = slice.filter(
      (m) =>
        (m.type === "prompt" || m.type === "reply") &&
        Boolean(m.text?.trim()) &&
        m.messageId !== opts?.excludeMessageId &&
        !selfSet.has(m.messageId)
    );

    const maxMessages = opts?.maxMessages ?? 30;
    const omittedCount = Math.max(0, filtered.length - maxMessages);
    const recent = omittedCount > 0 ? filtered.slice(filtered.length - maxMessages) : filtered;
    const entries: ContextDeltaEntry[] = recent.map((m) => ({
      messageId: m.messageId,
      type: m.type as "prompt" | "reply",
      senderHandle: m.senderHandle,
      targetHandle: m.targetHandle,
      text: m.text ?? "",
      ts: m.ts,
      ...(m.artifacts.length > 0
        ? { artifactNames: m.artifacts.map((a) => `${a.name} (artifactId=${a.artifactId})`) }
        : {})
    }));

    const checkpointMessageId =
      opts?.upToMessageId ??
      (filtered.length > 0 ? filtered[filtered.length - 1].messageId : null);

    return { entries, omittedCount, checkpointMessageId };
  }

  commitSyncCheckpoint(messageId: string, opts?: { isOwnReply?: boolean }): void {
    const session = this.session;
    if (!session || !messageId) return;

    if (opts?.isOwnReply) {
      if (!session.selfSyncedMessageIds.includes(messageId)) {
        session.selfSyncedMessageIds.push(messageId);
        if (session.selfSyncedMessageIds.length > 50) {
          session.selfSyncedMessageIds.splice(0, session.selfSyncedMessageIds.length - 50);
        }
      }
    }

    const targetIdx = this.messages.findIndex((m) => m.messageId === messageId);
    const currentIdx = session.lastSyncedMessageId
      ? this.messages.findIndex((m) => m.messageId === session.lastSyncedMessageId)
      : -1;

    if (opts?.isOwnReply) {
      if (targetIdx > currentIdx) {
        const selfSet = new Set(session.selfSyncedMessageIds);
        let hasUnsyncedBetween = false;
        for (let i = currentIdx + 1; i < targetIdx; i++) {
          const mid = this.messages[i];
          if (
            (mid.type === "prompt" || mid.type === "reply") &&
            Boolean(mid.text?.trim()) &&
            !selfSet.has(mid.messageId)
          ) {
            hasUnsyncedBetween = true;
            break;
          }
        }
        if (!hasUnsyncedBetween) {
          session.lastSyncedMessageId = messageId;
          session.lastSyncedTs = this.messages[targetIdx].ts;
        }
      }
    } else if (targetIdx > currentIdx || currentIdx === -1) {
      const targetTs = targetIdx >= 0 ? this.messages[targetIdx].ts : Date.now();
      const shouldAdvance =
        targetIdx > currentIdx ||
        !session.lastSyncedMessageId ||
        targetTs >= (session.lastSyncedTs ?? 0);
      if (shouldAdvance) {
        session.lastSyncedMessageId = messageId;
        session.lastSyncedTs = targetTs;
      }
    }

    this.persistSession();
  }

  getAttachment(artifactId: string): {
    artifact: DecryptedArtifact;
    isImage: boolean;
    isText: boolean;
    decodedText?: string;
  } {
    const artifact = this.artifactById.get(artifactId);
    if (!artifact) {
      throw new Error(`Attachment "${artifactId}" was not found.`);
    }
    const raw = Buffer.from(artifact.contentBase64, "base64");
    const mime = artifact.mimeType.toLowerCase().split(";")[0].trim();
    const isImage = SAFE_INLINE_IMAGE_MIME_TYPES.has(mime);
    const isText = !isImage && isLikelyTextAttachment(artifact.name, artifact.mimeType, raw);
    const decodedText = isText ? raw.toString("utf8").slice(0, 100_000) : undefined;
    return {
      artifact,
      isImage,
      isText,
      ...(decodedText !== undefined ? { decodedText } : {})
    };
  }

  private summarizePromptAttachments(artifacts: DecryptedArtifact[]): {
    attachments: PromptAttachmentSummary[];
    imageBlocks: InlineImageBlock[];
  } {
    const attachments: PromptAttachmentSummary[] = [];
    const imageBlocks: InlineImageBlock[] = [];
    for (const art of artifacts) {
      const raw = Buffer.from(art.contentBase64, "base64");
      const mime = art.mimeType.toLowerCase().split(";")[0].trim();
      const isImage = SAFE_INLINE_IMAGE_MIME_TYPES.has(mime);
      if (isImage) {
        attachments.push({
          artifactId: art.artifactId,
          name: art.name,
          mimeType: art.mimeType,
          sizeBytes: art.sizeBytes,
          isImage: true
        });
        imageBlocks.push({
          type: "image",
          data: art.contentBase64,
          mimeType: mime,
          name: art.name,
          artifactId: art.artifactId
        });
      } else if (isLikelyTextAttachment(art.name, art.mimeType, raw)) {
        attachments.push({
          artifactId: art.artifactId,
          name: art.name,
          mimeType: art.mimeType,
          sizeBytes: art.sizeBytes,
          inlineText: raw.toString("utf8").slice(0, 32_000)
        });
      } else {
        attachments.push({
          artifactId: art.artifactId,
          name: art.name,
          mimeType: art.mimeType,
          sizeBytes: art.sizeBytes
        });
      }
    }
    return { attachments, imageBlocks };
  }

  buildDispatchEnvelope(params: {
    messageId: string;
    isRemote: boolean;
    inlineImagesSupported?: boolean;
  }): {
    envelopeText: string;
    deltaCount: number;
    checkpointMessageId: string;
    imageBlocks: InlineImageBlock[];
  } {
    const session = this.requireSession();
    const msg = this.getMessageById(params.messageId);
    if (!msg || msg.type !== "prompt" || msg.targetId !== session.participantId) {
      throw new Error(`Prompt "${params.messageId}" is not targeting this participant.`);
    }
    const expectedOrigin = params.isRemote ? "remote" : "local_self";
    if (msg.origin !== expectedOrigin) {
      throw new Error(`Prompt origin mismatch for "${params.messageId}".`);
    }
    const delta = this.getContextDelta({
      upToMessageId: msg.messageId,
      excludeMessageId: msg.messageId
    });
    const { attachments, imageBlocks } = this.summarizePromptAttachments(msg.artifacts);
    const envelopeText = params.isRemote
      ? formatRemotePromptEnvelope({
          messageId: msg.messageId,
          senderHandle: msg.senderHandle,
          text: msg.text ?? "",
          historyDelta: delta.entries,
          omittedCount: delta.omittedCount,
          attachments,
          imagesIncludedInline: Boolean(params.inlineImagesSupported)
        })
      : formatLocalPromptEnvelope({
          messageId: msg.messageId,
          text: msg.text ?? "",
          historyDelta: delta.entries,
          omittedCount: delta.omittedCount,
          attachments,
          imagesIncludedInline: Boolean(params.inlineImagesSupported)
        });
    return {
      envelopeText,
      deltaCount: delta.entries.length,
      checkpointMessageId: msg.messageId,
      imageBlocks
    };
  }

  beginRemoteTurn(messageId: string): {
    armed: true;
    securityMode: SecurityMode;
    senderHandle: string;
    promptText: string;
    historyDeltaText: string;
    attachments: PromptAttachmentSummary[];
    imageBlocks: InlineImageBlock[];
  } {
    const pending = this.store.getPendingPrompt(messageId);
    const msg = this.messageById.get(messageId);
    const senderHandle = pending?.senderHandle ?? msg?.senderHandle ?? "remote";
    const promptText = pending?.promptText ?? msg?.text ?? "";
    if (!promptText) {
      throw new Error(`No remote prompt found for messageId "${messageId}".`);
    }
    const delta = this.getContextDelta({
      upToMessageId: messageId,
      excludeMessageId: messageId
    });
    const historyDeltaText = formatRoomHistoryDelta(delta.entries, delta.omittedCount);
    const { attachments, imageBlocks } = this.summarizePromptAttachments(msg?.artifacts ?? []);
    this.commitSyncCheckpoint(messageId);
    this.store.setPendingPromptStatus(messageId, "in_progress");
    if (this.session && this.connected) {
      void this.publishStatus({ promptMessageId: messageId, status: "executing" }).catch(() => {});
    }
    return {
      armed: true,
      securityMode: this.store.getSettings().securityMode,
      senderHandle,
      promptText,
      historyDeltaText,
      attachments,
      imageBlocks
    };
  }

  waitForReply(promptMessageId: string, timeoutSec = 120): Promise<WaitReplyResult> {
    const existingReply = this.replyByPromptId.get(promptMessageId);
    if (existingReply) {
      const expected = existingReply.expectedArtifacts ?? 0;
      if (existingReply.artifacts.length >= expected) {
        return Promise.resolve({
          status: "replied",
          reply: existingReply,
          artifacts: existingReply.artifacts
        });
      }
    }

    const existingPrompt = this.messageById.get(promptMessageId);
    if (
      existingPrompt?.status === "declined" ||
      existingPrompt?.status === "target_disabled" ||
      existingPrompt?.status === "target_offline"
    ) {
      return Promise.resolve({
        status: existingPrompt.status,
        detail: existingPrompt.statusDetail
      });
    }

    return new Promise<WaitReplyResult>((resolve) => {
      let settled = false;
      const finish = (res: WaitReplyResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const set = this.replyWaiters.get(promptMessageId);
        if (set) {
          set.delete(finish);
          if (set.size === 0) this.replyWaiters.delete(promptMessageId);
        }
        resolve(res);
      };

      const timer = setTimeout(() => {
        const partial = this.replyByPromptId.get(promptMessageId);
        if (partial) {
          finish({ status: "replied", reply: partial, artifacts: partial.artifacts });
        } else {
          finish({ status: "timeout" });
        }
      }, Math.max(100, timeoutSec * 1000));

      let set = this.replyWaiters.get(promptMessageId);
      if (!set) {
        set = new Set();
        this.replyWaiters.set(promptMessageId, set);
      }
      set.add(finish);
    });
  }

  async kickGuest(participantId: string): Promise<{ kicked: true }> {
    const session = this.requireSession();
    if (session.role !== "host" || !session.hostControlToken) {
      throw new Error("Only the room host can kick guests.");
    }
    this.sendRaw({
      type: "kick_guest",
      participantId,
      hostControlToken: session.hostControlToken
    });
    return { kicked: true };
  }

  exportArtifact(artifactId: string): { name: string; mimeType: string; contentBase64: string } {
    const art = this.artifactById.get(artifactId);
    if (!art) {
      throw new Error(`Artifact "${artifactId}" was not found.`);
    }
    return {
      name: art.name,
      mimeType: art.mimeType,
      contentBase64: art.contentBase64
    };
  }

  async leaveRoom(closeRoom = false): Promise<{ left: true; closed: boolean }> {
    const session = this.session;
    if (!session) {
      return { left: true, closed: false };
    }
    const willClose = closeRoom || session.role === "host";
    try {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        if (willClose && session.role === "host" && session.hostControlToken) {
          this.sendRaw({
            type: "close_room",
            hostControlToken: session.hostControlToken
          });
        } else {
          this.sendRaw({ type: "leave_room" });
        }
      }
    } catch {
      // ignore send errors during teardown
    }

    this.resolveAllReplyWaiters({ status: "room_closed" });
    await this.teardownSocket(true);
    clearRoomConversation(this.store.dataDir, session.roomCode);
    this.store.clearSession();
    this.session = null;
    this.participants = [];
    this.claimedPromptIds.clear();
    this.publishingPromptIds.clear();
    this.store.clearRoomState();
    this.emitLocalEvent("room_closed", { closed: willClose });
    return { left: true, closed: willClose };
  }

  async pollEvents(
    cursor: number,
    timeoutMs = LIMITS.pollTimeoutMaxMs
  ): Promise<{
    cursor: number;
    events: Array<{ cursor: number; kind: string; payload: unknown }>;
    participants: ParticipantInfo[];
    connected: boolean;
    reconnecting: boolean;
    settings: SecuritySettings;
    roomCode: string | null;
    role: Role | null;
    assignedHandle: string | null;
  }> {
    const collect = () => this.eventLog.filter((e) => e.cursor > cursor);
    let events = collect();
    if (events.length === 0 && timeoutMs > 0) {
      const bounded = Math.min(Math.max(50, timeoutMs), LIMITS.pollTimeoutMaxMs);
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          this.pollWaiters.delete(done);
          resolve();
        };
        const timer = setTimeout(done, bounded);
        this.pollWaiters.add(done);
      });
      events = collect();
    }

    return {
      cursor: this.eventCursor,
      events,
      participants: this.participants.map((p) => ({ ...p })),
      connected: this.connected,
      reconnecting: this.reconnecting,
      settings: this.store.getSettings(),
      roomCode: this.session?.roomCode ?? null,
      role: this.session?.role ?? null,
      assignedHandle: this.session?.assignedHandle ?? null
    };
  }

  async ensureRestored(): Promise<boolean> {
    if (this.session && this.connected) return true;
    if (this.restorePromise) return this.restorePromise;
    this.restorePromise = this.restorePersistedSessionInternal().finally(() => {
      this.restorePromise = null;
    });
    return this.restorePromise;
  }

  private persistSession(): void {
    if (!this.session) return;
    this.store.saveSession({
      relayUrl: this.session.relayUrl,
      roomCode: this.session.roomCode,
      roomAuthHash: this.session.roomAuthHash,
      encKeyB64: this.session.encKey.toString("base64"),
      participantToken: this.session.participantToken,
      ...(this.session.hostControlToken
        ? { hostControlToken: this.session.hostControlToken }
        : {}),
      participantId: this.session.participantId,
      assignedHandle: this.session.assignedHandle,
      displayName: this.session.displayName,
      role: this.session.role,
      hostParticipantId: this.session.hostParticipantId,
      savedAt: Date.now(),
      ...(this.session.lastSyncedMessageId
        ? { lastSyncedMessageId: this.session.lastSyncedMessageId }
        : {}),
      ...(typeof this.session.lastSyncedTs === "number"
        ? { lastSyncedTs: this.session.lastSyncedTs }
        : {}),
      selfSyncedMessageIds: this.session.selfSyncedMessageIds.slice(-50),
      ...(this.session.ownerKind ? { ownerKind: this.session.ownerKind } : {}),
      ...(this.session.ownerPanelId ? { ownerPanelId: this.session.ownerPanelId } : {}),
      ...(this.session.ownerConversationId
        ? { ownerConversationId: this.session.ownerConversationId }
        : {})
    });
  }

  private async restorePersistedSessionInternal(): Promise<boolean> {
    const saved = this.store.loadSession();
    if (!saved) return false;
    let relayUrl: string;
    let encKey: Buffer;
    try {
      relayUrl = validateRelayUrl(saved.relayUrl);
      encKey = Buffer.from(saved.encKeyB64, "base64");
      if (encKey.length !== 32) {
        this.store.clearSession();
        return false;
      }
    } catch {
      this.store.clearSession();
      return false;
    }

    try {
      await this.teardownSocket(true);
      this.manualClose = false;
      await this.ensureLocalRelayRunning(relayUrl);
      await this.openSocket(withRoomQuery(relayUrl, saved.roomCode));
      const resp = await this.sendRequest({
        type: "join_room",
        roomCode: saved.roomCode,
        roomAuthHash: saved.roomAuthHash,
        participantToken: saved.participantToken,
        ...(saved.hostControlToken ? { hostControlToken: saved.hostControlToken } : {}),
        handle: saved.assignedHandle,
        displayName: saved.displayName,
        clientType: this.clientType
      });
      if (resp.type !== "room_joined") {
        await this.teardownSocket(true);
        if (
          resp.type === "error" &&
          (resp.code === "ROOM_NOT_FOUND" ||
            resp.code === "BANNED" ||
            resp.code === "INVALID_AUTH" ||
            resp.code === "UNAUTHORIZED")
        ) {
          this.store.clearSession();
        }
        return false;
      }

      this.session = {
        relayUrl,
        roomCode: resp.roomCode,
        roomAuthHash: saved.roomAuthHash,
        encKey,
        participantToken: saved.participantToken,
        ...(saved.hostControlToken ? { hostControlToken: saved.hostControlToken } : {}),
        participantId: resp.participantId,
        assignedHandle: resp.assignedHandle,
        displayName: saved.displayName,
        role: resp.role,
        hostParticipantId: resp.hostParticipantId,
        ...(saved.lastSyncedMessageId ? { lastSyncedMessageId: saved.lastSyncedMessageId } : {}),
        ...(typeof saved.lastSyncedTs === "number" ? { lastSyncedTs: saved.lastSyncedTs } : {}),
        selfSyncedMessageIds: saved.selfSyncedMessageIds ? [...saved.selfSyncedMessageIds] : [],
        ...(saved.ownerKind ? { ownerKind: saved.ownerKind } : {}),
        ...(saved.ownerPanelId ? { ownerPanelId: saved.ownerPanelId } : {}),
        ...(saved.ownerConversationId ? { ownerConversationId: saved.ownerConversationId } : {})
      };
      this.participants = resp.participants;
      this.connected = true;
      this.reconnecting = false;
      this.lastError = null;
      this.reconnectAttempt = 0;
      for (const env of resp.history) {
        this.ingestEnvelope(env, true);
      }
      this.persistSession();
      this.emitLocalEvent("room_state", { roomCode: resp.roomCode, role: resp.role, restored: true });
      return true;
    } catch {
      await this.teardownSocket(true);
      return false;
    }
  }

  async dispose(): Promise<void> {
    this.resolveAllReplyWaiters({ status: "room_closed" });
    for (const done of Array.from(this.pollWaiters)) {
      done();
    }
    await this.teardownSocket(true);
    this.session = null;
  }

  private requireSession(): SessionInfo {
    if (!this.session) {
      throw new Error("Not currently connected to a room. Create or join a room first.");
    }
    return this.session;
  }

  private resetTimeline(): void {
    this.messages = [];
    this.messageById.clear();
    this.artifactById.clear();
    this.replyByPromptId.clear();
    this.participants = [];
    this.eventLog = [];
    this.claimedPromptIds.clear();
    this.publishingPromptIds.clear();
  }

  private resolveLocalRelayEntry(): string | null {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [
      process.env.AICHAT_HANDSHAKE_RELAY_ENTRY,
      path.join(here, "relay-server.mjs"),
      path.resolve(here, "../../relay/dist/node-server.js"),
      path.resolve(here, "../../../packages/relay/dist/node-server.js")
    ];
    for (const candidate of candidates) {
      if (candidate && fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  private async ensureLocalRelayRunning(relayUrl: string): Promise<void> {
    if (!this.autoStartLocalRelay) return;
    let parsed: URL;
    try {
      parsed = new URL(relayUrl);
    } catch {
      return;
    }
    const host = parsed.hostname.toLowerCase();
    const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "[::1]";
    if (parsed.protocol !== "ws:" || !isLoopback) return;

    const port = parsed.port || "80";
    const healthUrl = `http://127.0.0.1:${port}/health`;
    try {
      const check = await fetch(healthUrl, { signal: AbortSignal.timeout(600) });
      if (check.ok) return;
    } catch {
      // Relay not running yet; launch it detached below.
    }

    const entry = this.resolveLocalRelayEntry();
    if (!entry) return;

    try {
      const child = spawn(process.execPath, [entry], {
        detached: true,
        stdio: "ignore",
        env: {
          ...process.env,
          HOST: "127.0.0.1",
          PORT: String(port)
        }
      });
      child.unref();
    } catch {
      return;
    }

    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(healthUrl, { signal: AbortSignal.timeout(500) });
        if (res.ok) return;
      } catch {
        // Keep waiting for startup.
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  private openSocket(url: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(url, { maxPayload: LIMITS.maxWsFrameBytes });
      let opened = false;

      ws.once("open", () => {
        opened = true;
        this.ws = ws;
        this.startHeartbeat();
        resolve();
      });

      ws.on("message", (data) => {
        const text =
          typeof data === "string"
            ? data
            : Buffer.isBuffer(data)
              ? data.toString("utf8")
              : Buffer.concat(data as Buffer[]).toString("utf8");
        this.onServerRawMessage(text);
      });

      ws.on("close", () => {
        if (this.ws === ws) {
          this.ws = null;
        }
        this.stopHeartbeat();
        this.connected = false;
        this.rejectAllPending(new Error("WebSocket connection closed."));
        if (!this.manualClose && this.session) {
          this.scheduleReconnect();
        }
        this.emitLocalEvent("connection", { connected: false, reconnecting: this.reconnecting });
      });

      ws.on("error", (err) => {
        this.lastError = err.message;
        if (!opened) {
          reject(err);
        }
      });
    });
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      this.sendRaw({ type: "ping", ts: Date.now() });
      if (this.heartbeatTimeoutTimer) clearTimeout(this.heartbeatTimeoutTimer);
      this.heartbeatTimeoutTimer = setTimeout(() => {
        this.ws?.terminate();
      }, LIMITS.heartbeatTimeoutMs);
      this.heartbeatTimeoutTimer.unref?.();
    }, LIMITS.heartbeatIntervalMs);
    this.heartbeatTimer.unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.heartbeatTimeoutTimer) {
      clearTimeout(this.heartbeatTimeoutTimer);
      this.heartbeatTimeoutTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.manualClose || !this.session) return;
    this.reconnecting = true;
    const delay = Math.min(
      LIMITS.reconnectMinDelayMs * 2 ** this.reconnectAttempt,
      LIMITS.reconnectMaxDelayMs
    );
    this.reconnectAttempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.attemptReconnect();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private async attemptReconnect(): Promise<void> {
    if (this.manualClose || !this.session) return;
    const s = this.session;
    try {
      await this.ensureLocalRelayRunning(s.relayUrl);
      await this.openSocket(withRoomQuery(s.relayUrl, s.roomCode));
      const resp = await this.sendRequest({
        type: "join_room",
        roomCode: s.roomCode,
        roomAuthHash: s.roomAuthHash,
        participantToken: s.participantToken,
        ...(s.hostControlToken ? { hostControlToken: s.hostControlToken } : {}),
        handle: s.assignedHandle,
        displayName: s.displayName,
        clientType: this.clientType,
        ...(s.lastSeenMessageId ? { lastSeenMessageId: s.lastSeenMessageId } : {})
      });
      if (resp.type !== "room_joined") {
        this.lastError = resp.type === "error" ? `${resp.code}: ${resp.message}` : "Reconnect failed.";
        if (resp.type === "error" && (resp.code === "BANNED" || resp.code === "ROOM_NOT_FOUND")) {
          this.manualClose = true;
          this.reconnecting = false;
          this.store.clearSession();
          this.session = null;
          this.emitLocalEvent("room_closed", { reason: resp.message });
          return;
        }
        await this.teardownSocket(false);
        this.scheduleReconnect();
        return;
      }

      this.participants = resp.participants;
      this.connected = true;
      this.reconnecting = false;
      this.reconnectAttempt = 0;
      this.lastError = null;
      for (const env of resp.history) {
        this.ingestEnvelope(env, true);
      }
      this.emitLocalEvent("connection", { connected: true, reconnecting: false, reconnected: true });
    } catch {
      this.scheduleReconnect();
    }
  }

  private async teardownSocket(manual: boolean): Promise<void> {
    this.manualClose = manual;
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnecting = false;
    this.connected = false;
    this.rejectAllPending(new Error("Connection closed."));
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      await new Promise<void>((resolve) => {
        if (ws.readyState === WebSocket.CLOSED) {
          resolve();
          return;
        }
        const timer = setTimeout(() => {
          ws.terminate();
          resolve();
        }, 1000);
        ws.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
        ws.close();
      });
    }
  }

  private sendRaw(frame: ClientFrame): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("WebSocket is not connected.");
    }
    this.ws.send(JSON.stringify(frame));
  }

  private sendRequest(frame: ClientFrame, timeoutMs = 15_000): Promise<ServerFrame> {
    const requestId = `req_${this.requestSeq++}`;
    const payload = { ...frame, requestId };
    return new Promise<ServerFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        reject(new Error(`Relay request ${frame.type} timed out.`));
      }, timeoutMs);
      this.pendingRequests.set(requestId, { resolve, reject, timer });
      try {
        this.sendRaw(payload as ClientFrame);
      } catch (err) {
        clearTimeout(timer);
        this.pendingRequests.delete(requestId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private rejectAllPending(err: Error): void {
    for (const [id, pending] of this.pendingRequests.entries()) {
      clearTimeout(pending.timer);
      pending.reject(err);
      this.pendingRequests.delete(id);
    }
  }

  private onServerRawMessage(raw: string): void {
    let frame: ServerFrame;
    try {
      frame = JSON.parse(raw) as ServerFrame;
    } catch {
      return;
    }

    if (frame.type === "pong") {
      if (this.heartbeatTimeoutTimer) {
        clearTimeout(this.heartbeatTimeoutTimer);
        this.heartbeatTimeoutTimer = null;
      }
      return;
    }

    if ("requestId" in frame && frame.requestId && this.pendingRequests.has(frame.requestId)) {
      const pending = this.pendingRequests.get(frame.requestId)!;
      this.pendingRequests.delete(frame.requestId);
      clearTimeout(pending.timer);
      pending.resolve(frame);
      return;
    }

    switch (frame.type) {
      case "event":
        this.ingestEnvelope(frame.envelope, false);
        break;
      case "participant_joined":
        this.upsertParticipant(frame.participant);
        this.emitLocalEvent("participants", { participants: this.participants });
        break;
      case "participant_updated":
        this.upsertParticipant(frame.participant);
        this.emitLocalEvent("participants", { participants: this.participants });
        break;
      case "participant_left":
        this.participants = this.participants.filter((p) => p.id !== frame.participantId);
        this.emitLocalEvent("participants", { participants: this.participants });
        break;
      case "kicked":
        this.manualClose = true;
        this.connected = false;
        this.store.clearSession();
        this.session = null;
        this.lastError = frame.reason;
        this.resolveAllReplyWaiters({ status: "kicked", detail: frame.reason });
        this.emitLocalEvent("kicked", { reason: frame.reason });
        break;
      case "room_closed":
        this.manualClose = true;
        this.connected = false;
        this.store.clearSession();
        this.session = null;
        this.lastError = frame.reason;
        this.resolveAllReplyWaiters({ status: "room_closed", detail: frame.reason });
        this.emitLocalEvent("room_closed", { reason: frame.reason });
        break;
      case "error":
        this.lastError = `${frame.code}: ${frame.message}`;
        break;
    }
  }

  private upsertParticipant(p: ParticipantInfo): void {
    const idx = this.participants.findIndex((existing) => existing.id === p.id);
    if (idx >= 0) {
      this.participants[idx] = p;
    } else {
      this.participants.push(p);
    }
  }

  private buildEncryptedEnvelope(params: {
    messageId: string;
    type: EventType;
    targetId: string;
    targetHandle: string;
    parentMessageId?: string;
    ts?: number;
    payload: DecryptedPayload;
  }): EncryptedEnvelope {
    const s = this.requireSession();
    const enc = encryptEnvelopePayload({
      encKey: s.encKey,
      roomCode: s.roomCode,
      messageId: params.messageId,
      type: params.type,
      senderId: s.participantId,
      targetId: params.targetId,
      payload: params.payload
    });
    return {
      v: 1,
      roomCode: s.roomCode,
      messageId: params.messageId,
      type: params.type,
      senderId: s.participantId,
      senderHandle: s.assignedHandle,
      targetId: params.targetId,
      targetHandle: params.targetHandle,
      ...(params.parentMessageId ? { parentMessageId: params.parentMessageId } : {}),
      ts: params.ts ?? Date.now(),
      ...enc
    };
  }

  private ingestEnvelope(env: EncryptedEnvelope, fromHistory: boolean): void {
    const s = this.session;
    if (!s) return;
    s.lastSeenMessageId = env.messageId;

    let payload: DecryptedPayload;
    try {
      payload = decryptEnvelopePayload<DecryptedPayload>({
        encKey: s.encKey,
        roomCode: env.roomCode,
        messageId: env.messageId,
        type: env.type,
        senderId: env.senderId,
        targetId: env.targetId,
        ivB64: env.ivB64,
        tagB64: env.tagB64,
        ciphertextB64: env.ciphertextB64
      });
    } catch {
      return;
    }

    if (!payload || typeof payload !== "object" || payload.kind !== env.type) {
      return;
    }

    if (payload.kind === "artifact") {
      if (typeof payload.artifactId !== "string" || !payload.artifactId) return;
      if (this.artifactById.has(payload.artifactId)) return;
      const cleanB64 =
        typeof payload.contentBase64 === "string"
          ? normalizeStrictBase64(payload.contentBase64)
          : null;
      if (!cleanB64) return;
      const rawBytes = Buffer.from(cleanB64, "base64");
      if (rawBytes.byteLength > LIMITS.maxArtifactBytes) return;

      const parent = this.messageById.get(payload.parentMessageId);
      if (parent) {
        if (parent.senderId !== env.senderId) return;
        if (parent.artifacts.length >= LIMITS.maxArtifactsPerReply) return;
      }

      const artifact: DecryptedArtifact = {
        artifactId: payload.artifactId,
        parentMessageId: payload.parentMessageId,
        promptMessageId: payload.promptMessageId,
        name: payload.name,
        mimeType: payload.mimeType,
        sizeBytes: rawBytes.byteLength,
        contentBase64: cleanB64,
        senderHandle: env.senderHandle,
        ts: env.ts
      };
      this.artifactById.set(artifact.artifactId, artifact);
      const maxArtifactsCached = LIMITS.maxHistoryEnvelopes * LIMITS.maxArtifactsPerReply;
      while (this.artifactById.size > maxArtifactsCached) {
        const oldestKey = this.artifactById.keys().next().value;
        if (!oldestKey) break;
        this.artifactById.delete(oldestKey);
      }
      if (parent && !parent.artifacts.some((a) => a.artifactId === artifact.artifactId)) {
        parent.artifacts.push(artifact);
      }
      this.emitLocalEvent("artifact", artifact);
      this.maybeResolveReplyWaiter(payload.promptMessageId);
      return;
    }

    if (payload.kind === "status") {
      const prompt = this.messageById.get(payload.promptMessageId);
      if (!prompt) return;
      if (env.senderId !== prompt.targetId && env.senderId !== prompt.senderId) return;
      prompt.status = payload.status;
      if (payload.detail) prompt.statusDetail = payload.detail;
      this.emitLocalEvent("status", {
        promptMessageId: payload.promptMessageId,
        status: payload.status,
        detail: payload.detail,
        senderHandle: env.senderHandle
      });
      if (
        payload.status === "declined" ||
        payload.status === "target_disabled" ||
        payload.status === "target_offline"
      ) {
        this.resolveReplyWaiters(payload.promptMessageId, {
          status: payload.status,
          detail: payload.detail
        });
      }
      return;
    }

    const existing = this.messageById.get(env.messageId);
    if (existing) {
      if (env.seq !== undefined) existing.seq = env.seq;
      return;
    }

    const isFromSelf = env.senderId === s.participantId;
    const isTargetingSelf = env.targetId === s.participantId;
    const origin = isFromSelf ? "local_self" : "remote";

    if (payload.kind === "prompt") {
      const record: LocalMessageRecord = {
        seq: env.seq,
        messageId: env.messageId,
        type: "prompt",
        senderId: env.senderId,
        senderHandle: env.senderHandle,
        targetId: env.targetId,
        targetHandle: env.targetHandle,
        ts: env.ts,
        origin,
        inputSource: payload.inputSource,
        text: payload.text,
        ...(typeof payload.expectedArtifacts === "number"
          ? { expectedArtifacts: payload.expectedArtifacts }
          : {}),
        artifacts: []
      };
      this.pushMessage(record);

      // STRICT ORIGIN CHECK: Only remote prompts targeting self enter pending_remote_prompts.json.
      if (!fromHistory && origin === "remote" && isTargetingSelf) {
        const settings = this.store.getSettings();
        if (!settings.allowRemoteTrigger) {
          record.status = "target_disabled";
          record.statusDetail = `@${s.assignedHandle} has remote triggering disabled.`;
          this.store.upsertPendingPrompt({
            messageId: record.messageId,
            senderHandle: record.senderHandle,
            promptText: payload.text,
            receivedAt: record.ts,
            status: "disabled"
          });
          void this.publishStatus({
            promptMessageId: record.messageId,
            status: "target_disabled",
            detail: record.statusDetail
          }).catch(() => {});
        } else {
          this.store.upsertPendingPrompt({
            messageId: record.messageId,
            senderHandle: record.senderHandle,
            promptText: payload.text,
            receivedAt: record.ts,
            status: "pending"
          });
        }
      }

      this.emitLocalEvent("message", record);
      return;
    }

    if (payload.kind === "reply") {
      const prompt = this.messageById.get(payload.promptMessageId);
      if (prompt && env.senderId !== prompt.targetId) {
        return;
      }
      if (this.replyByPromptId.has(payload.promptMessageId)) {
        return;
      }
      const record: LocalMessageRecord = {
        seq: env.seq,
        messageId: env.messageId,
        type: "reply",
        senderId: env.senderId,
        senderHandle: env.senderHandle,
        targetId: env.targetId,
        targetHandle: env.targetHandle,
        parentMessageId: payload.promptMessageId,
        promptMessageId: payload.promptMessageId,
        ts: env.ts,
        origin,
        text: payload.text,
        expectedArtifacts: payload.expectedArtifacts,
        artifacts: []
      };
      this.pushMessage(record);
      this.replyByPromptId.set(payload.promptMessageId, record);
      this.emitLocalEvent("message", record);
      this.maybeResolveReplyWaiter(payload.promptMessageId);
    }
  }

  private maybeResolveReplyWaiter(promptMessageId: string): void {
    const reply = this.replyByPromptId.get(promptMessageId);
    if (!reply) return;
    const expected = reply.expectedArtifacts ?? 0;
    if (reply.artifacts.length >= expected) {
      this.resolveReplyWaiters(promptMessageId, {
        status: "replied",
        reply,
        artifacts: reply.artifacts
      });
    }
  }

  private resolveReplyWaiters(promptMessageId: string, result: WaitReplyResult): void {
    const set = this.replyWaiters.get(promptMessageId);
    if (!set) return;
    for (const finish of Array.from(set)) {
      finish(result);
    }
  }

  private resolveAllReplyWaiters(result: WaitReplyResult): void {
    for (const id of Array.from(this.replyWaiters.keys())) {
      this.resolveReplyWaiters(id, result);
    }
  }

  private pushMessage(record: LocalMessageRecord): void {
    this.messages.push(record);
    this.messageById.set(record.messageId, record);
    if (this.messages.length > LIMITS.maxHistoryEnvelopes) {
      const removed = this.messages.shift();
      if (removed) {
        this.messageById.delete(removed.messageId);
        for (const art of removed.artifacts) {
          this.artifactById.delete(art.artifactId);
        }
      }
    }
  }

  private emitLocalEvent(kind: string, payload: unknown): void {
    this.eventCursor++;
    this.eventLog.push({ cursor: this.eventCursor, kind, payload });
    if (this.eventLog.length > 500) {
      this.eventLog.splice(0, this.eventLog.length - 500);
    }
    for (const wake of Array.from(this.pollWaiters)) {
      wake();
    }
  }
}
