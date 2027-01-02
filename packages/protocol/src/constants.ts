export const PROTOCOL_VERSION = 1 as const;

export const ROOM_CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export const SCRYPT_PARAMS = {
  N: 16384,
  r: 8,
  p: 1,
  keyLen: 64
} as const;

export const LIMITS = {
  maxParticipants: 4,
  maxHistoryEnvelopes: 200,
  maxHistoryBytes: 25 * 1024 * 1024,
  initialHistoryPage: 50,
  initialHistoryMaxBytes: 1024 * 1024,
  maxWsFrameBytes: 2 * 1024 * 1024,
  roomIdleTtlMs: 24 * 60 * 60 * 1000,
  hostGraceMs: 15 * 60 * 1000,
  guestGraceMs: 5 * 60 * 1000,
  maxArtifactBytes: 1024 * 1024,
  maxReplyArtifactsBytes: 4 * 1024 * 1024,
  maxArtifactsPerReply: 4,
  maxFailedJoinsPerMin: 5,
  failedJoinWindowMs: 60 * 1000,
  maxEventsPerParticipantPer10s: 60,
  eventRateWindowMs: 10 * 1000,
  minPasswordLength: 8,
  maxRooms: 500,
  maxCreatesPerIpPerMin: 10,
  createRoomWindowMs: 60 * 1000,
  doChunkBytes: 96 * 1024,
  pollTimeoutMaxMs: 25 * 1000,
  heartbeatIntervalMs: 20 * 1000,
  heartbeatTimeoutMs: 10 * 1000,
  reconnectMinDelayMs: 1000,
  reconnectMaxDelayMs: 30 * 1000
} as const;

export const REMOTE_PROMPT_SENTINEL_PREFIX = "[AICHAT_HANDSHAKE_REMOTE_PROMPT";

export const LOCAL_PROMPT_SENTINEL_PREFIX = "[AICHAT_HANDSHAKE_LOCAL_PROMPT";

export const DEFAULT_RELAY_URL = "wss://aichat-handshake-relay.ramazaniscn26.workers.dev/ws";

export const ALLOWED_SAFE_CHAT_MCP_TOOLS = [
  "handshake_begin_remote_turn",
  "handshake_publish_reply",
  "handshake_room_status",
  "handshake_get_attachment"
] as const;

export const ROOM_CODE_REGEX = /^HSK-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{2}$/;

export const HANDLE_REGEX = /^[a-z0-9][a-z0-9_-]{1,23}$/;
