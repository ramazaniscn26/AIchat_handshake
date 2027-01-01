#!/usr/bin/env node
// Starts the local E2EE Relay with TRUST_PROXY=true and exposes it over an
// encrypted wss:// URL via a free Cloudflare Quick Tunnel (cloudflared).
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const relayEntry = path.join(repoRoot, "packages", "relay", "dist", "node-server.js");
const port = process.env.PORT || "8787";

if (!fs.existsSync(relayEntry)) {
  console.error(`Relay build missing at ${relayEntry}. Run "npm run build" first.`);
  process.exit(1);
}

const cfCheck = spawnSync("cloudflared", ["--version"], { encoding: "utf8" });
if (cfCheck.status !== 0) {
  console.error("cloudflared is not installed.");
  console.error("");
  console.error("Install it in one command:");
  console.error("  macOS:   brew install cloudflared");
  console.error("  Windows: winget install Cloudflare.cloudflared");
  console.error("  Linux:   https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/");
  console.error("");
  console.error("Or deploy a permanent free serverless Relay on Cloudflare Workers:");
  console.error("  cd packages/relay && npx wrangler deploy");
  process.exit(1);
}

const relay = spawn(process.execPath, [relayEntry], {
  env: { ...process.env, HOST: "127.0.0.1", PORT: port, TRUST_PROXY: "true" },
  stdio: ["ignore", "pipe", "pipe"]
});

relay.stdout.on("data", (d) => process.stdout.write(d));
relay.stderr.on("data", (d) => process.stderr.write(d));

const tunnel = spawn("cloudflared", ["tunnel", "--url", `http://127.0.0.1:${port}`], {
  stdio: ["ignore", "pipe", "pipe"]
});

let printedBanner = false;
const checkUrl = (chunk) => {
  const text = chunk.toString("utf8");
  const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
  if (match && !printedBanner) {
    printedBanner = true;
    const wssUrl = `${match[0].replace(/^https:/i, "wss:")}/ws`;
    console.log("\n=============================================================");
    console.log("  AIchat_handshake Public Relay Ready (E2EE via wss://)");
    console.log(`  Share this URL in "Gelişmiş: Relay Sunucu Adresi":`);
    console.log(`  ${wssUrl}`);
    console.log("  Press Ctrl+C to stop both the relay and tunnel.");
    console.log("=============================================================\n");
  }
};

tunnel.stdout.on("data", checkUrl);
tunnel.stderr.on("data", checkUrl);

const shutdown = () => {
  tunnel.kill("SIGTERM");
  relay.kill("SIGTERM");
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
relay.on("exit", () => shutdown());
tunnel.on("exit", () => shutdown());
