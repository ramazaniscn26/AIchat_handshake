#!/usr/bin/env node
// Safe backup + merge installer for Claude Desktop (macOS & Windows).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const serverEntry = path.join(repoRoot, "plugin", "dist", "mcp-server.mjs");

function parseArgs(argv) {
  let configPath = "";
  let relayUrl = "";
  let uninstall = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--config-path" && argv[i + 1]) {
      configPath = argv[++i];
    } else if (arg.startsWith("--config-path=")) {
      configPath = arg.slice("--config-path=".length);
    } else if (arg === "--relay-url" && argv[i + 1]) {
      relayUrl = argv[++i];
    } else if (arg.startsWith("--relay-url=")) {
      relayUrl = arg.slice("--relay-url=".length);
    } else if (arg === "--uninstall") {
      uninstall = true;
    }
  }

  return { configPath, relayUrl, uninstall };
}

function defaultClaudeConfigPath() {
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "Claude", "claude_desktop_config.json");
  }
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    return path.join(appData, "Claude", "claude_desktop_config.json");
  }
  return path.join(os.homedir(), ".config", "Claude", "claude_desktop_config.json");
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const configPath = path.resolve(args.configPath || defaultClaudeConfigPath());
  const configDir = path.dirname(configPath);
  const dataDir = path.join(os.homedir(), ".aichat-handshake", "claude-desktop");

  let config = { mcpServers: {} };
  let backupPath = null;

  if (fs.existsSync(configPath)) {
    const raw = fs.readFileSync(configPath, "utf8");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    backupPath = `${configPath}.backup-${stamp}`;
    fs.copyFileSync(configPath, backupPath);
    config = raw.trim() ? JSON.parse(raw) : { mcpServers: {} };
    if (!config || typeof config !== "object" || Array.isArray(config)) {
      throw new Error(`Existing config at ${configPath} is not a JSON object.`);
    }
  }

  if (!config.mcpServers || typeof config.mcpServers !== "object") {
    config.mcpServers = {};
  }

  if (args.uninstall) {
    delete config.mcpServers["aichat-handshake"];
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", "utf8");
    console.log(`Removed "aichat-handshake" from ${configPath}`);
    if (backupPath) console.log(`Backup saved at: ${backupPath}`);
    console.log("Restart Claude Desktop to apply changes.");
    return;
  }

  if (!fs.existsSync(serverEntry)) {
    throw new Error(
      `Bundled MCP server not found at ${serverEntry}. Run "npm run build" in the repository root first.`
    );
  }

  const serverArgs = [serverEntry, "--data-dir", dataDir, "--client-type", "claude-desktop"];
  if (args.relayUrl) {
    serverArgs.push("--relay-url", args.relayUrl);
  }

  config.mcpServers["aichat-handshake"] = {
    command: process.execPath,
    args: serverArgs
  };

  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", "utf8");

  console.log(`Installed "aichat-handshake" MCP server into ${configPath}`);
  if (backupPath) console.log(`Backup saved at: ${backupPath}`);
  console.log(`Server bundle: ${serverEntry}`);
  console.log(`Next steps:`);
  console.log(`  1. Fully quit and restart Claude Desktop.`);
  console.log(`  2. Paste claude-desktop/SKILL.md into a Claude Project or chat instructions (optional).`);
  console.log(`  3. Ask Claude to join your room code & password and open the Handshake Live Panel.`);
}

main();
