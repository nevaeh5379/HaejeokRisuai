# optimization

The optimization standard is to ensure normal operation on older Android phones with approximately 4GB of RAM or less. Careful attention must be paid to loading local backups and saving backups.

Memory should contain no unnecessary data if possible. Only essential data should be kept.

The following platforms must be considered:

- Tauri (Linux, macOS, Windows)
- Web version
- Node version
- Android

In particular, lazy loading must be prioritized. This is because lazy loading is a double-edged sword: it is a major cause of bugs, yet it is essential for optimization.

# Guidelines for JavaScript and TypeScript

Existing JavaScript files (such as those with .mjs or .cjs extensions) are targets for refactoring into TypeScript.
Please write code in TypeScript rather than JavaScript.

# Pull Requests

- A single maintainer reviews all PRs. Split work into the smallest practical PRs, each covering one independently reviewable change and its tests. Open separate PRs for unrelated fixes, refactors, and features. When changes depend on one another, stack the PRs and state the review order.
- **ESLint must pass before opening or updating each PR.** Run the same checks as the [PR workflow](.github/workflows/pr-check.yml) on each branch. Run `pnpm run i18n:compile` followed by `pnpm exec eslint shared drivers backend frontend`. Fix any ESLint errors and rerun the check before submitting.

# Plugin API Compatibility

This project exclusively supports the Plugin V3 API. Older API versions (v2.0, v2.1, etc.) are not supported; please do not take them into account.

The objects used within this project are generally unsuitable for direct exposure via the Plugin V3 API. Therefore, you must provide "legacy objects" that remain compatible with the original resources. Dedicated utility functions should be implemented to handle the conversion into these legacy objects. The `Store` class must remain agnostic regarding legacy-related components (adhering to the principle of separation of responsibilities).

# Testing

Do not include test code that performs hash verification.

Do not use a mock database for testing. Tests must be conducted using a connection to an actual database—no exceptions.

For `ISqlStorage` tests, place test files directly under `tests/storage/` and use `describeSqlStorage` and `withSqlStorage` from `tests/storage/helpers/storageDrivers.ts` so tests run against all registered real storage drivers (SQLite, PostgreSQL, etc.). Reserve `tests/storage/sqlite/` and `tests/storage/postgres/` strictly for driver-specific internals (such as migrations, adapters, or engine-specific SQL).

# File Structure

The current directory structure is entirely flat; this is unintentional and does not align with the project's design goals. Please organize files into an appropriate hierarchical structure to improve readability.

# Comments

When writing function comments, you must follow the TSDoc standard.

English is the source of truth for comments; Korean is its full translation.
한국어 주석은 English 주석의 완역본입니다. 한쪽만 있는 주석은 규칙 위반입니다.

This applies to every comment newly added to a function. Existing comments are out of scope until the file is rewritten.
이 규칙은 새로 작성하는 함수의 주석에 적용합니다. 기존 주석은 해당 파일을 다시 쓰기 전까지 대상이 아닙니다.

# Regarding the Architecture

Please analyze the ISqlStorage structure before starting your work. In most cases, it can be replaced by functions within ISqlStorage.

The detailedLoaded variable no longer exists.

## Naming Discipline
- **Avoid vague `resolve*` names**: Do not name functions or methods `resolve*` as a generic catch-all. Use explicit, descriptive names that immediately convey what the function does (e.g., `read*`, `load*`, `build*`, `select*`, `partition*`, `normalize*`).
- **Prefer concise, intuitive names**: Avoid redundant implementation-detail prefixes when a simpler name is clearer (e.g., `DBCache` instead of `SqlReadCache` when `read` is not a meaningful distinction).

## Caching & Invalidation Architecture
- **Single unified cache layer, zero double caching**: Keep client-side SQL storage caching in a single unified `DBCache` layer (`frontend/ts/storage/sql/dbCache.ts`, `frontend/ts/storage/sql/storageReadCaches.ts`). Never stack a second cache layer underneath it (such as TTL or field caches inside `RpcSqlStorage` or RPC transport)—keep transport layers cache-free.
- **Platform-uniform caching**: Apply the exact same caching architecture across all platforms (Tauri, Web, Node, Android). Do not introduce platform-divergent cache layers that increase complexity and cause platform-only bugs.
- **Keep cache abstractions simple**: Do not split caching into separate bespoke cache classes per shape (record field cache, setting cache, single-item cache, list cache) when `DBCache` can handle them uniformly.
- **No special-casing individual fields**: Never hardcode bypasses for a single field (e.g., `if (changedKey === "lastInteraction") return;`). Use generic field-key invalidation (`notifyDomainKeysChanged`) and have each cache declare the exact set of field keys it actually depends on.

# Type Safety & Validation Discipline

All runtime schema validation must be unified on **`zod`** (`import { z } from "zod"`). Do not use `valibot`.

The core purpose of banning untyped catch-alls like `JsonValue` and using concrete domain types is to **prevent scattering runtime validation throughout internal code, improve code readability, and catch type mismatches immediately at compile time**.

## Boundary-Only Validation
- Parse untrusted or external data **once at system boundaries** (HTTP/API responses, file/card/backup imports, WebSocket/IPC messages, external provider payloads, DB JSON columns) using concrete, declarative Zod schemas (`z.object`, `z.enum`, `z.discriminatedUnion`, etc.).
- If an external object does not yet have a defined specification, define a concrete domain Zod schema for it rather than reading fields ad hoc.
- Once data crosses a boundary, pass concrete typed domain values (`z.infer<typeof ...>`) through internal code with **zero redundant runtime re-validation**. When a Zod schema exists for a shape, derive its TypeScript type via `z.infer<typeof ...>` as the single source of truth instead of declaring a duplicate hand-written `interface` or `type`.
- **Honest `unknown` for genuinely opaque values**: When a value's structure genuinely cannot be known or read statically (e.g., arbitrary user-authored CBS values or opaque plugin storage values), use plain `unknown` rather than disguising it behind `z.json()`, `JsonValue`, or kitchen-sink multi-type unions.
- When internal function signatures do not match typed SQL/Kysely rows or internal objects, **align the TypeScript signatures** instead of inserting runtime parsers (e.g., do not re-parse Kysely `SELECT` rows or scatter `objectProperty` / `parseJsonObject` across internal functions).
- Never replace `parseJsonObject(...) ?? {}` or similar helpers with hand-written runtime guards (`if (!x || typeof x !== "object" || Array.isArray(x))`); validate boundary payloads directly with a declarative `z.strictObject(...)` schema instead, and do not re-validate already-typed SQL columns.
- **Always use `z.strictObject(...)`, never `z.object(...)`, `z.looseObject(...)`, `.passthrough()`, `.catchall()`, or speculative `.nullable()`/`.nullish()` padding**: Explicitly declare every expected field with `z.strictObject(...)` so unexpected keys fail fast instead of silently stripping or passing through as `{ [x: string]: unknown }`, and only mark a field `.nullable()` when `null` is a genuine domain/DB state.
- Never recursively walk or deep-clone huge JSON payloads (such as local backups) just to satisfy a type check; keep 4GB Android memory and stack limits in mind.
- Extract shared row-mapping and validation helpers into `drivers/common/` instead of duplicating identical blocks across SQLite and PostgreSQL drivers (SonarCloud requires ≤ 3% duplication on new code).

## Fail-Fast Validation (No Silent Fallbacks)
- **Do not swallow invalid data or `null` with `.catch(...)` or silent fallbacks** (e.g., `.catch(undefined)`, `?? {}`, or catch-log-and-fallback). If an unexpected `null` or wrong type appears, let `ZodError` fail fast so the root cause can be identified and fixed rather than masked.
- Never add `.catch(...)` to schemas shared across read and write boundaries; doing so silently strips or mutates malformed payloads instead of rejecting them.

## Forbidden Type-Bypass Tricks
Never use workarounds that silence ESLint/TypeScript while providing no real type safety:
- **No `z.custom<T>(...)` / `v.custom<T>(...)` rubber-stamps** (e.g., `z.custom<T>(() => true)`, `z.custom<T>(isJsonObject)`, `z.custom<T>(isString)`).
- **No generic untyped JSON catch-all types or helpers**: Do not introduce or use `JsonValue`, `JsonObject`, `z.json()`, `parseJsonValue`, `parseJsonObject`, or `asEntries`-style untyped converters to sidestep defining concrete domain schemas (or to disguise `JsonValue` under a new alias).
- **No `z.unknown()` structural bypasses**: Do not use `z.tuple([z.unknown(), z.unknown()])`, `z.array(z.unknown())`, or `z.record(z.string(), z.unknown())` to rubber-stamp untyped payloads through Zod; define concrete domain schemas instead.
- **No `Object.assign([], [x])[0]`** or other `Object.assign` / `Object.create` / `Object.defineProperty` / `Reflect.get` / `Reflect.set` tricks to smuggle `any`.
- **No unchecked overload casts** (`function cast<T>(value: unknown): T; function cast(value: unknown): unknown { return value; }`).
- **No disguised `unknown` unions** that enumerate all JavaScript types (`string | number | boolean | bigint | symbol | function | object | null | undefined`) with a catch-all `typeof` switch.
- **No indirect `any` smuggling** (e.g., `type X = ReturnType<typeof JSON.parse>` or `Record<string, ReturnType<typeof JSON.parse>>`, which silently resolves to `any`).
- **No `as T` assertions** (except `as const`), **no `x is T` type predicates**, **no `any`**, **no `!`**, and **no `eslint-disable` comments**.


