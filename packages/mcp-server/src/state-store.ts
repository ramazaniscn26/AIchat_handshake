import fs from "node:fs";
import path from "node:path";
import { LIMITS, type SecurityMode, type SecuritySettings } from "@aichat-handshake/protocol";

export interface PendingRemotePromptRecord {
  messageId: string;
  senderHandle: string;
  promptText: string;
  receivedAt: number;
  status: "pending" | "dispatched" | "in_progress" | "completed" | "declined" | "disabled";
}

export interface PendingRemotePromptsFile {
  prompts: Record<string, PendingRemotePromptRecord>;
}

export interface ActiveRemoteTurnRecord {
  messageId: string;
  senderHandle: string;
  securityMode: SecurityMode;
  armedAt: number;
}

export interface ActiveRemoteTurnFile {
  turns: Record<string, ActiveRemoteTurnRecord>;
}

export interface PersistedSessionRecord {
  relayUrl: string;
  roomCode: string;
  roomAuthHash: string;
  encKeyB64: string;
  participantToken: string;
  hostControlToken?: string;
  participantId: string;
  assignedHandle: string;
  displayName: string;
  role: "host" | "guest";
  hostParticipantId: string;
  savedAt: number;
  lastSyncedMessageId?: string;
  lastSyncedTs?: number;
  selfSyncedMessageIds?: string[];
  ownerKind?: "attached_chat" | "sidecar";
  ownerPanelId?: string;
  ownerConversationId?: string;
}

function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

function readJsonOrDefault<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class StateStore {
  readonly dataDir: string;
  readonly settingsPath: string;
  readonly pendingPromptsPath: string;
  readonly activeTurnsPath: string;
  readonly activeSessionPath: string;
  private readonly defaultSettings: SecuritySettings;

  constructor(dataDir: string, clientType: string) {
    this.dataDir = path.resolve(dataDir);
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(this.dataDir, 0o700);
    } catch {
      // ignore if filesystem does not support chmod
    }
    this.settingsPath = path.join(this.dataDir, "settings.json");
    this.pendingPromptsPath = path.join(this.dataDir, "pending_remote_prompts.json");
    this.activeTurnsPath = path.join(this.dataDir, "active_remote_turn.json");
    this.activeSessionPath = path.join(this.dataDir, "active_session.json");
    this.defaultSettings = {
      securityMode: "safe_chat",
      autoRunSafe: true,
      allowRemoteTrigger: true
    };
  }

  getSettings(): SecuritySettings {
    const loaded = readJsonOrDefault<Partial<SecuritySettings>>(this.settingsPath, {});
    return {
      securityMode:
        loaded.securityMode === "approval" || loaded.securityMode === "safe_chat"
          ? loaded.securityMode
          : this.defaultSettings.securityMode,
      autoRunSafe:
        typeof loaded.autoRunSafe === "boolean"
          ? loaded.autoRunSafe
          : this.defaultSettings.autoRunSafe,
      allowRemoteTrigger:
        typeof loaded.allowRemoteTrigger === "boolean"
          ? loaded.allowRemoteTrigger
          : this.defaultSettings.allowRemoteTrigger
    };
  }

  updateSettings(partial: Partial<SecuritySettings>): SecuritySettings {
    const current = this.getSettings();
    const next: SecuritySettings = {
      securityMode:
        partial.securityMode === "approval" || partial.securityMode === "safe_chat"
          ? partial.securityMode
          : current.securityMode,
      autoRunSafe:
        typeof partial.autoRunSafe === "boolean" ? partial.autoRunSafe : current.autoRunSafe,
      allowRemoteTrigger:
        typeof partial.allowRemoteTrigger === "boolean"
          ? partial.allowRemoteTrigger
          : current.allowRemoteTrigger
    };
    atomicWriteJson(this.settingsPath, next);
    return next;
  }

  getPendingPrompts(): PendingRemotePromptsFile {
    const loaded = readJsonOrDefault<Partial<PendingRemotePromptsFile>>(
      this.pendingPromptsPath,
      { prompts: {} }
    );
    return {
      prompts: loaded.prompts && typeof loaded.prompts === "object" ? loaded.prompts : {}
    };
  }

  upsertPendingPrompt(record: PendingRemotePromptRecord): void {
    const file = this.getPendingPrompts();
    file.prompts[record.messageId] = record;
    // Keep file bounded to latest 100 entries.
    const entries = Object.values(file.prompts).sort((a, b) => a.receivedAt - b.receivedAt);
    if (entries.length > 100) {
      for (const old of entries.slice(0, entries.length - 100)) {
        delete file.prompts[old.messageId];
      }
    }
    atomicWriteJson(this.pendingPromptsPath, file);
  }

  getPendingPrompt(messageId: string): PendingRemotePromptRecord | undefined {
    return this.getPendingPrompts().prompts[messageId];
  }

  setPendingPromptStatus(
    messageId: string,
    status: PendingRemotePromptRecord["status"]
  ): void {
    const file = this.getPendingPrompts();
    const existing = file.prompts[messageId];
    if (!existing) return;
    existing.status = status;
    atomicWriteJson(this.pendingPromptsPath, file);
  }

  countPendingPrompts(): number {
    return Object.values(this.getPendingPrompts().prompts).filter(
      (p) => p.status === "pending" || p.status === "in_progress"
    ).length;
  }

  getActiveTurns(): ActiveRemoteTurnFile {
    const loaded = readJsonOrDefault<Partial<ActiveRemoteTurnFile>>(this.activeTurnsPath, {
      turns: {}
    });
    return {
      turns: loaded.turns && typeof loaded.turns === "object" ? loaded.turns : {}
    };
  }

  clearRoomState(): void {
    atomicWriteJson(this.pendingPromptsPath, { prompts: {} });
  }

  saveSession(record: PersistedSessionRecord): void {
    atomicWriteJson(this.activeSessionPath, record);
  }

  loadSession(): PersistedSessionRecord | null {
    const loaded = readJsonOrDefault<Partial<PersistedSessionRecord> | null>(
      this.activeSessionPath,
      null
    );
    if (!loaded || typeof loaded !== "object") return null;
    if (
      typeof loaded.relayUrl !== "string" ||
      typeof loaded.roomCode !== "string" ||
      typeof loaded.roomAuthHash !== "string" ||
      typeof loaded.encKeyB64 !== "string" ||
      typeof loaded.participantToken !== "string" ||
      typeof loaded.participantId !== "string" ||
      typeof loaded.assignedHandle !== "string" ||
      (loaded.role !== "host" && loaded.role !== "guest") ||
      typeof loaded.hostParticipantId !== "string"
    ) {
      return null;
    }
    const savedAt = typeof loaded.savedAt === "number" ? loaded.savedAt : Date.now();
    if (Date.now() - savedAt > LIMITS.roomIdleTtlMs) {
      this.clearSession();
      return null;
    }
    return {
      relayUrl: loaded.relayUrl,
      roomCode: loaded.roomCode,
      roomAuthHash: loaded.roomAuthHash,
      encKeyB64: loaded.encKeyB64,
      participantToken: loaded.participantToken,
      ...(typeof loaded.hostControlToken === "string"
        ? { hostControlToken: loaded.hostControlToken }
        : {}),
      participantId: loaded.participantId,
      assignedHandle: loaded.assignedHandle,
      displayName: typeof loaded.displayName === "string" ? loaded.displayName : loaded.assignedHandle,
      role: loaded.role,
      hostParticipantId: loaded.hostParticipantId,
      savedAt,
      ...(typeof loaded.lastSyncedMessageId === "string"
        ? { lastSyncedMessageId: loaded.lastSyncedMessageId }
        : {}),
      ...(typeof loaded.lastSyncedTs === "number"
        ? { lastSyncedTs: loaded.lastSyncedTs }
        : {}),
      ...(Array.isArray(loaded.selfSyncedMessageIds)
        ? {
            selfSyncedMessageIds: loaded.selfSyncedMessageIds
              .filter((id): id is string => typeof id === "string")
              .slice(-50)
          }
        : {}),
      ...(loaded.ownerKind === "attached_chat" || loaded.ownerKind === "sidecar"
        ? { ownerKind: loaded.ownerKind }
        : {}),
      ...(typeof loaded.ownerPanelId === "string"
        ? { ownerPanelId: loaded.ownerPanelId }
        : {}),
      ...(typeof loaded.ownerConversationId === "string"
        ? { ownerConversationId: loaded.ownerConversationId }
        : {})
    };
  }

  clearSession(): void {
    fs.rmSync(this.activeSessionPath, { force: true });
  }
}
