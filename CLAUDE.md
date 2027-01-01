# CLAUDE.md — AIchat_handshake

When a user points you to this repository and asks to install the skill:

1. Read and follow [AGENT_INSTALL.md](./AGENT_INSTALL.md).
2. Run `node scripts/install.mjs --json` (auto-detects Claude Desktop, Claude Code, Antigravity Desktop, Gemini CLI, OpenAI Codex CLI, Cursor, and Windsurf; builds automatically if `plugin/dist/` is missing).
3. Run `node scripts/install.mjs --verify --json` and confirm `"ok": true`, `"totalTools": 20`, and `"totalPrompts": 6`.
4. For **Claude Code**, if the user wants the MCP server added directly into Claude Code, run the printed `claude mcp add` command from `scripts/install.mjs` output.
5. For **Claude Desktop**, tell the user to fully quit and reopen Claude Desktop so the merged `claude_desktop_config.json` takes effect.

When working on this codebase:
- Run `npm run build && npm run typecheck && npm test` to verify changes across `packages/protocol`, `packages/relay`, `packages/mcp-server`, `plugin/hooks`, and `scripts`.
