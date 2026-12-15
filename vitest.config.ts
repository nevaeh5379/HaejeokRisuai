import { resolve } from "node:path";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [svelte()],
  oxc: {
    include: [/\.(?:[jt]sx?|cts)(?:$|\?)/],
  },
  resolve: {
    alias: {
      src: resolve(process.cwd(), "frontend"),
      "@risuai/chat-core": resolve(process.cwd(), "shared/chat"),
      "@risuai/protocol": resolve(process.cwd(), "shared/protocol"),
      "@risuai/storage-core": resolve(
        process.cwd(),
        "shared/storage-core/src",
      ),
      "@risuai/storage-remote": resolve(
        process.cwd(),
        "packages/storage-remote/src",
      ),
      "@risuai/storage-sqlite": resolve(
        process.cwd(),
        "packages/storage-sqlite/src",
      ),
      "@risuai/backup-core": resolve(process.cwd(), "shared/backup/src"),
    },
    conditions: ["browser"],
  },
  test: {
    include: [
      "src/**/*.test.ts",
      "frontend/**/*.test.ts",
      "server/**/*.test.ts",
      "packages/**/*.test.ts",
      "tests/**/*.test.ts",
    ],
    environment: "happy-dom",
    setupFiles: ["vitest.setup.ts"],
  },
});
