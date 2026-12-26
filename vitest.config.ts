import { resolve } from "node:path";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { paraglideVitePlugin } from "@inlang/paraglide-js";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    paraglideVitePlugin({
      project: "./project.inlang",
      outdir: "./frontend/paraglide",
      strategy: ["globalVariable", "baseLocale"],
      disableAsyncLocalStorage: true,
      outputStructure: "locale-modules",
    }),
    svelte({
      compilerOptions: {
        experimental: {
          async: true,
        },
      },
    }),
  ],
  oxc: {
    include: [/\.(?:[jt]sx?|cts)(?:$|\?)/],
  },
  resolve: {
    alias: {
      src: resolve(process.cwd(), "frontend"),
      frontend: resolve(process.cwd(), "frontend"),
      "@risuai/chat-core": resolve(process.cwd(), "shared/chat"),
      "@risuai/cbs": resolve(process.cwd(), "shared/cbs/src/index.ts"),
      "@risuai/protocol": resolve(process.cwd(), "shared/protocol"),
      "@risuai/backup-core": resolve(process.cwd(), "shared/backup/src"),
      "@risuai/storage-core": resolve(process.cwd(), "shared/storage/src"),
      "@risuai/storage-remote": resolve(
        process.cwd(),
        "frontend/api/remote/src",
      ),
      "@risuai/shared": resolve(process.cwd(), "shared"),
      "@risuai/drivers": resolve(process.cwd(), "drivers"),
      "@risuai/backend": resolve(process.cwd(), "backend"),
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
