import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import { LIMITS, PROTOCOL_VERSION } from "@aichat-handshake/protocol/browser";
import { RoomEngine, type RoomEngineOptions } from "./room-engine.js";

export interface StartRelayServerOptions {
  host?: string;
  port?: number;
  trustProxy?: boolean;
  engineOptions?: RoomEngineOptions;
}

export interface RunningRelayServer {
  server: http.Server;
  wss: WebSocketServer;
  engine: RoomEngine;
  port: number;
  url: string;
  close(): Promise<void>;
}

let nextConnSeq = 1;

export async function startRelayServer(
  options: StartRelayServerOptions = {}
): Promise<RunningRelayServer> {
  const host = options.host ?? process.env.HOST ?? "127.0.0.1";
  const requestedPort =
    options.port ?? (process.env.PORT ? Number.parseInt(process.env.PORT, 10) : 8787);
  const trustProxy = options.trustProxy ?? process.env.TRUST_PROXY === "true";

  const engine = new RoomEngine(options.engineOptions);

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
    if (reqUrl.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({
          status: "ok",
          version: PROTOCOL_VERSION,
          activeRooms: engine.activeRoomCount
        })
      );
      return;
    }
    res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Not found" }));
  });

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: LIMITS.maxWsFrameBytes
  });

  server.on("upgrade", (req, socket, head) => {
    const reqUrl = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
    if (reqUrl.pathname !== "/ws") {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }
    const origin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
    const allowedOrigin = (process.env.ALLOW_BROWSER_ORIGIN || "").trim();
    if (origin && origin !== allowedOrigin) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

  wss.on("connection", (ws: WebSocket, req: http.IncomingMessage) => {
    const connId = `c_${nextConnSeq++}`;
    let clientIp = req.socket.remoteAddress || "unknown";
    if (trustProxy) {
      const cfIp = req.headers["cf-connecting-ip"];
      const forwarded = req.headers["x-forwarded-for"];
      const proxyIp =
        (typeof cfIp === "string" ? cfIp.trim() : undefined) ||
        (typeof forwarded === "string" ? forwarded.split(",")[0]?.trim() : undefined);
      if (proxyIp) {
        clientIp = proxyIp;
      }
    }

    engine.registerConnection({
      id: connId,
      clientIp,
      send(frame) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(frame));
        }
      },
      close(code, reason) {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close(code, reason);
        }
      }
    });

    ws.on("message", (data) => {
      const text = typeof data === "string" ? data : Buffer.isBuffer(data) ? data.toString("utf8") : Buffer.concat(data as Buffer[]).toString("utf8");
      engine.handleMessage(connId, text);
    });

    ws.on("close", () => {
      engine.handleDisconnect(connId);
    });

    ws.on("error", () => {
      engine.handleDisconnect(connId);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : requestedPort;
  const displayHost = host === "0.0.0.0" ? "127.0.0.1" : host;
  const url = `ws://${displayHost}:${actualPort}/ws`;

  return {
    server,
    wss,
    engine,
    port: actualPort,
    url,
    async close() {
      engine.dispose();
      for (const client of wss.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
  } catch {
    return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
  }
})();

if (isMain) {
  startRelayServer()
    .then((relay) => {
      console.log(`AIchat_handshake relay listening on ${relay.url}`);
      console.log(`Health endpoint: http://127.0.0.1:${relay.port}/health`);
      const shutdown = () => {
        relay.close().finally(() => process.exit(0));
      };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
    })
    .catch((err) => {
      if ((err as NodeJS.ErrnoException)?.code === "EADDRINUSE") {
        // Another client already launched the local relay concurrently.
        process.exit(0);
      }
      console.error("Failed to start relay server:", err);
      process.exit(1);
    });
}
