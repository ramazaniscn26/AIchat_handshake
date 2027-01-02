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

  it("auto-detects all 7 hosts in an isolated homeDir, installs idempotently with backups, and uninstalls without data loss", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "hsk-univ-"));
    tempDirs.push(home);

    // Seed all 7 host directories and pre-existing MCP configs.
    fs.mkdirSync(path.join(home, ".gemini", "config"), { recursive: true });
    const geminiSettings = path.join(home, ".gemini", "settings.json");
    fs.writeFileSync(
      geminiSettings,
      JSON.stringify({ mcpServers: { keepGemini: { command: "echo", args: ["ok"] } } })
    );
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
    const codexToml = path.join(home, ".codex", "config.toml");
    fs.mkdirSync(path.dirname(codexToml), { recursive: true });
    fs.writeFileSync(
      codexToml,
      'model = "gpt-5"\n\n[mcp_servers.keep_codex]\ncommand = "echo"\nargs = ["ok"]\n'
    );
    const windsurfMcp = path.join(home, ".codeium", "windsurf", "mcp_config.json");
    fs.mkdirSync(path.dirname(windsurfMcp), { recursive: true });
    fs.writeFileSync(
      windsurfMcp,
      JSON.stringify({ mcpServers: { keepWindsurf: { command: "echo", args: ["ok"] } } })
    );

    const instArgs = [
      installer,
      "--target=auto",
      "--home-dir",
      home,
      "--skip-build",
      "--relay-url",
      "wss://relay.example.com/ws",
      "--json"
    ];
    const inst = spawnSync("node", instArgs, { encoding: "utf8" });
    expect(inst.status).toBe(0);
    const report = JSON.parse(inst.stdout);
    expect(report.ok).toBe(true);
    expect(report.targets.sort()).toEqual([
      "antigravity",
      "claude-code",
      "claude-desktop",
      "codex",
      "cursor",
      "gemini-cli",
      "windsurf"
    ]);

    // Verify Antigravity plugin metadata + logo + bundle.
    const agyPluginDir = path.join(home, ".gemini", "config", "plugins", "aichat-handshake");
    const manifest = JSON.parse(fs.readFileSync(path.join(agyPluginDir, "plugin.json"), "utf8"));
    expect(manifest.displayName).toBe("AIchat_handshake");
    expect(manifest.logo).toBe("assets/logo.svg");
    expect(manifest.suggestedPrompts.length).toBe(3);
    expect(fs.existsSync(path.join(agyPluginDir, "assets", "logo.svg"))).toBe(true);
    expect(fs.existsSync(path.join(agyPluginDir, "sidecars", "dispatcher", "sidecar.json"))).toBe(true);
    expect(fs.existsSync(path.join(agyPluginDir, "sidecars", "dispatcher", "dispatcher.mjs"))).toBe(true);
    const installedSidecar = JSON.parse(
      fs.readFileSync(path.join(agyPluginDir, "sidecars", "dispatcher", "sidecar.json"), "utf8")
    );
    expect(installedSidecar.command).toBe(process.execPath);

    // Verify Gemini CLI merged with backup & skill.
    const geminiAfter = JSON.parse(fs.readFileSync(geminiSettings, "utf8"));
    expect(geminiAfter.mcpServers.keepGemini).toEqual({ command: "echo", args: ["ok"] });
    expect(geminiAfter.mcpServers["aichat-handshake"].command).toBe(process.execPath);
    expect(geminiAfter.mcpServers["aichat-handshake"].args).toContain("wss://relay.example.com/ws");
    expect(fs.existsSync(path.join(home, ".gemini", "skills", "aichat-handshake", "SKILL.md"))).toBe(true);
    expect(fs.readdirSync(path.dirname(geminiSettings)).some((f) => f.startsWith("settings.json.backup-"))).toBe(true);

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
    expect(fs.readdirSync(path.dirname(cursorMcp)).some((f) => f.startsWith("mcp.json.backup-"))).toBe(true);

    // Verify Codex TOML preserved top-level keys, existing server, appended block, backup & skill.
    const codexAfter = fs.readFileSync(codexToml, "utf8");
    expect(codexAfter).toMatch(/^model = "gpt-5"/m);
    expect(codexAfter).toContain("[mcp_servers.keep_codex]");
    expect(codexAfter).toContain("[mcp_servers.aichat_handshake]");
    expect(codexAfter).toContain(JSON.stringify(process.execPath));
    expect(codexAfter).toContain("wss://relay.example.com/ws");
    expect(codexAfter.indexOf('model = "gpt-5"')).toBeLessThan(codexAfter.indexOf("[mcp_servers.aichat_handshake]"));
    expect(fs.existsSync(path.join(home, ".codex", "skills", "aichat-handshake", "SKILL.md"))).toBe(true);
    expect(fs.readdirSync(path.dirname(codexToml)).some((f) => f.startsWith("config.toml.backup-"))).toBe(true);

    // Verify Windsurf merged with backup & skill.
    const windsurfAfter = JSON.parse(fs.readFileSync(windsurfMcp, "utf8"));
    expect(windsurfAfter.mcpServers.keepWindsurf).toEqual({ command: "echo", args: ["ok"] });
    expect(windsurfAfter.mcpServers["aichat-handshake"].command).toBe(process.execPath);
    expect(fs.existsSync(path.join(home, ".codeium", "windsurf", "skills", "aichat-handshake", "SKILL.md"))).toBe(true);
    expect(fs.readdirSync(path.dirname(windsurfMcp)).some((f) => f.startsWith("mcp_config.json.backup-"))).toBe(true);

    // Re-run install to verify Codex TOML idempotency (exactly one block).
    const inst2 = spawnSync("node", instArgs, { encoding: "utf8" });
    expect(inst2.status).toBe(0);
    const codexReinstall = fs.readFileSync(codexToml, "utf8");
    expect(codexReinstall.match(/\[mcp_servers\.aichat_handshake\]/g)?.length).toBe(1);

    // Verify clean uninstall preserves existing servers and top-level TOML keys.
    const un = spawnSync(
      "node",
      [installer, "--uninstall", "--target=auto", "--home-dir", home, "--json"],
      { encoding: "utf8" }
    );
    expect(un.status).toBe(0);
    expect(fs.existsSync(agyPluginDir)).toBe(false);
    expect(JSON.parse(fs.readFileSync(geminiSettings, "utf8")).mcpServers["aichat-handshake"]).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(geminiSettings, "utf8")).mcpServers.keepGemini).toEqual({ command: "echo", args: ["ok"] });
    expect(fs.existsSync(path.join(home, ".gemini", "skills", "aichat-handshake"))).toBe(false);
    expect(JSON.parse(fs.readFileSync(claudeCfg, "utf8")).mcpServers["aichat-handshake"]).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(claudeCfg, "utf8")).mcpServers.keepClaude).toEqual({ command: "echo", args: ["ok"] });
    expect(JSON.parse(fs.readFileSync(cursorMcp, "utf8")).mcpServers["aichat-handshake"]).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(cursorMcp, "utf8")).mcpServers.keepCursor).toEqual({ command: "echo", args: ["ok"] });
    const codexUninstalled = fs.readFileSync(codexToml, "utf8");
    expect(codexUninstalled).not.toContain("[mcp_servers.aichat_handshake]");
    expect(codexUninstalled).toMatch(/^model = "gpt-5"/m);
    expect(codexUninstalled).toContain("[mcp_servers.keep_codex]");
    expect(fs.existsSync(path.join(home, ".codex", "skills", "aichat-handshake"))).toBe(false);
    expect(JSON.parse(fs.readFileSync(windsurfMcp, "utf8")).mcpServers["aichat-handshake"]).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(windsurfMcp, "utf8")).mcpServers.keepWindsurf).toEqual({ command: "echo", args: ["ok"] });
    expect(fs.existsSync(path.join(home, ".codeium", "windsurf", "skills", "aichat-handshake"))).toBe(false);
  });

  it("does not collide between Antigravity and Gemini CLI under ~/.gemini", () => {
    const agyOnly = fs.mkdtempSync(path.join(os.tmpdir(), "hsk-agy-only-"));
    const geminiOnly = fs.mkdtempSync(path.join(os.tmpdir(), "hsk-gem-only-"));
    tempDirs.push(agyOnly, geminiOnly);

    fs.mkdirSync(path.join(agyOnly, ".gemini", "config"), { recursive: true });
    const r1 = spawnSync(
      "node",
      [installer, "--target=auto", "--home-dir", agyOnly, "--skip-build", "--json"],
      { encoding: "utf8" }
    );
    expect(r1.status).toBe(0);
    expect(JSON.parse(r1.stdout).targets).toEqual(["antigravity"]);

    fs.mkdirSync(path.join(geminiOnly, ".gemini"), { recursive: true });
    fs.writeFileSync(path.join(geminiOnly, ".gemini", "settings.json"), JSON.stringify({ mcpServers: {} }));
    const r2 = spawnSync(
      "node",
      [installer, "--target=auto", "--home-dir", geminiOnly, "--skip-build", "--json"],
      { encoding: "utf8" }
    );
    expect(r2.status).toBe(0);
    expect(JSON.parse(r2.stdout).targets).toEqual(["gemini-cli"]);
  });

  it("verifies bundled stdio MCP server via --verify --json", () => {
    const res = spawnSync("node", [installer, "--verify", "--json"], { encoding: "utf8" });
    expect(res.status).toBe(0);
    const report = JSON.parse(res.stdout);
    expect(report.ok).toBe(true);
    expect(report.totalTools).toBe(24);
    expect(report.totalPrompts).toBe(6);
    expect(report.uiMimeType).toBe("text/html;profile=mcp-app");
    expect(report.stderr).toBe("");
  });
});
