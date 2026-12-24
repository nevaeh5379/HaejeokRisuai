# `@risuai/cbs`

Standalone RisuAI Curly Braced Syntax (CBS) parser, compiler, VM, and built-in function library.

- **No frontend/DOM/Svelte dependencies**: runs in Node.js, Bun, Deno, Web Workers, or browsers.
- **No `@risuai/protocol` or Node `Buffer` dependencies**: self-contained types and pure TypeScript utilities.
- **Zero-config default host**: works out of the box with an in-memory variable store and scoped per-call overrides.

## Quick Start

```ts
import { createCbsEngine } from "./shared/cbs/src/index.ts";

const cbs = createCbsEngine({
  initialChatVars: { hp: "100" },
});

const output = cbs.parse(
  "Hello {{user}}! HP: {{getvar::hp}}, Next: {{? $hp + 20}}",
  { userName: "Alice" },
);
// => "Hello Alice! HP: 100, Next: 120"
```

## Custom Host Integration

Pass any subset of `CbsRuntimeHost` callbacks to connect your own character, chat, variable, or model providers:

```ts
import { createCbsEngine } from "@risuai/cbs";

const cbs = createCbsEngine({
  getUserName: () => "Traveler",
  getChatVar: (key) => myStore.get(key) ?? "",
  setChatVar: (key, value) => myStore.set(key, value),
  getGlobalChatVar: (key) => myGlobals.get(key) ?? "",
});
```

## Type Check

```bash
tsc -p tsconfig.json --noEmit
```
