# `**/boundaries/**` — The LLM Poop-Smear Zone (Boundary Quarantine Guide)

**`**/boundaries/**` is not an aspirational architecture layer. It is the quarantine zone where LLMs smeared poop—dumping `unknown`, ad-hoc coercions, and throwaway boundary glue ("LLM들의 똥칠 영역").**

This guide explains why `**/boundaries/**` directories exist across the repository, why they must be treated as technical debt to audit and shrink rather than a pattern to imitate, and what does or does not belong inside them.

---

## 1. Why These Directories Exist

[eslint.config.ts](../../eslint.config.ts) bans `unknown` (`TSUnknownKeyword`) as an **ESLint `error`** across all normal domain code in `shared/`, `drivers/`, `backend/`, and `frontend/`.

- **Goal:** Parse untrusted external input **once** at the system boundary with a concrete Zod schema, then pass concrete domain types (`z.infer<typeof ...>`) everywhere inside the application with zero redundant re-validation.
- **Reality:** A small set of genuinely opaque integration points still must accept `unknown` (for example `catch (error: unknown)`, Plugin V3 RPC/iframe bridges, arbitrary Lua/CBS expressions, opaque LLM tool-call `args`/`input`, and dynamic SQL explorer cells). During large type-safety refactors, LLMs also tended to push ad-hoc guards and wrapper helpers into the same escape hatch to make ESLint pass.

Consequently, `**/boundaries/**` is the **only** path exempt from the `TSUnknownKeyword` ban (`ignores: ["**/boundaries/**"]`) in `eslint.config.ts`.

---

## 2. Why It Is Called the "LLM Poop-Smear Zone"

Because `**/boundaries/**` is the sole escape hatch where `unknown` is legal, LLMs naturally smear poop all over it whenever designing a proper domain schema takes effort:

1. **Thin JSON/Zod wrapper bloat:** Creating `parseUntrustedJson`, `safeParseJsonWithSchema`, or `readJsonResponseWithSchema` helpers inside `boundaries/` when the caller can simply write `schema.parse(JSON.parse(text))` or `schema.safeParse(await res.json().catch(() => null))` directly.
2. **Manual `typeof` / `Object.entries` plumbing:** Hand-rolling recursive property checks and object probes for external payloads that should just be a declarative Zod `z.object(...)` schema.
3. **Domain schema avoidance:** Parking half-baked boundary types inside `boundaries/` instead of defining concrete domain schemas in `shared/protocol/domain/`.

Treat `**/boundaries/**` accordingly: **not as trusted design, but as an explicit containment area to suspect, tighten, shrink, and delete wherever possible.**

---

## 3. What ESLint Allows vs. Still Forbids Inside `**/boundaries/**`

`**/boundaries/**` is a quarantine zone, not a lawless zone. Under [eslint.config.ts](../../eslint.config.ts), exactly **one** rule differs:

- **Exempt inside `**/boundaries/**`:** Plain `TSUnknownKeyword` (honest single `unknown` inputs/variables).
- **Still forbidden (`error`) everywhere, including inside `**/boundaries/**`:**
  - `any`, `as T` (except `as const`), `!` (non-null assertions), `x is T` (type predicates), and `eslint-disable` comments.
  - `Record<string, unknown>`, `unknown[]`, `[string, unknown]` tuples, `Map<string, unknown>`, and `type X = unknown` aliases.
  - Disguised recursive `JsonValue` aliases and `z.lazy` JSON catch-all unions (`local/no-disguised-json-value`), `z.json()`, `z.unknown()`, `z.any()`, `z.custom()`, `z.looseObject()`, `.passthrough()`, `.catchall()`, and `.catch(undefined)`.
  - `Object.assign`, `Object.create`, `Object.defineProperty`, `Object.getOwnPropertyDescriptor`, and `Reflect.*`.

Outside `**/boundaries/**`, `TSUnknownKeyword` count is strictly **0**. Inside `**/boundaries/**`, every remaining `unknown` is isolated in one searchable place for ongoing cleanup.

---

## 4. Legitimate Boundary Code vs. LLM Poop to Clean Up

| Category | Examples | Action |
| :--- | :--- | :--- |
| **Legitimate boundary code (keep minimal)** | `catch (error: unknown)` error normalization, Plugin V3 iframe/RPC opaque value transport, user-authored CBS/Lua/Jinja expressions, opaque provider tool-call `args`/`input` hydration, DB Explorer dynamic SQL cells, binary/encryption stream framing | Keep surface area minimal; always return concrete domain types to callers outside `boundaries/` |
| **LLM poop (wipe on sight)** | Thin wrappers around `JSON.parse` / `res.json()` / `schema.safeParse`, hand-written `typeof`/`Object.entries` guards replaceable by a concrete Zod schema, redundant re-validation of already-typed SQL rows or internal tRPC objects | Inline direct Zod parsing at the caller or promote a concrete schema to `shared/protocol/domain/`, then delete the helper/file |

---

## 5. Current Quarantine Footprint (69 Files)

| Area | Directories | Files | Primary Scope |
| :--- | :--- | ---: | :--- |
| **backend** | `backend/runtimes/node/boundaries/` | 6 | HTTP/JSON error & body normalization, storage config, Hypa, illustration boundaries |
| **drivers** | `drivers/{common,postgres,sqlite}/boundaries/` | 11 | SQLite/Postgres JSON columns, SQL cells/expressions, migrations, audit row boundaries |
| **frontend** | `frontend/api/boundaries/`, `frontend/ts/**/boundaries/` | 34 | Browser/Android/clipboard/media bridges, Plugin V3 RPC & stream bridge, external provider responses, ComfyUI/MCP/trigger/translator boundaries |
| **shared** | `shared/{backup,cbs,chat,comfyui-workflow,protocol}/**/boundaries/` | 18 | Backup stream/encryption/restore, CBS JSON, ComfyUI workflows, provider tool args & extension preservation, realtime & sync codecs |

Inspect the current inventory at any time with:

```bash
find shared drivers backend frontend -path '*/boundaries/*' -type f | sort
```

---

## 6. Rules for Contributors and LLMs

1. **Question every new boundary file:** Before adding anything under `boundaries/`, check whether a concrete Zod schema in [shared/protocol/domain/](../../shared/protocol/domain/) plus direct `schema.parse(...)` / `schema.safeParse(...)` at the caller solves it cleanly.
2. **Never wrap `JSON.parse` or `res.json()`:** Zod's `.parse()` and `.safeParse()` already accept `unknown`. Do not add one-line wrapper functions in `boundaries/` just to hide `JSON.parse` or `res.json()`.
3. **Shrink on touch:** Whenever you touch a feature that calls into a `boundaries/` file, look for wrappers or manual guards you can delete or replace with a concrete schema—move the file count **down**, not up.
4. **Zero `unknown` leakage:** Every exported function in `**/boundaries/**` must return concrete domain types so `unknown` never escapes back into internal code.
