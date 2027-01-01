import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const entry = path.join(root, "packages/mcp-server/src/index.ts");
const outDir = path.join(root, "plugin/dist");
const outFile = path.join(outDir, "mcp-server.mjs");
const uiSrc = path.join(root, "packages/mcp-server/dist/ui/room.html");
const uiDstDir = path.join(outDir, "ui");
const uiDst = path.join(uiDstDir, "room.html");

fs.mkdirSync(uiDstDir, { recursive: true });

await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  outfile: outFile,
  platform: "node",
  format: "esm",
  target: ["node20"],
  external: ["bufferutil", "utf-8-validate"],
  banner: {
    js: `import { createRequire as __aichatCreateRequire } from "node:module";\nconst require = __aichatCreateRequire(import.meta.url);\n`
  },
  legalComments: "none"
});

if (!fs.existsSync(uiSrc)) {
  throw new Error(`UI bundle missing at ${uiSrc}. Run @aichat-handshake/mcp-server build first.`);
}
fs.copyFileSync(uiSrc, uiDst);

const serverKb = (fs.statSync(outFile).size / 1024).toFixed(1);
const uiKb = (fs.statSync(uiDst).size / 1024).toFixed(1);
console.log(`Bundled plugin server: ${outFile} (${serverKb} KB)`);
console.log(`Copied SEP-1865 UI:    ${uiDst} (${uiKb} KB)`);
