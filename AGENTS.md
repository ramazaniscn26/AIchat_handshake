# AGENTS.md — AIchat_handshake

When a user points you to this repository and asks to install the skill:

1. Read and follow [AGENT_INSTALL.md](./AGENT_INSTALL.md).
2. Run `node scripts/install.mjs --json` (auto-detects Antigravity Desktop, Claude Desktop, Claude Code, Gemini CLI, OpenAI Codex CLI, Cursor, and Windsurf; builds automatically if `plugin/dist/` is missing).
3. Run `node scripts/install.mjs --verify --json` and confirm `"ok": true`, `"totalTools": 20`, and `"totalPrompts": 6`.
4. Inform the user to restart their desktop client if needed and how to start a relay (`npm run relay`, `npm run relay:share`, or `cd packages/relay && npx wrangler deploy`).

Never weaken security defaults:
- Minimum room password length is `8` characters.
- Remote relay URLs must use `wss://` (`ws://` allowed only on loopback).
- Keep Antigravity remote turns on `safe_chat` (`1 room = 1 conversation`, with per-turn `PreInvocation` / `PreToolUse` / `Stop` locks) unless the user explicitly opts into `approval`.
