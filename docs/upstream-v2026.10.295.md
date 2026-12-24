# Upstream RisuAI v2026.10.295 compatibility

Source: [v2026.10.295](https://github.com/kwaroran/Risuai/releases/tag/v2026.10.295), commit `4d87a70ff`.
The previous manual port was v2026.10.210 (`63d85f9be`). This port compares the changes between upstream `63d85f9be` and `4d87a70ff` with HaejeokRisuAI's SQL/domain-store implementation.

| Upstream area | HaejeokRisuAI integration |
| --- | --- |
| Plugin API V3 `dbWrite` permission | Adds `'dbWrite'` to `PluginPermission`, adds `dbWriteConsent` strings, refactors consent text lookup, and gates `setChar`, `setCharacter`, `setDatabase`, `setDatabaseLite`, `setCharacterToIndex`, and `setChatToIndex` with `withDbWrite`. |
| Plugin API V3 RPC lifecycle and `SafeMutationObserver` | Switches guest `proxyRefRegistry` to `WeakMap` with batched `FinalizationRegistry` auto-release, pins owning proxies in extracted methods, uses monotonic host ref IDs, rejects released remote refs passed as arguments, serializes/deserializes callback arguments across the iframe bridge, and exposes `getRemovedNodes()` on `SafeMutationRecord`. |
| Plugin API V3 reload, URL blacklist, and `setDatabase` plugin handling | Unloads every V3 plugin safely over a snapshot copy in `loadV3Plugins`, removes registered V3 replacers on unload, validates plugin fetch URLs via hostname parsing (`assertPluginUrlAllowed`), applies only approved new/updated API 3.0 plugins via `pluginStore.install` instead of wiping existing plugins on `setDatabase`, and shows plugin-specific install/replace confirmation prompts. |
| Tauri `streamed_fetch` cancellation and idle timeout | Replaces the fixed 240s Tauri streamed fetch limit with a 600s idle timeout (preserving explicit `Local Network Timeout` total limits), returns valid JSON error payloads, deduplicates resent invokes, prefixes fetch IDs per page session, cancels previous requests on webview reload (`cancel_all_streamed_fetch`), and aborts in-flight Rust requests when `AbortSignal` or stream cancellation fires (`cancel_streamed_fetch`). |
| Tauri capabilities and unused Python backend removal | Removes shell spawn/kill/open/stdin-write permissions from `src-tauri/capabilities/migrated.json`, blocks `stdio` MCPs on Tauri temporarily, and removes the unused `src-tauri/src-python/`, Python/greet/check_auth Tauri commands, `zip`/`tar` Cargo dependencies, and `src/ts/process/models/local.ts`. |
| Module import and HTML/DOM security fixes | Strips `mcp` fields when importing modules (URL, `.risum`, `.json`), confirms `lowLevelAccess` inside `readModule`, enforces `rel="noopener noreferrer"` in DOMPurify, uses `node.ownerDocument` / `dom.createElement` in markdown/translation helpers, escapes `TriggerV2List` effect display values and numeric `indent`, adds `isTrustedHubOrigin`, and raises the `AlertComp` overlay to `z-[1100]`. |
| Svelte `experimental.async` and effect-order guards | Enables `compilerOptions.experimental.async` in `vite.config.ts` and `vitest.config.ts`, guards `HypaV3Modal` rendering on `hypaV3Data`, and guards `CharConfig` TTS forms on `ttsConfigReady`. |

## Existing fork behavior (N/A)

- Legacy cold plugin storage migration (`migratePluginStorage` in `bootstrap.ts` / `coldstorage.svelte.ts` / `pluginStorageStore.ts`) is not needed because HaejeokRisuAI stores plugin data in SQL per-key storage.
- Risu Account (`sionyw.ts`, `UserSettings.svelte`) and Google Drive (`drive.ts`) integrations were removed from this fork; Drive nonce and Sionyw origin changes do not apply.
- Node server magic link / JWT / `isHex` changes in `server/node/server.cjs` and `nodeStorage.ts` are superseded by this fork's typed Node server (`server/node/server.ts`).
- `pnpm` v11 migration, Cloudflare Wrangler workflow updates, and upstream version metadata (`version.json`, `tauri.conf.json` version, `appVer`) are superseded by this fork's `pnpm@12.14.0`, CI workflows, and `bNNNN` build numbering.
