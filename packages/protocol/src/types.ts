export type Role = "host" | "guest";

export type SecurityMode = "safe_chat" | "approval";

export type EventType = "prompt" | "reply" | "status" | "artifact";

export type StatusKind =
  | "executing"
  | "declined"
  | "target_offline"
  | "target_disabled"
  | "error";

export type MessageOrigin = "local_self" | "remote";

export type InputSource = "panel" | "native_chat";

export type RelayErrorCode =
  | "ROOM_NOT_FOUND"
  | "INVALID_AUTH"
  | "ROOM_FULL"
  | "BANNED"
  | "RATE_LIMITED"
  | "UNAUTHORIZED"
  | "TARGET_OFFLINE"
  | "INVALID_FRAME";

export interface ParticipantInfo {
  id: string;
  handle: string;
  displayName: string;
  role: Role;
  clientType: string;
  online: boolean;
  joinedAt: number;
  disconnectedAt?: number;
}

export interface EncryptedEnvelope {
  v: 1;
  seq?: number;
  roomCode: string;
  messageId: string;
  type: EventType;
  senderId: string;
  senderHandle: string;
  targetId: string;
  targetHandle: string;
  parentMessageId?: string;
  ts: number;
  ivB64: string;
  tagB64: string;
  ciphertextB64: string;
}

export interface PromptPayload {
  kind: "prompt";
  text: string;
  inputSource: InputSource;
  matchedMention: string | null;
  expectedArtifacts?: number;
}

export interface ReplyPayload {
  kind: "reply";
  promptMessageId: string;
  text: string;
  expectedArtifacts: number;
}

export interface StatusPayload {
  kind: "status";
  promptMessageId: string;
  status: StatusKind;
  detail?: string;
}

export interface ArtifactPayload {
  kind: "artifact";
  artifactId: string;
  parentMessageId: string;
  promptMessageId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  contentBase64: string;
  index: number;
  total: number;
}

export type DecryptedPayload =
  | PromptPayload
  | ReplyPayload
  | StatusPayload
  | ArtifactPayload;

export interface DecryptedArtifact {
  artifactId: string;
  parentMessageId: string;
  promptMessageId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  contentBase64: string;
  senderHandle: string;
  ts: number;
}

export interface LocalMessageRecord {
  seq?: number;
  messageId: string;
  type: EventType;
  senderId: string;
  senderHandle: string;
  targetId: string;
  targetHandle: string;
  parentMessageId?: string;
  promptMessageId?: string;
  ts: number;
  origin: MessageOrigin;
  inputSource?: InputSource;
  text?: string;
  status?: StatusKind;
  statusDetail?: string;
  expectedArtifacts?: number;
  artifacts: DecryptedArtifact[];
  dispatched?: boolean;
  declined?: boolean;
  hasReply?: boolean;
}

export interface SecuritySettings {
  securityMode: SecurityMode;
  autoRunSafe: boolean;
  allowRemoteTrigger: boolean;
}

// Client -> Relay WebSocket frames
export type ClientFrame =
  | {
      type: "create_room";
      requestId?: string;
      roomCode: string;
      roomAuthHash: string;
      hostControlTokenHash: string;
      participantTokenHash: string;
      handle: string;
      displayName: string;
      clientType: string;
    }
  | {
      type: "join_room";
      requestId?: string;
      roomCode: string;
      roomAuthHash: string;
      participantToken: string;
      hostControlToken?: string;
      handle: string;
      displayName: string;
      clientType: string;
      lastSeenMessageId?: string;
    }
  | {
      type: "fetch_history";
      requestId?: string;
      beforeMessageId?: string;
      afterMessageId?: string;
      limit?: number;
    }
  | {
      type: "publish_event";
      requestId?: string;
      envelope: EncryptedEnvelope;
    }
  | {
      type: "kick_guest";
      requestId?: string;
      participantId: string;
      hostControlToken: string;
    }
  | {
      type: "close_room";
      requestId?: string;
      hostControlToken: string;
    }
  | {
      type: "leave_room";
      requestId?: string;
    }
  | {
      type: "ping";
      ts: number;
    };

// Relay -> Client WebSocket frames
export type ServerFrame =
  | {
      type: "room_created";
      requestId?: string;
      roomCode: string;
      participantId: string;
      assignedHandle: string;
      role: "host";
      participants: ParticipantInfo[];
    }
  | {
      type: "room_joined";
      requestId?: string;
      roomCode: string;
      participantId: string;
      assignedHandle: string;
      role: Role;
      hostParticipantId: string;
      participants: ParticipantInfo[];
      history: EncryptedEnvelope[];
      hasMoreHistory: boolean;
      cursor: string | null;
      reconnected: boolean;
    }
  | {
      type: "history_page";
      requestId?: string;
      envelopes: EncryptedEnvelope[];
      hasMoreHistory: boolean;
      cursor: string | null;
    }
  | {
      type: "event";
      envelope: EncryptedEnvelope;
    }
  | {
      type: "event_ack";
      requestId?: string;
      messageId: string;
      seq: number;
    }
  | {
      type: "participant_joined";
      participant: ParticipantInfo;
    }
  | {
      type: "participant_updated";
      participant: ParticipantInfo;
    }
  | {
      type: "participant_left";
      participantId: string;
      handle: string;
      reason: "left" | "kicked" | "expired";
    }
  | {
      type: "kicked";
      roomCode: string;
      reason: string;
    }
  | {
      type: "room_closed";
      roomCode: string;
      reason: string;
    }
  | {
      type: "pong";
      ts: number;
    }
  | {
      type: "error";
      requestId?: string;
      code: RelayErrorCode;
      message: string;
      messageId?: string;
      targetHandle?: string;
    };

export interface RoutingResult {
  targetParticipantId: string;
  targetHandle: string;
  matchedMention: string | null;
}

export interface ParsedSentinel {
  messageId: string;
  senderHandle: string;
}

export interface ContextDeltaEntry {
  messageId: string;
  type: "prompt" | "reply";
  senderHandle: string;
  targetHandle: string;
  text: string;
  ts: number;
  artifactNames?: string[];
}

export interface PromptAttachmentSummary {
  artifactId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  inlineText?: string;
  isImage?: boolean;
}
