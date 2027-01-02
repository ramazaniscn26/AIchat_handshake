import os from "node:os";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { RelayClient } from "./relay-client.js";
import { registerHandshakeTools } from "./tools.js";

function parseArgs(argv: string[]): {
  dataDir: string;
  clientType: string;
  relayUrl?: string;
} {
  let dataDir = path.join(os.homedir(), ".aichat-handshake");
  let clientType = "antigravity";
  let relayUrl: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--data-dir" && argv[i + 1]) {
      dataDir = argv[++i];
    } else if (arg.startsWith("--data-dir=")) {
      dataDir = arg.slice("--data-dir=".length);
    } else if (arg === "--client-type" && argv[i + 1]) {
      clientType = argv[++i];
    } else if (arg.startsWith("--client-type=")) {
      clientType = arg.slice("--client-type=".length);
    } else if (arg === "--relay-url" && argv[i + 1]) {
      relayUrl = argv[++i];
    } else if (arg.startsWith("--relay-url=")) {
      relayUrl = arg.slice("--relay-url=".length);
    }
  }

  return { dataDir, clientType, relayUrl };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const client = new RelayClient({
    dataDir: args.dataDir,
    clientType: args.clientType,
    defaultRelayUrl: args.relayUrl
  });

  const server = new McpServer({
    name: "aichat-handshake",
    version: "1.6.2"
  });

  registerHandshakeTools(server, client);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  void client.ensureRestored();

  const cleanup = async () => {
    try {
      await client.dispose();
    } finally {
      process.exit(0);
    }
  };
  process.once("SIGINT", () => void cleanup());
  process.once("SIGTERM", () => void cleanup());
  process.stdin.once("end", () => void cleanup());
}

main().catch((err) => {
  // Never write diagnostics to stdout — stdout is reserved for MCP JSON-RPC.
  console.error("[aichat-handshake] Fatal startup error:", err);
  process.exit(1);
});
