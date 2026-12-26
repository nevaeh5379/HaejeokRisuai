# Upstream RisuAI v2026.12.242 Compatibility Port

Source range: upstream `4d87a70ff` (`v2026.10.295`) → `d7eba8929` (`v2026.12.242`).
Ported across 4 thematic PRs branched independently from `haejeok/main`:

1. **PR 1 (`feat/upstream-v2026.12.242-models-streaming`, #562)** — Models, Providers, Streaming, TTS, Translation, Auto-Suggestions
2. **PR 2 (`feat/upstream-v2026.12.242-plugins-lua-cbs`, #563)** — Plugin V3, Lua Scripting, CBS, Balanced `<Thoughts>`, Lorebook, MCP
3. **PR 3 (`feat/upstream-v2026.12.242-hypav3-storage-security`, #564)** — HypaV3, Voyage Context 4, Security, Tauri, Backup, Fetch Log, Service Worker
4. **PR 4 (`feat/upstream-v2026.12.242-ui-settings-onboarding`)** — UI/UX, Bookmarks, Chat Media Drop, macOS Hotkeys, iOS Safari Scroll Rest, Compatibility Matrix

## Ported Changes Summary

| PR | Upstream commits / PRs | HaejeokRisuAI integration |
| --- | --- | --- |
| PR 1 (#562) | `#1533`, `#1545`, `5e1e3963c`, `5e53fba89` | OpenAI GPT-5.6 models (`gpt-5.6`, `sol`, `terra`, `luna`), `reasoning_effort_max`, explicit `prompt_cache_breakpoint` + `prompt_cache_key`, tool `cachePoint` cleanup, instruct prompt guard. |
| PR 1 (#562) | `#1561`, `#1759` | `LLMFlags.kimiK3PreservedThinking = 29` (preserving Haejeok's `geminiThinkingLevel = 28`), DeepSeek top-level `reasoning_effort` + `low` option. |
| PR 1 (#562) | `#1523`, `#1710`, `962f3e276`, `8913552c1` | Incremental SSE event framing + UTF-8 streaming decode/`flush()` in OpenAI & Google streams, post-tool `lastValue` reset, `finishReason` / `isTruncatedFinishReason` / `<ScissorsIcon>` truncated badge, streaming continue `generationInfo`/`promptInfo` update. |
| PR 1 (#562) | `#1682` | Plugin V3 provider `noRetry` propagation in `browserRuntimeProviders.ts`. |
| PR 1 (#562) | `#1787`, `#1703`, `#1767`, `72a9644f5`, `#1495`, `#1720`, `#1697`, `#1709` | VOICEVOX percent-encoding, Hugging Face TTS `router.huggingface.co/hf-inference`, Firefox Bergamot Remote Settings + `int8shiftAll` (Zod-validated), skip auto-translate while streaming, combine translation `renderInline`, auto-suggest conversation-language prompt + vertical layout. |
| PR 2 (#563) | `08e813468`, `#1719`, `#1546`, `#1704` | Keep Plugin V3 sandbox `AbortController` alive while bridged streams are open, `SafeMutationObserver` text-node parent fallback, `embedding` permission + `similaritySearchScored`/`createEmbeddingIndex`, SQL-backed `PluginOrderModal.svelte`. |
| PR 2 (#563) | `#1700`, `d897bec3a`, `66ab5e5f5`, `9067f47a6` | Lua `getCharacterFirstMessage(id, index?)` & `getCharacterLastMessage` `fmIndex` fallback, `alertInput` default value, `editListeners` cache, `setFullChatMain` metadata preservation by `chatId`. |
| PR 2 (#563) | `76eb848d8`, `#1664`, `#1693`, `#1667` | Bounded 5-pass CBS after regex edits, shared balanced `replaceThoughtBlocks` (`shared/chat/thoughts.ts`), dynamic assets when 0 regex scripts exist, recursive nested lorebook folder deletion (`lorebookFolders.ts`). |
| PR 2 (#563) | `#1781`, `#1740`, `82252f19e` | MCP SSE CRLF & space-less field parsing, Google Search MCP custom `baseUrl`, MCP OAuth `state` verification. |
| PR 3 (#564) | `#1483`, `#1684`, `#1782` | Voyage Context 4 embedding (frontend + Node backend parity), backward summary/memo scan on chat deletion (`hypav3Shared.ts` + Node `v3Flow.ts`), narrow-screen HypaV3 modal header overflow menu. |
| PR 3 (#564) | `e503f2f70`, `e4b71ddec`, `#1748`, `#1688`, `#1582` | `loadAsset` path validation, Tauri shared `LazyLock<reqwest::Client>` & Latin-1 header mapping, macOS file association names, removing edit-protected (`private`) characters, non-PNG assets in backup scope & Drive sync. |
| PR 3 (#564) | `8c0b47a84`, `#1769`, `e312b73f5`, `#1701`, `#1702` | `pipeFetchLog` direct entry reference + passthrough `ReadableStream`, `logFetch: false` on MCP OAuth requests, SW `risuCache` activate clear + 0-byte guard + `clearImageCache()` UI button, skip `/sw/img/` in new image handling. |
| PR 4 | `#1619`, `#1763`, `#1687`, `#1600`, `#1498`, `#1657`, `#1489`, `#1487` | Chat input media file drop + case-insensitive extensions, iOS Safari 1px scroll rest, bookmark list message-order sort & readability, macOS primary modifier (`⌘`) & responsive hotkey settings (removing 768px gate), `SegmentedControl` entry animation fix, spacing & `longPressToPopupEditor` labels. |

## Already Resolved or N/A in HaejeokRisuAI

- **Already resolved**: `#1698` (Gemma/Llama3 tokenizer routes in `tokenizerRoutes.ts`), `#1562` (skip CBS when regex unchanged), `#1678` (`lowLevelAccess` non-mutating copy), `#1568` (`seperateModels` defaults), `#1761` (Hono native 204 bodyless responses), `#1718` (encrypted backup restore fail-fast).
- **N/A (removed / superseded architecture)**:
  - Sionyw account login/Drive/Realm commits (`2655fb945`, `46ade5743`, `e7d057786`, `b1ed21bd6`, etc.) — removed in HaejeokRisuAI.
  - Cold storage skeletons (`c187f3cba`) & save rebuild skip (`cc6fde1b3`) — superseded by SQLite/PostgreSQL `ISqlStorage`.
  - Aurora theme CSS (`1c5c8e916`) — Aurora theme does not exist in HaejeokRisuAI.
  - Browser storage usage (`#1672`) — superseded by `BrowserStorageExplorerSettings.svelte`.
  - Upstream version bumps (`v2026.12.240~242`), CI Node 24 actions (`#1731`), Svelte/Vite bumps (`#1774`), legacy Node `server.cjs` fixes (`#1712`, `#1680`, `#1699`) — superseded by HaejeokRisuAI's `bNNNN` versioning, CI, and typed `backend/runtimes/node/` server.

## Deferred / Separated to Dedicated PRs

- **Overlapping existing open PRs**:
  - `546b2471e` (`@panpka/rapidcbs` default CBS parser) — HaejeokRisuAI uses standalone `@risuai/cbs` + separate `exp/rapidcbs-wasm` (#512).
  - `#1683` (input token breakdown) — covered by separate `feat/context-usage-breakdown` (#538).
  - `#1677` (`runLLMModel` `abortSignal`) — covered by separate `fix/plugin-abort-signal-propagation` (#441).
- **Large standalone features deferred for focused review**:
  - `#1666` (shared OpenRouter model picker — diverges from HaejeokRisuAI's role-aware `BotSettings*Panel.svelte` & `providerModelOverrides`).
  - `#1309` (`getDatabase` field filtering & `patchDatabase` — requires dedicated `ISqlStorage` partial-write sync design alongside #542).
  - `#1744` (6MB Voyage tokenizer asset + token-budget batching), `#1595` (`promptOverhead.ts` async SQL rewrite), `#1736` (`hash-wasm` streaming module/CharX import), `#1445` (desktop file picker overhaul).
  - `978655854` (full custom HTML onboarding), `#1746` (`--risu-radius-scale`), `#1708` (message button layout), `#1635` (CSS AST `hideImages.ts`), `#1622`/`#1584`/`#1621` (sidebar folder dialog/transition/touch drag), `#1758` (inlay format/EXIF metadata), `#1765` (`confirmOnLeave` SQL setting), `#1603` (bulk hardcoded string extraction).
