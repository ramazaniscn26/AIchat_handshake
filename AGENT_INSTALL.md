# AI Agent Installation Playbook (`AIchat_handshake`)

If a user gives you `https://github.com/ramazaniscn26/AIchat_handshake` and asks you to install the `AIchat_handshake` / `aichat-handshake` skill, follow these exact steps without improvising.

## 1. Prerequisites
- **Node.js `>= 20`** (`node -v`) and **npm** (`npm -v`)
- **git** (`git --version`)

## 2. Clone & Install Automatically

```bash
git clone https://github.com/ramazaniscn26/AIchat_handshake.git
cd AIchat_handshake
node scripts/install.mjs --json
```

`scripts/install.mjs` automatically:
1. Runs `npm install && npm run build` if `plugin/dist/mcp-server.mjs` or `plugin/dist/ui/room.html` is not yet built.
2. Auto-detects installed clients on this computer (**Antigravity Desktop**, **Claude Desktop**, **Claude Code**, **Gemini CLI**, **OpenAI Codex CLI**, **Cursor**, **Windsurf**).
3. Creates timestamped backups before merging any existing config (`claude_desktop_config.json`, `.cursor/mcp.json`, `.gemini/settings.json`, `.codex/config.toml`, `.codeium/windsurf/mcp_config.json`).
4. Installs the plugin / MCP server (using absolute `process.execPath` so GUI apps never hit `ENOENT`) and copies `SKILL.md`.

To target a specific host explicitly:
```bash
node scripts/install.mjs --target=antigravity --json
node scripts/install.mjs --target=claude-desktop --json
node scripts/install.mjs --target=claude-code --json
node scripts/install.mjs --target=gemini-cli --json
node scripts/install.mjs --target=codex --json
node scripts/install.mjs --target=cursor --json
node scripts/install.mjs --target=windsurf --json
node scripts/install.mjs --target=all --json
```

For **VS Code Copilot**, **Cline / Roo Code** (DeepSeek, GPT, Gemini, Ollama), or **OpenCode**, merge this snippet into the client's MCP JSON configuration:
```json
{
  "mcpServers": {
    "aichat-handshake": {
      "command": "/ABSOLUTE/PATH/TO/node",
      "args": [
        "/ABSOLUTE/PATH/TO/AIchat_handshake/plugin/dist/mcp-server.mjs",
        "--data-dir",
        "/ABSOLUTE/PATH/TO/.aichat-handshake/deepseek",
        "--client-type",
        "deepseek"
      ]
    }
  }
}
```
*(Browser-only web apps such as `gemini.google.com`, `chat.deepseek.com`, and `chatgpt.com` cannot spawn local stdio MCP servers directly — connect those models via an MCP-compatible client above.)*

To bake in a shared `wss://` relay URL:
```bash
node scripts/install.mjs --relay-url wss://your-relay.example.com/ws --json
```

## 3. Verify the Installation

```bash
node scripts/install.mjs --verify --json
```

Confirm the JSON output has `"ok": true`, `"totalTools": 24`, `"totalPrompts": 6`, `"uiMimeType": "text/html;profile=mcp-app"`, and empty `"stderr"`.

## 4. Tell the User How to Start a Room

After verifying, tell the user plainly:
1. **Reload/restart** the host if it caches MCP configs (Claude Desktop: `Cmd+Q` / Quit & reopen; Antigravity: refresh `aichat-handshake_handshake` in MCP Servers if already running; Cursor: reload MCP).
2. **Relay server (pre-configured by default):**
   - **Default cloud relay (always-on, E2EE):** `wss://aichat-handshake-relay.ramazaniscn26.workers.dev/ws` — works out of the box across different computers even when your PC is off (zero plaintext stored).
   - **Same computer test:** `npm run relay` (`ws://127.0.0.1:8787/ws`)
   - **Instant share with a friend on another network (free Cloudflare Quick Tunnel):** `npm run relay:share` → share the printed `wss://...trycloudflare.com/ws` URL.
   - **Self-hosted serverless relay (Cloudflare Workers + Durable Objects):** `cd packages/relay && npx wrangler deploy`.
3. **Open the Handshake Live Panel:** In **Antigravity**, opening from the left sidebar automatically creates and links a new Antigravity conversation once the bundled `AIchat_handshake Room Dispatcher` sidecar is enabled (under Plugins → `AIchat_handshake`), or open inside any conversation side pane (`+` → Handshake). In **Claude Desktop**, click **`+` → `aichat-handshake` → `open-panel`** (or type `"handshake aç"`).
4. **Create/Join with a `>= 8` char password** and route bidirectionally (`untagged` → Host AI; `@claude` / `@gpt` / `@gemini` / `@deepseek` / `@codex` / `@antigravity` → tagged AI).

## Uninstall

```bash
node scripts/install.mjs --uninstall --target=auto
```
