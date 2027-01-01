import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";

const repoRoot = path.resolve(import.meta.dirname, "../..");

describe("desktop installers", () => {
  const tempDirs = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it("backs up and merges claude_desktop_config.json safely and supports --uninstall", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hsk-claude-inst-"));
    tempDirs.push(dir);
    const configPath = path.join(dir, "claude_desktop_config.json");
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        mcpServers: { existing: { command: "echo", args: ["keep-me"] } },
        otherKey: true
      })
    );

    const install = spawnSync(
      "node",
      [
        path.join(repoRoot, "claude-desktop", "install-claude-desktop.mjs"),
        "--config-path",
        configPath,
        "--relay-url",
        "wss://relay.example.com/ws"
      ],
      { encoding: "utf8" }
    );
    expect(install.status).toBe(0);

    const entries = fs.readdirSync(dir);
    expect(entries.some((f) => f.startsWith("claude_desktop_config.json.backup-"))).toBe(true);

    const merged = JSON.parse(fs.readFileSync(configPath, "utf8"));
    expect(merged.otherKey).toBe(true);
    expect(merged.mcpServers.existing).toEqual({ command: "echo", args: ["keep-me"] });
    expect(merged.mcpServers["aichat-handshake"].command).toBe(process.execPath);
    expect(merged.mcpServers["aichat-handshake"].args).toContain("claude-desktop");
    expect(merged.mcpServers["aichat-handshake"].args).toContain("wss://relay.example.com/ws");

    const uninstall = spawnSync(
      "node",
      [
        path.join(repoRoot, "claude-desktop", "install-claude-desktop.mjs"),
        "--config-path",
        configPath,
        "--uninstall"
      ],
      { encoding: "utf8" }
    );
    expect(uninstall.status).toBe(0);
    const after = JSON.parse(fs.readFileSync(configPath, "utf8"));
    expect(after.mcpServers["aichat-handshake"]).toBeUndefined();
    expect(after.mcpServers.existing).toEqual({ command: "echo", args: ["keep-me"] });
  });

  it("installs self-contained Antigravity plugin bundle into target dir without __tests__", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hsk-agy-inst-"));
    tempDirs.push(dir);
    const targetDir = path.join(dir, "aichat-handshake");

    const res = spawnSync(
      "node",
      [path.join(repoRoot, "scripts", "install-antigravity-plugin.mjs"), "--target-dir", targetDir],
      { encoding: "utf8" }
    );
    expect(res.status).toBe(0);
    expect(fs.existsSync(path.join(targetDir, "plugin.json"))).toBe(true);
    expect(fs.existsSync(path.join(targetDir, "mcp_config.json"))).toBe(true);
    expect(fs.existsSync(path.join(targetDir, "hooks.json"))).toBe(true);
    expect(fs.existsSync(path.join(targetDir, "skills", "aichat-handshake", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(targetDir, "rules", "AGENTS.md"))).toBe(true);
    expect(fs.existsSync(path.join(targetDir, "dist", "mcp-server.mjs"))).toBe(true);
    expect(fs.existsSync(path.join(targetDir, "dist", "ui", "room.html"))).toBe(true);
    expect(fs.existsSync(path.join(targetDir, "hooks", "__tests__"))).toBe(false);
  });
});
