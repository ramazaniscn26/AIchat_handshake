import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const HEARTBEAT_TTL_MS = 35_000;
const RESULT_POLL_MS = 50;

interface HeartbeatFile {
  pid?: number;
  updatedAt?: number;
  hasAgentApi?: boolean;
  dataDir?: string;
}

interface RoomConversationsFile {
  rooms?: Record<
    string,
    {
      conversationId?: string | null;
      createdAt?: number;
      updatedAt?: number;
    }
  >;
}

export interface EnsureRoomConversationResult {
  ok: boolean;
  conversationId: string | null;
  created: boolean;
  error?: string;
}

export interface DispatchPromptResult {
  ok: boolean;
  conversationId: string | null;
  mode: "new" | "reused";
  error?: string;
}

function readJson<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

export function isDispatcherAvailable(dataDir: string, now = Date.now()): boolean {
  const hb = readJson<HeartbeatFile>(path.join(dataDir, "dispatcher_heartbeat.json"), {});
  return Boolean(
    hb &&
      hb.hasAgentApi &&
      typeof hb.updatedAt === "number" &&
      now - hb.updatedAt < HEARTBEAT_TTL_MS
  );
}

export function getLinkedConversationId(dataDir: string, roomCode: string | null): string | null {
  if (!roomCode) return null;
  const key = roomCode.trim().toUpperCase();
  const data = readJson<RoomConversationsFile>(path.join(dataDir, "room_conversations.json"), {});
  const convId = data?.rooms?.[key]?.conversationId;
  return typeof convId === "string" && convId.length > 0 ? convId : null;
}

export function clearRoomConversation(dataDir: string, roomCode: string): void {
  const key = roomCode.trim().toUpperCase();
  const filePath = path.join(dataDir, "room_conversations.json");
  try {
    if (fs.existsSync(filePath)) {
      const data = readJson<RoomConversationsFile>(filePath, { rooms: {} });
      if (data.rooms && key in data.rooms) {
        delete data.rooms[key];
        atomicWriteJson(filePath, data);
      }
    }
  } catch {
    // ignore cleanup error
  }

  if (isDispatcherAvailable(dataDir)) {
    try {
      const id = `cls_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const queueName = `${Date.now().toString().padStart(15, "0")}_${id}.json`;
      atomicWriteJson(path.join(dataDir, "dispatch_queue", queueName), {
        id,
        kind: "close_room",
        roomCode: key
      });
    } catch {
      // ignore best-effort enqueue error
    }
  }
}

export async function enqueueAndWait<T>(
  dataDir: string,
  request: Record<string, unknown>,
  timeoutMs = 15_000
): Promise<T> {
  const id = `dsp_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const queueName = `${Date.now().toString().padStart(15, "0")}_${id}.json`;
  const queuePath = path.join(dataDir, "dispatch_queue", queueName);
  const resultPath = path.join(dataDir, "dispatch_results", `${id}.json`);

  fs.mkdirSync(path.join(dataDir, "dispatch_results"), { recursive: true, mode: 0o700 });
  atomicWriteJson(queuePath, { id, ...request });

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(resultPath)) {
      try {
        const raw = fs.readFileSync(resultPath, "utf8");
        const parsed = JSON.parse(raw) as T;
        try {
          fs.unlinkSync(resultPath);
        } catch {
          // ignore
        }
        return parsed;
      } catch {
        // file may be finishing write; retry next tick
      }
    }
    await new Promise((resolve) => setTimeout(resolve, RESULT_POLL_MS));
  }

  try {
    fs.unlinkSync(queuePath);
  } catch {
    // ignore
  }
  throw new Error(`Timed out waiting for Antigravity sidecar dispatcher (${id}).`);
}

export function requestEnsureRoomConversation(
  dataDir: string,
  roomCode: string,
  assignedHandle: string,
  timeoutMs = 15_000
): Promise<EnsureRoomConversationResult> {
  return enqueueAndWait<EnsureRoomConversationResult>(
    dataDir,
    {
      kind: "ensure_room",
      roomCode: roomCode.trim().toUpperCase(),
      handle: assignedHandle
    },
    timeoutMs
  );
}

export function requestDispatchPrompt(
  dataDir: string,
  params: {
    roomCode: string;
    messageId: string;
    isRemote: boolean;
    senderHandle: string;
    text: string;
  },
  timeoutMs = 15_000
): Promise<DispatchPromptResult> {
  return enqueueAndWait<DispatchPromptResult>(
    dataDir,
    {
      kind: "dispatch_prompt",
      roomCode: params.roomCode.trim().toUpperCase(),
      messageId: params.messageId,
      isRemote: params.isRemote,
      senderHandle: params.senderHandle,
      text: params.text
    },
    timeoutMs
  );
}
