#!/usr/bin/env node
// Zero-dependency Antigravity sidecar dispatcher for AIchat_handshake.
// Creates/links Antigravity conversations when rooms are opened from the global left sidebar.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REQUEST_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;
const ROOM_CODE_RE = /^[A-Z0-9-]{4,32}$/;
const UUID_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
const RESULT_MAX_AGE_MS = 5 * 60 * 1000;
const HEARTBEAT_INTERVAL_MS = 10_000;
const POLL_INTERVAL_MS = 250;
const FAST_MODEL = (process.env.AICHAT_HANDSHAKE_DISPATCH_MODEL || "flash").trim() || "flash";

function parseDataDir(argv) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--data-dir" && argv[i + 1]) {
      const val = argv[++i].trim();
      if (val && val !== "${PLUGIN_DATA}") return path.resolve(val);
    } else if (arg.startsWith("--data-dir=")) {
      const val = arg.slice("--data-dir=".length).trim();
      if (val && val !== "${PLUGIN_DATA}") return path.resolve(val);
    }
  }
  const envDir = (process.env.PLUGIN_DATA || "").trim();
  if (envDir && envDir !== "${PLUGIN_DATA}") return path.resolve(envDir);
  return path.join(os.homedir(), ".aichat-handshake");
}

function findAgentApiBin() {
  const override = (process.env.AICHAT_HANDSHAKE_AGENTAPI_BIN || "").trim();
  if (override) {
    try {
      fs.accessSync(override, fs.constants.X_OK);
      return override;
    } catch {
      return null;
    }
  }

  const exeName = process.platform === "win32" ? "agentapi.exe" : "agentapi";
  const pathEnv = process.env.PATH || "";
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, exeName);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // keep scanning PATH
    }
  }
  return null;
}

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

function readJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function extractUuid(text) {
  const match = String(text || "").match(UUID_RE);
  return match ? match[1] : null;
}

function runAgentApi(agentApiBin, args) {
  if (!agentApiBin) {
    return {
      ok: false,
      status: -1,
      stdout: "",
      stderr: "agentapi executable not found on PATH.",
      conversationId: null
    };
  }
  const res = spawnSync(agentApiBin, args, {
    encoding: "utf8",
    timeout: 30_000
  });
  const stdout = typeof res.stdout === "string" ? res.stdout : "";
  const stderr = typeof res.stderr === "string" ? res.stderr : "";
  return {
    ok: res.status === 0,
    status: res.status ?? -1,
    stdout,
    stderr,
    conversationId: extractUuid(`${stdout}\n${stderr}`)
  };
}

function runNewConversation(agentApiBin, promptText) {
  const first = runAgentApi(agentApiBin, ["new-conversation", `--model=${FAST_MODEL}`, "--", promptText]);
  if (!first.ok && /--model|model/i.test(`${first.stderr}\n${first.stdout}`)) {
    return runAgentApi(agentApiBin, ["new-conversation", "--", promptText]);
  }
  return first;
}

const ROOM_INIT_TITLE_RE = /^AIchat Handshake Room Init\s+(\d+)\b/i;

function isLoopbackLsAddress(addr) {
  try {
    const parsed = new URL(`http://${addr}`);
    const host = parsed.hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "[::1]";
  } catch {
    return false;
  }
}

async function listAntigravityConversations(pageSize = 100) {
  const addr = (process.env.ANTIGRAVITY_LS_ADDRESS || "").trim();
  const csrf = (process.env.ANTIGRAVITY_CSRF_TOKEN || "").trim();
  if (!addr || !csrf || !isLoopbackLsAddress(addr)) return null;
  try {
    const res = await fetch(`http://${addr}/product.v1.ConversationService/ListConversations`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Connect-Protocol-Version": "1",
        "x-antigravity-csrf-token": csrf
      },
      body: JSON.stringify({ pageSize, includeArchived: true }),
      signal: AbortSignal.timeout(3000)
    });
    if (!res.ok) return null;
    const data = await res.json();
    return Array.isArray(data?.conversations) ? data.conversations : null;
  } catch {
    return null;
  }
}

async function lookupLatestConversationId() {
  const list = await listAntigravityConversations(5);
  const id = list?.[0]?.id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

async function setConversationTitle(convId, title) {
  const addr = (process.env.ANTIGRAVITY_LS_ADDRESS || "").trim();
  const csrf = (process.env.ANTIGRAVITY_CSRF_TOKEN || "").trim();
  if (!addr || !csrf || !convId || !title || !isLoopbackLsAddress(addr)) return false;
  try {
    const res = await fetch(`http://${addr}/product.v1.ConversationService/UpdateConversation`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Connect-Protocol-Version": "1",
        "x-antigravity-csrf-token": csrf
      },
      body: JSON.stringify({
        conversationId: convId,
        annotations: { title }
      }),
      signal: AbortSignal.timeout(3000)
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function allocateNextRoomNumber(store) {
  const list = await listAntigravityConversations(100);
  if (Array.isArray(list)) {
    let maxFromApi = 0;
    for (const conv of list) {
      const candidates = [conv?.annotations?.title, conv?.state?.summary];
      for (const candidate of candidates) {
        if (typeof candidate !== "string") continue;
        const match = candidate.trim().match(ROOM_INIT_TITLE_RE);
        if (match) {
          const n = Number.parseInt(match[1], 10);
          if (Number.isFinite(n) && n > maxFromApi) {
            maxFromApi = n;
          }
        }
      }
    }
    return maxFromApi + 1;
  }
  const prev =
    typeof store.lastRoomNumber === "number" && store.lastRoomNumber >= 0
      ? store.lastRoomNumber
      : 0;
  return prev + 1;
}

function main() {
  const dataDir = parseDataDir(process.argv.slice(2));
  const queueDir = path.join(dataDir, "dispatch_queue");
  const resultsDir = path.join(dataDir, "dispatch_results");
  const heartbeatPath = path.join(dataDir, "dispatcher_heartbeat.json");
  const roomConvsPath = path.join(dataDir, "room_conversations.json");

  fs.mkdirSync(queueDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(resultsDir, { recursive: true, mode: 0o700 });

  let agentApiBin = findAgentApiBin();

  const writeHeartbeat = () => {
    agentApiBin = findAgentApiBin();
    atomicWriteJson(heartbeatPath, {
      pid: process.pid,
      updatedAt: Date.now(),
      hasAgentApi: Boolean(agentApiBin),
      dataDir
    });
  };

  writeHeartbeat();
  const heartbeatTimer = setInterval(writeHeartbeat, HEARTBEAT_INTERVAL_MS);
  console.error(
    `[aichat-handshake-dispatcher] started dataDir=${dataDir} hasAgentApi=${Boolean(agentApiBin)}`
  );

  const loadRoomConvs = () => {
    const data = readJson(roomConvsPath, { rooms: {} });
    if (!data || typeof data !== "object" || !data.rooms || typeof data.rooms !== "object") {
      return { rooms: {} };
    }
    return data;
  };

  const pruneResults = () => {
    try {
      const cutoff = Date.now() - RESULT_MAX_AGE_MS;
      for (const name of fs.readdirSync(resultsDir)) {
        const full = path.join(resultsDir, name);
        try {
          if (fs.statSync(full).mtimeMs < cutoff) {
            fs.unlinkSync(full);
          }
        } catch {
          // ignore race
        }
      }
    } catch {
      // ignore
    }
  };

  const handleRequest = async (req) => {
    if (!req || typeof req !== "object") {
      return { ok: false, error: "Invalid request payload." };
    }

    if (req.kind === "ensure_room") {
      const roomCode = typeof req.roomCode === "string" ? req.roomCode.trim().toUpperCase() : "";
      if (!ROOM_CODE_RE.test(roomCode)) {
        return { ok: false, conversationId: null, created: false, error: "Invalid roomCode." };
      }
      const handle =
        typeof req.handle === "string" && req.handle.trim()
          ? req.handle.trim().slice(0, 32)
          : "antigravity";

      const store = loadRoomConvs();
      const existing = store.rooms[roomCode]?.conversationId;
      if (typeof existing === "string" && existing) {
        return { ok: true, conversationId: existing, created: false };
      }

      const roomNum = await allocateNextRoomNumber(store);
      const convTitle = `AIchat Handshake Room Init ${roomNum}`;
      const initPrompt = [
        `[AICHAT_HANDSHAKE_ROOM_INIT roomCode=${roomCode}]`,
        `Session starting (${convTitle}) — AIchat_handshake room ${roomCode} (@${handle}) is linked to this conversation. Do not call any tools; reply concisely with: "Session started — Room ${roomCode} ready."`
      ].join("\n");

      const res = runNewConversation(agentApiBin, initPrompt);
      if (res.ok) {
        const convId = res.conversationId || (await lookupLatestConversationId());
        if (convId) {
          await setConversationTitle(convId, convTitle);
        }
        const now = Date.now();
        store.lastRoomNumber = roomNum;
        store.rooms[roomCode] = {
          conversationId: convId || null,
          roomNumber: roomNum,
          title: convTitle,
          createdAt: now,
          updatedAt: now
        };
        atomicWriteJson(roomConvsPath, store);
        if (convId) {
          console.error(`[aichat-handshake-dispatcher] linked room=${roomCode} title="${convTitle}" conv=${convId}`);
        }
        return { ok: true, conversationId: convId || null, created: true, roomNumber: roomNum, title: convTitle };
      }

      return {
        ok: false,
        conversationId: null,
        created: false,
        error: (res.stderr || res.stdout || "agentapi new-conversation failed").trim().slice(0, 300)
      };
    }

    if (req.kind === "dispatch_prompt") {
      const roomCode = typeof req.roomCode === "string" ? req.roomCode.trim().toUpperCase() : "";
      const text = typeof req.text === "string" ? req.text : "";
      if (!text.trim()) {
        return { ok: false, conversationId: null, mode: "new", error: "Prompt text is empty." };
      }

      // Strictly 1 conversation per room for BOTH local and remote turns;
      // PreInvocation/PreToolUse/Stop hooks arm and disarm per turn on remote sentinels.
      const store = loadRoomConvs();
      const existingConvId =
        ROOM_CODE_RE.test(roomCode) && typeof store.rooms[roomCode]?.conversationId === "string"
          ? store.rooms[roomCode].conversationId
          : null;

      if (existingConvId) {
        let sendRes = runAgentApi(agentApiBin, [
          "send-message",
          "--as-user",
          existingConvId,
          text
        ]);
        if (!sendRes.ok) {
          sendRes = runAgentApi(agentApiBin, ["send-message", existingConvId, text]);
        }
        if (sendRes.ok) {
          store.rooms[roomCode].updatedAt = Date.now();
          atomicWriteJson(roomConvsPath, store);
          return { ok: true, conversationId: existingConvId, mode: "reused" };
        }
      }

      const roomNum = await allocateNextRoomNumber(store);
      const convTitle = `AIchat Handshake Room Init ${roomNum}`;
      const fallbackRes = runNewConversation(agentApiBin, text);
      const convId =
        fallbackRes.conversationId || (fallbackRes.ok ? await lookupLatestConversationId() : null);
      if (fallbackRes.ok && convId) {
        await setConversationTitle(convId, convTitle);
      }
      if (fallbackRes.ok && ROOM_CODE_RE.test(roomCode) && convId) {
        const now = Date.now();
        store.lastRoomNumber = roomNum;
        store.rooms[roomCode] = {
          conversationId: convId,
          roomNumber: roomNum,
          title: convTitle,
          createdAt: store.rooms[roomCode]?.createdAt ?? now,
          updatedAt: now
        };
        atomicWriteJson(roomConvsPath, store);
        console.error(`[aichat-handshake-dispatcher] linked room=${roomCode} title="${convTitle}" conv=${convId}`);
      }
      return {
        ok: fallbackRes.ok,
        conversationId: convId || null,
        mode: "new",
        ...(fallbackRes.ok
          ? {}
          : {
              error: (fallbackRes.stderr || fallbackRes.stdout || "agentapi new-conversation failed")
                .trim()
                .slice(0, 300)
            })
      };
    }

    if (req.kind === "close_room") {
      const roomCode = typeof req.roomCode === "string" ? req.roomCode.trim().toUpperCase() : "";
      if (ROOM_CODE_RE.test(roomCode)) {
        const store = loadRoomConvs();
        if (store.rooms[roomCode]) {
          delete store.rooms[roomCode];
          atomicWriteJson(roomConvsPath, store);
        }
      }
      return { ok: true };
    }

    return { ok: false, error: `Unknown request kind: ${String(req.kind)}` };
  };

  let processing = false;
  const processQueue = async () => {
    if (processing) return;
    processing = true;
    try {
      let files = [];
      try {
        files = fs
          .readdirSync(queueDir)
          .filter((name) => name.endsWith(".json") && !name.endsWith(".tmp"))
          .sort();
      } catch {
        return;
      }

      for (const fileName of files) {
        const fullPath = path.join(queueDir, fileName);
        let req;
        try {
          req = JSON.parse(fs.readFileSync(fullPath, "utf8"));
        } catch {
          try {
            fs.unlinkSync(fullPath);
          } catch {
            // ignore
          }
          continue;
        }

        const reqId = typeof req?.id === "string" ? req.id : "";
        if (!REQUEST_ID_RE.test(reqId)) {
          try {
            fs.unlinkSync(fullPath);
          } catch {
            // ignore
          }
          continue;
        }

        const result = await handleRequest(req);
        try {
          atomicWriteJson(path.join(resultsDir, `${reqId}.json`), { id: reqId, ...result });
        } catch {
          // ignore write error
        }
        try {
          fs.unlinkSync(fullPath);
        } catch {
          // ignore unlink race
        }
      }
      pruneResults();
    } finally {
      processing = false;
    }
  };

  void processQueue();

  let watcher = null;
  try {
    watcher = fs.watch(queueDir, () => void processQueue());
    watcher.on("error", () => {});
  } catch {
    // Fallback interval handles polling cleanly.
  }

  const pollTimer = setInterval(() => void processQueue(), POLL_INTERVAL_MS);

  const shutdown = () => {
    clearInterval(heartbeatTimer);
    clearInterval(pollTimer);
    try {
      watcher?.close();
    } catch {
      // ignore
    }
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

main();
