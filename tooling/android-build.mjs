import { build } from "vite";

// Capacitor is the full RisuAI application with native storage, not the
// stripped-down Risu Lite build. Force this off even if the caller happens to
// have HAEJEOK_VITE_LITE set in their shell environment.
process.env.HAEJEOK_VITE_LITE = "FALSE";

await build({
  build: {
    outDir: "dist",
  },
});
