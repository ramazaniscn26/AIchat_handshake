import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";

const repoRoot = path.resolve(import.meta.dirname, "../..");
const installer = path.join(repoRoot, "scripts", "install.mjs");

function claudeConfigRelPath() {
  if (process.platform === "darwin") {
    return path.join("Library", "Application Support", "Claude", "claude_desktop_config.json");
  }
  if (process.platform === "win32") {
    return path.join("AppData", "Roaming", "Claude", "claude_desktop_config.json");
  }
  return path.join(".config", "Claude", "claude_desktop_config.json");
}

describe("universal auto-installer (scripts/install.mjs)", () => {
  const tempDirs = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it("auto-detects all 4 hosts in an isolated homeDir, installs cleanly with backups, and uninstalls without data loss", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "hsk-univ-"));
    tempDirs.push(home);

    // Seed all 4 host directories and pre-existing MCP servers.
    fs.mkdirSync(path.join(home, ".gemini", "config"), { recursive: true });
    const claudeCfg = path.join(home, claudeConfigRelPath());
    fs.mkdirSync(path.dirname(claudeCfg), { recursive: true });
    fs.writeFileSync(
      claudeCfg,
      JSON.stringify({ mcpServers: { keepClaude: { command: "echo", args: ["ok"] } } })
    );
    fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
    const cursorMcp = path.join(home, ".cursor", "mcp.json");
    fs.mkdirSync(path.dirname(cursorMcp), { recursive: true });
    fs.writeFileSync(
      cursorMcp,
      JSON.stringify({ mcpServers: { keepCursor: { command: "echo", args: ["ok"] } } })
    );

    const inst = spawnSync(
      "node",
      [installer, "--target=auto", "--home-dir", home, "--skip-build", "--relay-url", "wss://relay.example.com/ws", "--json"],
      { encoding: "utf8" }
    );
    expect(inst.status).toBe(0);
    const report = JSON.parse(inst.stdout);
    expect(report.ok).toBe(true);
    expect(report.targets.sort()).toEqual(["antigravity", "claude-code", "claude-desktop", "cursor"]);

    // Verify Antigravity plugin metadata + logo + bundle.
    const agyPluginDir = path.join(home, ".gemini", "config", "plugins", "aichat-handshake");
    const manifest = JSON.parse(fs.readFileSync(path.join(agyPluginDir, "plugin.json"), "utf8"));
    expect(manifest.displayName).toBe("AIchat_handshake");
    expect(manifest.logo).toBe("assets/logo.svg");
    expect(manifest.suggestedPrompts.length).toBe(3);
    expect(fs.existsSync(path.join(agyPluginDir, "assets", "logo.svg"))).toBe(true);

    // Verify Claude Desktop merged with backup & absolute node path.
    const claudeAfter = JSON.parse(fs.readFileSync(claudeCfg, "utf8"));
    expect(claudeAfter.mcpServers.keepClaude).toEqual({ command: "echo", args: ["ok"] });
    expect(claudeAfter.mcpServers["aichat-handshake"].command).toBe(process.execPath);
    expect(claudeAfter.mcpServers["aichat-handshake"].args).toContain("wss://relay.example.com/ws");
    expect(
      fs.readdirSync(path.dirname(claudeCfg)).some((f) => f.startsWith("claude_desktop_config.json.backup-"))
    ).toBe(true);

    // Verify Claude Code skill & snippet.
    expect(fs.existsSync(path.join(home, ".claude", "skills", "aichat-handshake", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(home, ".claude", "aichat-handshake-mcp.json"))).toBe(true);

    // Verify Cursor merged with backup & skill.
    const cursorAfter = JSON.parse(fs.readFileSync(cursorMcp, "utf8"));
    expect(cursorAfter.mcpServers.keepCursor).toEqual({ command: "echo", args: ["ok"] });
    expect(cursorAfter.mcpServers["aichat-handshake"].command).toBe(process.execPath);
    expect(fs.existsSync(path.join(home, ".cursor", "skills", "aichat-handshake", "SKILL.md"))).toBe(true);

    // Verify clean uninstall preserves existing servers.
    const un = spawnSync(
      "node",
      [installer, "--uninstall", "--target=auto", "--home-dir", home, "--json"],
      { encoding: "utf8" }
    );
    expect(un.status).toBe(0);
    expect(fs.existsSync(agyPluginDir)).toBe(false);
    expect(JSON.parse(fs.readFileSync(claudeCfg, "utf8")).mcpServers["aichat-handshake"]).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(claudeCfg, "utf8")).mcpServers.keepClaude).toEqual({ command: "echo", args: ["ok"] });
    expect(JSON.parse(fs.readFileSync(cursorMcp, "utf8")).mcpServers["aichat-handshake"]).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(cursorMcp, "utf8")).mcpServers.keepCursor).toEqual({ command: "echo", args: ["ok"] });
  });

  it("verifies bundled stdio MCP server via --verify --json", () => {
    const res = spawnSync("node", [installer, "--verify", "--json"], { encoding: "utf8" });
    expect(res.status).toBe(0);
    const report = JSON.parse(res.stdout);
    expect(report.ok).toBe(true);
    expect(report.totalTools).toBe(18);
    expect(report.totalPrompts).toBe(5);
    expect(report.uiMimeType).toBe("text/html;profile=mcp-app");
    expect(report.stderr).toBe("");
  });
});
