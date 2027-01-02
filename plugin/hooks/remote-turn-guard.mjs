#!/usr/bin/env node
// Zero-dependency Antigravity PreToolUse hook: enforces strict 3-tool allowlist
// in safe_chat mode (default) and force_ask in approval mode during armed remote turns.
import fs from "node:fs";
import path from "node:path";

const ALLOWED_TOOL_NAMES = new Set([
  "handshake_begin_remote_turn",
  "handshake_publish_reply",
  "handshake_room_status",
  "handshake_get_attachment"
]);

const ALLOWED_SERVER_NAMES = new Set([
  "aichat-handshake_handshake",
  "aichat_handshake_handshake",
  "handshake"
]);

const DIRECT_ALLOW_RE =
  /^(mcp_)?(aichat[-_]handshake_)?(handshake_)?handshake_(begin_remote_turn|publish_reply|room_status|get_attachment)$/;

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

function emit(obj) {
  process.stdout.write(JSON.stringify(obj));
}

function isAllowedToolCall(toolCall) {
  if (!toolCall || typeof toolCall !== "object") return false;
  const name = typeof toolCall.name === "string" ? toolCall.name : "";
  if (name === "call_mcp_tool") {
    const args = toolCall.args;
    const serverName = typeof args?.ServerName === "string" ? args.ServerName : "";
    const toolName = typeof args?.ToolName === "string" ? args.ToolName : "";
    return ALLOWED_SERVER_NAMES.has(serverName) && ALLOWED_TOOL_NAMES.has(toolName);
  }
  return DIRECT_ALLOW_RE.test(name);
}

async function main() {
  const dataDir = process.env.PLUGIN_DATA || process.env.AICHAT_HANDSHAKE_DATA_DIR || "";
  if (!dataDir) {
    emit({ decision: "allow" });
    return;
  }

  const activePath = path.join(dataDir, "active_remote_turn.json");
  if (!fs.existsSync(activePath)) {
    emit({ decision: "allow" });
    return;
  }

  // Fail closed when active_remote_turn.json exists but is corrupt/unreadable.
  let activeData;
  try {
    activeData = JSON.parse(fs.readFileSync(activePath, "utf8"));
  } catch {
    emit({
      decision: "deny",
      reason: "AIchat_handshake lock state file is unreadable; blocking tool call for safety."
    });
    return;
  }

  let payload;
  try {
    const raw = await readStdin();
    payload = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    emit({
      decision: "deny",
      reason: "AIchat_handshake hook received malformed payload while lock file exists."
    });
    return;
  }

  const conversationId = typeof payload.conversationId === "string" ? payload.conversationId : "";
  const turn = conversationId ? activeData?.turns?.[conversationId] : undefined;
  if (!turn) {
    emit({ decision: "allow" });
    return;
  }

  if (isAllowedToolCall(payload.toolCall)) {
    emit({ decision: "allow" });
    return;
  }

  const sender = typeof turn.senderHandle === "string" ? turn.senderHandle : "remote";
  if (turn.securityMode === "approval") {
    emit({
      decision: "force_ask",
      reason: `AIchat_handshake remote turn from @${sender} requests tool execution. Explicit approval required.`
    });
    return;
  }

  emit({
    decision: "deny",
    reason: `AIchat_handshake safe_chat mode blocks this tool during remote turns from @${sender}.`
  });
}

void main();
