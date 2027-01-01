import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "packages/**/*.test.ts",
      "plugin/**/*.test.mjs",
      "claude-desktop/**/*.test.mjs",
      "scripts/**/*.test.mjs"
    ],
    testTimeout: 20000,
    hookTimeout: 20000
  }
});
