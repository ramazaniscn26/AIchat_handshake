#!/usr/bin/env node
// Installer that copies the self-contained AIchat_handshake Antigravity plugin
// into ~/.gemini/config/plugins/aichat-handshake (or a custom --target-dir).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const srcPluginDir = path.join(repoRoot, "plugin");

function parseArgs(argv) {
  let targetDir = path.join(os.homedir(), ".gemini", "config", "plugins", "aichat-handshake");
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--target-dir" && argv[i + 1]) {
      targetDir = argv[++i];
    } else if (arg.startsWith("--target-dir=")) {
      targetDir = arg.slice("--target-dir=".length);
    }
  }
  return { targetDir: path.resolve(targetDir) };
}

function main() {
  const { targetDir } = parseArgs(process.argv.slice(2));
  const serverBundle = path.join(srcPluginDir, "dist", "mcp-server.mjs");
  const relayBundle = path.join(srcPluginDir, "dist", "relay-server.mjs");
  const uiBundle = path.join(srcPluginDir, "dist", "ui", "room.html");

  if (!fs.existsSync(serverBundle) || !fs.existsSync(relayBundle) || !fs.existsSync(uiBundle)) {
    throw new Error(
      `Plugin build artifacts missing (${serverBundle}, ${relayBundle}, or ${uiBundle}). Run "npm run build" first.`
    );
  }

  fs.mkdirSync(targetDir, { recursive: true });
  fs.cpSync(srcPluginDir, targetDir, {
    recursive: true,
    force: true,
    filter: (src) => !src.includes(`${path.sep}__tests__`)
  });

  const installedSidecarJson = path.join(targetDir, "sidecars", "dispatcher", "sidecar.json");
  if (fs.existsSync(installedSidecarJson)) {
    const cfg = JSON.parse(fs.readFileSync(installedSidecarJson, "utf8"));
    cfg.command = process.execPath;
    fs.writeFileSync(installedSidecarJson, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  }

  console.log(`Installed Antigravity plugin to: ${targetDir}`);
  console.log(`Files: plugin.json, mcp_config.json, hooks.json, hooks/*.mjs, rules/AGENTS.md, skills/aichat-handshake/SKILL.md, dist/mcp-server.mjs, dist/relay-server.mjs, dist/ui/room.html`);
  console.log(`Next step: Antigravity discovers plugins automatically. Restart the MCP server "aichat-handshake_handshake" from MCP Servers settings if already loaded.`);
}

main();
