import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@hypr\/core$/, replacement: fileURLToPath(new URL("./packages/core/src/index.ts", import.meta.url)) },
      { find: /^@hypr\/core\/(.*)$/, replacement: fileURLToPath(new URL("./packages/core/src/$1", import.meta.url)) },
    ],
  },
  test: { include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts"], testTimeout: 20000 },
});
