#!/usr/bin/env node
// Zero-dependency Antigravity Stop hook: disarms active_remote_turn.json for
// conversationId so the host's next local turn is never stuck locked.
import fs from "node:fs";
import path from "node:path";

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      data += chunk;
    });
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", () => resolve(""));
  });
}

function readJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

async function main() {
  try {
    const dataDir = process.env.PLUGIN_DATA || process.env.AICHAT_HANDSHAKE_DATA_DIR || "";
    const raw = await readStdin();
    if (!dataDir || !raw.trim()) {
      process.stdout.write("{}");
      return;
    }

    const payload = JSON.parse(raw);
    const conversationId = typeof payload.conversationId === "string" ? payload.conversationId : "";
    if (!conversationId) {
      process.stdout.write("{}");
      return;
    }

    const activePath = path.join(dataDir, "active_remote_turn.json");
    if (!fs.existsSync(activePath)) {
      process.stdout.write("{}");
      return;
    }

    const activeData = readJson(activePath, { turns: {} });
    const turn = activeData?.turns?.[conversationId];
    if (turn) {
      const messageId = turn.messageId;
      delete activeData.turns[conversationId];
      atomicWriteJson(activePath, activeData);

      if (typeof messageId === "string" && messageId) {
        const pendingPath = path.join(dataDir, "pending_remote_prompts.json");
        if (fs.existsSync(pendingPath)) {
          const pendingData = readJson(pendingPath, { prompts: {} });
          if (pendingData?.prompts?.[messageId]) {
            pendingData.prompts[messageId].status = "completed";
            atomicWriteJson(pendingPath, pendingData);
          }
        }
      }
    }
  } catch {
    // Stop hook never blocks termination.
  }
  process.stdout.write("{}");
}

void main();
