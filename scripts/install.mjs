#!/usr/bin/env node
// Universal zero-dependency auto-installer & verifier for AIchat_handshake.
// Supports: Antigravity Desktop, Claude Desktop, Claude Code, Cursor, Gemini CLI, Codex CLI, and Windsurf.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const pluginSrcDir = path.join(repoRoot, "plugin");
const skillSrcFile = path.join(repoRoot, "skills", "aichat-handshake", "SKILL.md");
const serverEntry = path.join(pluginSrcDir, "dist", "mcp-server.mjs");
const uiEntry = path.join(pluginSrcDir, "dist", "ui", "room.html");

const ALL_TARGETS = [
  "antigravity",
  "claude-desktop",
  "claude-code",
  "cursor",
  "gemini-cli",
  "codex",
  "windsurf"
];

function parseArgs(argv) {
  let target = "auto";
  let relayUrl = "";
  let homeDir = os.homedir();
  let rebuild = false;
  let skipBuild = false;
  let verify = false;
  let uninstall = false;
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--target" && argv[i + 1]) {
      target = argv[++i];
    } else if (arg.startsWith("--target=")) {
      target = arg.slice("--target=".length);
    } else if (arg === "--relay-url" && argv[i + 1]) {
      relayUrl = argv[++i];
    } else if (arg.startsWith("--relay-url=")) {
      relayUrl = arg.slice("--relay-url=".length);
    } else if (arg === "--home-dir" && argv[i + 1]) {
      homeDir = argv[++i];
    } else if (arg.startsWith("--home-dir=")) {
      homeDir = arg.slice("--home-dir=".length);
    } else if (arg === "--rebuild") {
      rebuild = true;
    } else if (arg === "--skip-build") {
      skipBuild = true;
    } else if (arg === "--verify") {
      verify = true;
    } else if (arg === "--uninstall") {
      uninstall = true;
    } else if (arg === "--json") {
      json = true;
    }
  }

  return {
    target: target.toLowerCase(),
    relayUrl: relayUrl.trim(),
    homeDir: path.resolve(homeDir),
    rebuild,
    skipBuild,
    verify,
    uninstall,
    json
  };
}

function resolveClaudeDesktopConfigPath(homeDir) {
  if (process.platform === "darwin") {
    return path.join(homeDir, "Library", "Application Support", "Claude", "claude_desktop_config.json");
  }
  if (process.platform === "win32") {
    return path.join(homeDir, "AppData", "Roaming", "Claude", "claude_desktop_config.json");
  }
  return path.join(homeDir, ".config", "Claude", "claude_desktop_config.json");
}

function detectTargets(homeDir) {
  const detected = [];
  if (
    fs.existsSync(path.join(homeDir, ".gemini", "config")) ||
    fs.existsSync(path.join(homeDir, ".gemini", "antigravity"))
  ) {
    detected.push("antigravity");
  }
  const claudeDir = path.dirname(resolveClaudeDesktopConfigPath(homeDir));
  if (fs.existsSync(claudeDir)) {
    detected.push("claude-desktop");
  }
  if (fs.existsSync(path.join(homeDir, ".claude"))) {
    detected.push("claude-code");
  }
  if (fs.existsSync(path.join(homeDir, ".cursor"))) {
    detected.push("cursor");
  }
  if (fs.existsSync(path.join(homeDir, ".gemini", "settings.json"))) {
    detected.push("gemini-cli");
  }
  if (fs.existsSync(path.join(homeDir, ".codex"))) {
    detected.push("codex");
  }
  if (fs.existsSync(path.join(homeDir, ".codeium", "windsurf"))) {
    detected.push("windsurf");
  }
  return detected;
}

function ensureBuild({ rebuild, skipBuild, quiet }) {
  const hasArtifacts = fs.existsSync(serverEntry) && fs.existsSync(uiEntry);
  if (skipBuild) {
    if (!hasArtifacts) {
      throw new Error(`Build artifacts missing at ${serverEntry} or ${uiEntry}.`);
    }
    return false;
  }
  if (hasArtifacts && !rebuild) {
    return false;
  }

  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  if (!fs.existsSync(path.join(repoRoot, "node_modules")) || rebuild) {
    if (!quiet) console.log("Installing dependencies (npm install)...");
    const inst = spawnSync(npmCmd, ["install", "--no-audit", "--no-fund"], {
      cwd: repoRoot,
      stdio: quiet ? "pipe" : "inherit"
    });
    if (inst.status !== 0) {
      throw new Error("npm install failed.");
    }
  }
  if (!quiet) console.log("Building packages and SEP-1865 UI (npm run build)...");
  const build = spawnSync(npmCmd, ["run", "build"], {
    cwd: repoRoot,
    stdio: quiet ? "pipe" : "inherit"
  });
  if (build.status !== 0) {
    throw new Error("npm run build failed.");
  }
  return true;
}

function backupAndReadJson(filePath) {
  if (!fs.existsSync(filePath)) {
    return { config: { mcpServers: {} }, backupPath: null };
  }
  const raw = fs.readFileSync(filePath, "utf8");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = `${filePath}.backup-${stamp}`;
  fs.copyFileSync(filePath, backupPath);
  const parsed = raw.trim() ? JSON.parse(raw) : { mcpServers: {} };
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Existing config at ${filePath} is not a JSON object.`);
  }
  if (!parsed.mcpServers || typeof parsed.mcpServers !== "object") {
    parsed.mcpServers = {};
  }
  return { config: parsed, backupPath };
}

function backupAndReadText(filePath) {
  if (!fs.existsSync(filePath)) {
    return { raw: "", backupPath: null };
  }
  const raw = fs.readFileSync(filePath, "utf8");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = `${filePath}.backup-${stamp}`;
  fs.copyFileSync(filePath, backupPath);
  return { raw, backupPath };
}

function stripCodexHandshakeSection(raw) {
  let cleaned = raw.replace(/\r?\n?# BEGIN aichat-handshake[\s\S]*?# END aichat-handshake\r?\n?/g, "\n");
  const lines = cleaned.split(/\r?\n/);
  const kept = [];
  let skipping = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\[mcp_servers\.aichat_handshake\]$/.test(trimmed)) {
      skipping = true;
      continue;
    }
    if (skipping && /^\[/.test(trimmed)) {
      skipping = false;
    }
    if (!skipping) {
      kept.push(line);
    }
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd();
}

function formatCodexHandshakeBlock(args) {
  return [
    "# BEGIN aichat-handshake",
    "[mcp_servers.aichat_handshake]",
    `command = ${JSON.stringify(process.execPath)}`,
    `args = [${args.map((a) => JSON.stringify(a)).join(", ")}]`,
    "# END aichat-handshake"
  ].join("\n");
}

function buildServerArgs(clientType, dataDir, relayUrl) {
  const args = [serverEntry, "--data-dir", dataDir, "--client-type", clientType];
  if (relayUrl) {
    args.push("--relay-url", relayUrl);
  }
  return args;
}

function installAntigravity(homeDir) {
  const targetDir = path.join(homeDir, ".gemini", "config", "plugins", "aichat-handshake");
  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  fs.cpSync(pluginSrcDir, targetDir, {
    recursive: true,
    filter: (src) => !src.includes(`${path.sep}__tests__`)
  });
  const installedSidecarJson = path.join(targetDir, "sidecars", "dispatcher", "sidecar.json");
  if (fs.existsSync(installedSidecarJson)) {
    const cfg = JSON.parse(fs.readFileSync(installedSidecarJson, "utf8"));
    cfg.command = process.execPath;
    fs.writeFileSync(installedSidecarJson, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  }
  return {
    target: "antigravity",
    action: "installed",
    pluginDir: targetDir,
    nextStep: "Restart MCP server 'aichat-handshake_handshake' if already running, then open Handshake from the conversation side pane (+)."
  };
}

function uninstallAntigravity(homeDir) {
  const targetDir = path.join(homeDir, ".gemini", "config", "plugins", "aichat-handshake");
  fs.rmSync(targetDir, { recursive: true, force: true });
  return { target: "antigravity", action: "uninstalled", pluginDir: targetDir };
}

function installClaudeDesktop(homeDir, relayUrl) {
  const configPath = resolveClaudeDesktopConfigPath(homeDir);
  const dataDir = path.join(homeDir, ".aichat-handshake", "claude-desktop");
  const { config, backupPath } = backupAndReadJson(configPath);
  config.mcpServers["aichat-handshake"] = {
    command: process.execPath,
    args: buildServerArgs("claude-desktop", dataDir, relayUrl)
  };
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", "utf8");
  return {
    target: "claude-desktop",
    action: "installed",
    configPath,
    backupPath,
    nextStep: "Fully quit and reopen Claude Desktop to activate aichat-handshake."
  };
}

function uninstallClaudeDesktop(homeDir) {
  const configPath = resolveClaudeDesktopConfigPath(homeDir);
  if (!fs.existsSync(configPath)) {
    return { target: "claude-desktop", action: "skipped", configPath };
  }
  const { config, backupPath } = backupAndReadJson(configPath);
  delete config.mcpServers["aichat-handshake"];
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", "utf8");
  return { target: "claude-desktop", action: "uninstalled", configPath, backupPath };
}

function installClaudeCode(homeDir, relayUrl) {
  const skillDestDir = path.join(homeDir, ".claude", "skills", "aichat-handshake");
  const skillDest = path.join(skillDestDir, "SKILL.md");
  fs.mkdirSync(skillDestDir, { recursive: true });
  fs.copyFileSync(skillSrcFile, skillDest);

  const dataDir = path.join(homeDir, ".aichat-handshake", "claude-code");
  const args = buildServerArgs("claude-code", dataDir, relayUrl);
  const snippetPath = path.join(homeDir, ".claude", "aichat-handshake-mcp.json");
  fs.writeFileSync(
    snippetPath,
    JSON.stringify(
      { mcpServers: { "aichat-handshake": { command: process.execPath, args } } },
      null,
      2
    ) + "\n",
    "utf8"
  );
  const mcpAddCommand = `claude mcp add aichat-handshake -- ${JSON.stringify(process.execPath)} ${args.map((a) => JSON.stringify(a)).join(" ")}`;
  return {
    target: "claude-code",
    action: "installed",
    skillPath: skillDest,
    mcpSnippetPath: snippetPath,
    mcpAddCommand,
    nextStep: `Run to register MCP in Claude Code: ${mcpAddCommand}`
  };
}

function uninstallClaudeCode(homeDir) {
  const skillDestDir = path.join(homeDir, ".claude", "skills", "aichat-handshake");
  const snippetPath = path.join(homeDir, ".claude", "aichat-handshake-mcp.json");
  fs.rmSync(skillDestDir, { recursive: true, force: true });
  fs.rmSync(snippetPath, { force: true });
  return { target: "claude-code", action: "uninstalled", skillPath: skillDestDir };
}

function installCursor(homeDir, relayUrl) {
  const mcpPath = path.join(homeDir, ".cursor", "mcp.json");
  const dataDir = path.join(homeDir, ".aichat-handshake", "cursor");
  const { config, backupPath } = backupAndReadJson(mcpPath);
  config.mcpServers["aichat-handshake"] = {
    command: process.execPath,
    args: buildServerArgs("cursor", dataDir, relayUrl)
  };
  fs.mkdirSync(path.dirname(mcpPath), { recursive: true });
  fs.writeFileSync(mcpPath, JSON.stringify(config, null, 2) + "\n", "utf8");

  const skillDestDir = path.join(homeDir, ".cursor", "skills", "aichat-handshake");
  const skillDest = path.join(skillDestDir, "SKILL.md");
  fs.mkdirSync(skillDestDir, { recursive: true });
  fs.copyFileSync(skillSrcFile, skillDest);

  return {
    target: "cursor",
    action: "installed",
    mcpConfigPath: mcpPath,
    backupPath,
    skillPath: skillDest,
    nextStep: "Reload Cursor MCP servers to activate aichat-handshake."
  };
}

function uninstallCursor(homeDir) {
  const mcpPath = path.join(homeDir, ".cursor", "mcp.json");
  const skillDestDir = path.join(homeDir, ".cursor", "skills", "aichat-handshake");
  let backupPath = null;
  if (fs.existsSync(mcpPath)) {
    const res = backupAndReadJson(mcpPath);
    backupPath = res.backupPath;
    delete res.config.mcpServers["aichat-handshake"];
    fs.writeFileSync(mcpPath, JSON.stringify(res.config, null, 2) + "\n", "utf8");
  }
  fs.rmSync(skillDestDir, { recursive: true, force: true });
  return { target: "cursor", action: "uninstalled", mcpConfigPath: mcpPath, backupPath };
}

function installGeminiCli(homeDir, relayUrl) {
  const mcpPath = path.join(homeDir, ".gemini", "settings.json");
  const dataDir = path.join(homeDir, ".aichat-handshake", "gemini-cli");
  const { config, backupPath } = backupAndReadJson(mcpPath);
  config.mcpServers["aichat-handshake"] = {
    command: process.execPath,
    args: buildServerArgs("gemini-cli", dataDir, relayUrl)
  };
  fs.mkdirSync(path.dirname(mcpPath), { recursive: true });
  fs.writeFileSync(mcpPath, JSON.stringify(config, null, 2) + "\n", "utf8");

  const skillDestDir = path.join(homeDir, ".gemini", "skills", "aichat-handshake");
  const skillDest = path.join(skillDestDir, "SKILL.md");
  fs.mkdirSync(skillDestDir, { recursive: true });
  fs.copyFileSync(skillSrcFile, skillDest);

  return {
    target: "gemini-cli",
    action: "installed",
    mcpConfigPath: mcpPath,
    backupPath,
    skillPath: skillDest,
    nextStep: "Restart Gemini CLI (or run /mcp refresh) to activate aichat-handshake."
  };
}

function uninstallGeminiCli(homeDir) {
  const mcpPath = path.join(homeDir, ".gemini", "settings.json");
  const skillDestDir = path.join(homeDir, ".gemini", "skills", "aichat-handshake");
  let backupPath = null;
  if (fs.existsSync(mcpPath)) {
    const res = backupAndReadJson(mcpPath);
    backupPath = res.backupPath;
    delete res.config.mcpServers["aichat-handshake"];
    fs.writeFileSync(mcpPath, JSON.stringify(res.config, null, 2) + "\n", "utf8");
  }
  fs.rmSync(skillDestDir, { recursive: true, force: true });
  return { target: "gemini-cli", action: "uninstalled", mcpConfigPath: mcpPath, backupPath };
}

function installCodex(homeDir, relayUrl) {
  const configPath = path.join(homeDir, ".codex", "config.toml");
  const dataDir = path.join(homeDir, ".aichat-handshake", "codex");
  const { raw, backupPath } = backupAndReadText(configPath);
  const existing = stripCodexHandshakeSection(raw);
  const block = formatCodexHandshakeBlock(buildServerArgs("codex", dataDir, relayUrl));
  const nextContent = existing ? `${existing}\n\n${block}\n` : `${block}\n`;
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, nextContent, "utf8");

  const skillDestDir = path.join(homeDir, ".codex", "skills", "aichat-handshake");
  const skillDest = path.join(skillDestDir, "SKILL.md");
  fs.mkdirSync(skillDestDir, { recursive: true });
  fs.copyFileSync(skillSrcFile, skillDest);

  return {
    target: "codex",
    action: "installed",
    configPath,
    backupPath,
    skillPath: skillDest,
    nextStep: "Restart OpenAI Codex CLI to load the aichat_handshake MCP server."
  };
}

function uninstallCodex(homeDir) {
  const configPath = path.join(homeDir, ".codex", "config.toml");
  const skillDestDir = path.join(homeDir, ".codex", "skills", "aichat-handshake");
  let backupPath = null;
  if (fs.existsSync(configPath)) {
    const res = backupAndReadText(configPath);
    backupPath = res.backupPath;
    const cleaned = stripCodexHandshakeSection(res.raw);
    fs.writeFileSync(configPath, cleaned ? `${cleaned}\n` : "", "utf8");
  }
  fs.rmSync(skillDestDir, { recursive: true, force: true });
  return { target: "codex", action: "uninstalled", configPath, backupPath };
}

function installWindsurf(homeDir, relayUrl) {
  const mcpPath = path.join(homeDir, ".codeium", "windsurf", "mcp_config.json");
  const dataDir = path.join(homeDir, ".aichat-handshake", "windsurf");
  const { config, backupPath } = backupAndReadJson(mcpPath);
  config.mcpServers["aichat-handshake"] = {
    command: process.execPath,
    args: buildServerArgs("windsurf", dataDir, relayUrl)
  };
  fs.mkdirSync(path.dirname(mcpPath), { recursive: true });
  fs.writeFileSync(mcpPath, JSON.stringify(config, null, 2) + "\n", "utf8");

  const skillDestDir = path.join(homeDir, ".codeium", "windsurf", "skills", "aichat-handshake");
  const skillDest = path.join(skillDestDir, "SKILL.md");
  fs.mkdirSync(skillDestDir, { recursive: true });
  fs.copyFileSync(skillSrcFile, skillDest);

  return {
    target: "windsurf",
    action: "installed",
    mcpConfigPath: mcpPath,
    backupPath,
    skillPath: skillDest,
    nextStep: "Reload Windsurf MCP servers to activate aichat-handshake."
  };
}

function uninstallWindsurf(homeDir) {
  const mcpPath = path.join(homeDir, ".codeium", "windsurf", "mcp_config.json");
  const skillDestDir = path.join(homeDir, ".codeium", "windsurf", "skills", "aichat-handshake");
  let backupPath = null;
  if (fs.existsSync(mcpPath)) {
    const res = backupAndReadJson(mcpPath);
    backupPath = res.backupPath;
    delete res.config.mcpServers["aichat-handshake"];
    fs.writeFileSync(mcpPath, JSON.stringify(res.config, null, 2) + "\n", "utf8");
  }
  fs.rmSync(skillDestDir, { recursive: true, force: true });
  return { target: "windsurf", action: "uninstalled", mcpConfigPath: mcpPath, backupPath };
}

async function runVerify() {
  if (!fs.existsSync(serverEntry) || !fs.existsSync(uiEntry)) {
    return { ok: false, error: `Missing build artifacts (${serverEntry} or ${uiEntry}).` };
  }
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "hsk-verify-"));
  const child = spawn(process.execPath, [serverEntry, "--data-dir", tmpData, "--client-type", "verify"], {
    stdio: ["pipe", "pipe", "pipe"]
  });

  let stderr = "";
  let buf = "";
  const responses = new Map();
  child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
  child.stdout.on("data", (d) => {
    buf += d.toString("utf8");
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id !== undefined) responses.set(msg.id, msg);
      } catch {
        // ignore non-JSON lines
      }
    }
  });

  const send = (obj) => child.stdin.write(JSON.stringify(obj) + "\n");
  const waitId = async (id, timeoutMs = 5000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (responses.has(id)) return responses.get(id);
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`Timed out waiting for MCP response id=${id}`);
  };

  try {
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "verify", version: "1.0.0" } }
    });
    const init = await waitId(1);
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const toolsRes = await waitId(2);
    send({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "ui://aichat-handshake/room.html" } });
    const resRead = await waitId(3);
    send({ jsonrpc: "2.0", id: 4, method: "prompts/list" });
    const promptsRes = await waitId(4);

    const tools = toolsRes?.result?.tools ?? [];
    const prompts = promptsRes?.result?.prompts ?? [];
    const modelVisible = tools.filter((t) => !t._meta?.ui?.visibility || t._meta.ui.visibility.includes("model")).length;
    const appOnly = tools.filter((t) => Array.isArray(t._meta?.ui?.visibility) && t._meta.ui.visibility.length === 1 && t._meta.ui.visibility[0] === "app").length;
    const uiContent = resRead?.result?.contents?.[0];
    const uiBytes = uiContent?.text ? Buffer.byteLength(uiContent.text, "utf8") : 0;

    const ok =
      Boolean(init?.result?.serverInfo?.name === "aichat-handshake") &&
      tools.length >= 20 &&
      prompts.length >= 6 &&
      uiContent?.mimeType === "text/html;profile=mcp-app" &&
      uiBytes > 1000 &&
      stderr.trim() === "";

    return {
      ok,
      serverInfo: init?.result?.serverInfo ?? null,
      totalTools: tools.length,
      modelVisibleCount: modelVisible,
      appOnlyCount: appOnly,
      totalPrompts: prompts.length,
      prompts: prompts.map((p) => p.name),
      uiMimeType: uiContent?.mimeType ?? null,
      uiBytes,
      stderr: stderr.trim()
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      stderr: stderr.trim()
    };
  } finally {
    child.kill("SIGTERM");
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.verify) {
    const report = await runVerify();
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else if (report.ok) {
      console.log(`Verification PASSED: ${report.totalTools} tools (${report.modelVisibleCount} model, ${report.appOnlyCount} app-only), ${report.totalPrompts} commands (${report.prompts.join(", ")}), UI ${report.uiMimeType} (${(report.uiBytes / 1024).toFixed(1)} KB).`);
    } else {
      console.error("Verification FAILED:", report);
    }
    process.exit(report.ok ? 0 : 1);
  }

  let targets;
  if (args.target === "all") {
    targets = [...ALL_TARGETS];
  } else if (args.target === "auto") {
    targets = detectTargets(args.homeDir);
  } else if (ALL_TARGETS.includes(args.target)) {
    targets = [args.target];
  } else {
    throw new Error(`Unknown --target "${args.target}". Use auto, all, ${ALL_TARGETS.join(", ")}.`);
  }

  if (targets.length === 0) {
    const msg =
      "No supported AI desktop clients auto-detected under home directory. Pass --target=antigravity|claude-desktop|claude-code|cursor|gemini-cli|codex|windsurf|all.";
    if (args.json) {
      console.log(JSON.stringify({ ok: false, detected: [], message: msg }, null, 2));
    } else {
      console.log(msg);
    }
    process.exit(1);
  }

  if (!args.uninstall) {
    ensureBuild({ rebuild: args.rebuild, skipBuild: args.skipBuild, quiet: args.json });
  }

  const results = [];
  for (const t of targets) {
    if (args.uninstall) {
      if (t === "antigravity") results.push(uninstallAntigravity(args.homeDir));
      else if (t === "claude-desktop") results.push(uninstallClaudeDesktop(args.homeDir));
      else if (t === "claude-code") results.push(uninstallClaudeCode(args.homeDir));
      else if (t === "cursor") results.push(uninstallCursor(args.homeDir));
      else if (t === "gemini-cli") results.push(uninstallGeminiCli(args.homeDir));
      else if (t === "codex") results.push(uninstallCodex(args.homeDir));
      else if (t === "windsurf") results.push(uninstallWindsurf(args.homeDir));
    } else {
      if (t === "antigravity") results.push(installAntigravity(args.homeDir));
      else if (t === "claude-desktop") results.push(installClaudeDesktop(args.homeDir, args.relayUrl));
      else if (t === "claude-code") results.push(installClaudeCode(args.homeDir, args.relayUrl));
      else if (t === "cursor") results.push(installCursor(args.homeDir, args.relayUrl));
      else if (t === "gemini-cli") results.push(installGeminiCli(args.homeDir, args.relayUrl));
      else if (t === "codex") results.push(installCodex(args.homeDir, args.relayUrl));
      else if (t === "windsurf") results.push(installWindsurf(args.homeDir, args.relayUrl));
    }
  }

  if (args.json) {
    console.log(JSON.stringify({ ok: true, mode: args.uninstall ? "uninstall" : "install", targets, results }, null, 2));
    return;
  }

  console.log(`\nAIchat_handshake ${args.uninstall ? "uninstall" : "install"} complete (${targets.join(", ")}):`);
  for (const r of results) {
    console.log(`  - [${r.target}] ${r.action}`);
    if (r.backupPath) console.log(`    backup: ${r.backupPath}`);
    if (r.nextStep) console.log(`    next: ${r.nextStep}`);
  }
  if (!args.uninstall) {
    console.log(`\nNext steps:`);
    console.log(`  1. Verify: node scripts/install.mjs --verify`);
    console.log(`  2. Relay (same machine): npm run relay`);
    console.log(`  3. Relay (share over internet): npm run relay:share`);
    console.log(`  4. Permanent relay (Cloudflare Workers): cd packages/relay && npx wrangler deploy`);
  }
}

main().catch((err) => {
  console.error("[aichat-handshake installer]", err instanceof Error ? err.message : err);
  process.exit(1);
});
