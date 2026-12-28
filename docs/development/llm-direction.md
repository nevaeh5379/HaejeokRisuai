# HaejeokRisuai development guide for LLMs

**Keep SQL as the source of truth. Read and write only the fields the operation needs. Preserve their types all the way to the UI.**

A useful review question is “When a user renames one chat, what gets read, what gets sent, and what renders again?”

Start with the current request and the [repository instructions](../../AGENTS.md). This guide explains the reasoning behind recurring design decisions. Past requests to edit, commit, or publish applied to those sessions only.

## 1. Before making changes

1. **Establish the scope.** For an investigation or plan, give evidence, options, and a recommendation. Leave the code untouched. If the user asks why something works a certain way, explain the existing behavior and its rationale first.
2. **Trace one user action.** Follow the UI event through the read or write, the selected storage backend, the database, and the next render. Check the implementation even when a commit title or a previous agent's report sounds conclusive.
3. **Read the contract.** Look for the operation in [ISqlStorage](../../shared/storage/src/sqlStorageContracts.ts) and the [domain types](../../shared/protocol/domain/). Before adding a helper or class, identify the responsibility that existing code cannot handle.
4. **Define an observable result.** For a model selection bug, verify both the selected item on screen and the model that receives the next request.

## 2. Keep storage decisions behind the domain API

Web, Node, Tauri, and Android should expose the same storage operations to the frontend. A new driver should fit that contract without requiring UI components to assemble SQL or branch on the database engine.

| User action | Preferred approach | Failure to look for |
| --- | --- | --- |
| Open the app | Fetch the count and a bounded page of list fields. | Startup loads every character, chat, and message. |
| Display several chat names | Call `sql.chat.readMany(ids, ["name"])` and match results by ID. | One RPC per chat, or a missing ID shifts names onto the wrong rows. |
| Open a chat | Use `sql.message.page` for the visible range. | The UI slices the result after loading the entire history. |
| Edit a field | Send just the changed fields to the domain's `update` method. | The client merges and resaves a snapshot, recording unchanged fields in a revision. |
| Connect to a self-hosted server | Trace [storage selection](../../frontend/ts/storage/sql/sqlStorageFactory.ts) and check the actual request destination. | A screen silently switches to local storage when the remote server is unavailable. |

### Example — renaming a chat and removing it from a folder

These are independent operations. Here, `sql` implements `ISqlStorage`, and `chatId` and `newName` are strings.

| Intent | Call | Expected result |
| --- | --- | --- |
| Rename a chat | `await sql.chat.update(chatId, { name: newName })` | Keep the folder, lorebook, and messages intact. |
| Remove a chat from its folder | `await sql.chat.update(chatId, { folderId: null })` | Clear the folder assignment and keep the chat. |

In [ChatUpdate](../../shared/protocol/domain/chat.ts), omitting a field preserves its value. An explicit `folderId: null` clears the assignment. Check each field's contract before applying the same interpretation to `null` or `undefined` elsewhere. Writing an empty array for a collection that has not loaded yet can erase real data.

### Bad example — manufacturing a full chat to apply a patch

An earlier PostgreSQL `chat.update` implementation called a full-chat splitter even when the user changed only the name.

```ts
const split = splitChat({ id, characterId: "", position: 0, data });
```

The caller supplied neither the owner nor the position. The splitter now sees invented values, and a reviewer must trace every downstream write to prove those values never reach the database. Fetching the full chat just to fill the gaps would also add an unnecessary read.

| Warning sign in the old implementation | What to do instead |
| --- | --- |
| One transaction callback handled locking, revisions, bookmark merging, field conversion, and SQL writes. | Let [the update method](../../drivers/postgres/domains/chat.ts) coordinate the transaction. Derive columns, relations, and attributes from the supplied fields in [chatPatch](../../drivers/postgres/patch/chat/index.ts). Keep the writes atomic. |
| Casts such as `as (keyof ChatFields)[]` and `as Updateable<…>` asked the compiler to trust a dynamically assembled row. | Preserve the field-to-column mapping and let Kysely check the row at construction time. |
| Nested ternaries selected row arrays separately from the dynamic table name used in raw SQL. | Keep each relation's table and row type together so a mismatched pair fails to compile. |
| When `name` or `note` failed a text check, the code diverted the value into `chat.attributes`. | Follow the [field mapping](../../drivers/postgres/relationalCodecFields.ts). Reject invalid input with a field-specific error so readers have one authoritative location for each value. |

**Review check.** Rename a chat that already has a folder, bookmarks, and a nonzero position. Inspect the writes and reload the chat. Only the name and expected revision or timestamp metadata should change. A rename should issue no bookmark reads, relation replacements, or attribute deletes.

### Where each responsibility belongs

- **Drivers.** SQLite and PostgreSQL implement the same domain contracts. Put shared row mapping and validation in [drivers/common](../../drivers/common/). Keep engine-specific SQL and migrations in the driver. If the user names one driver as a reference for another, leave the reference implementation alone unless the change requires it.
- **Persistence.** Give known fields an explicit place in the schema. Avoid dumping unmapped fields into `attributes` or a generic JSON column. Convert old formats during migration and verify that existing values survived before removing temporary compatibility code.
- **Plugin V3.** Build legacy objects with dedicated converters at the [plugin boundary](../../frontend/ts/plugins/apiV3/host/data.svelte.ts). Keep the objects plugins need without spreading their representation into the UI or Store. Watch for edits to one module that trigger individual reads of every inactive module.
- **Screen state.** Use direct domain calls for one-off actions. For reactive views, inspect how [createSqlQuery](../../frontend/ts/storage/sql/sqlQuery.svelte.ts) subscribes to changes and handles late responses. Avoid a global copy of the database or a return to per-object flags for loaded details.

## 3. Prove that incorrect calls fail to compile

A caller should know which keys it can request and exactly which fields it receives. The [ESLint diagnostics](../../eslint.config.ts) point toward concrete domain types. Replacing `unknown` with `JsonObject`, `JsonRecord`, `JsonValue`, or an equally broad union still loses that information. The [protocol JSON aliases](../../shared/protocol/json.ts) are deprecated and retained for compatibility.

| Checkpoint | Expected behavior |
| --- | --- |
| `await sql.chat.read(chatId, "name")` | The result is `Pick<ChatFields, "name">`. Accessing `localLore` on it or requesting a misspelled key must fail to compile. |
| Caller through driver | Carry `K extends keyof ChatFields` through to `Pick<ChatFields, K>`. Fix the first signature that widens the key to `string` or the result to `Partial<ChatFields>`. |
| HTTP, IPC, files, external providers, DB JSON columns | Validate external data once at the boundary with a concrete Zod schema. If the shape is undocumented, inspect producers and consumers to establish fields, optionality, and allowed values. |
| Parsed values and typed Kysely results | Pass typed values through. Resolve mismatches in the selected columns, row types, or consumer signatures. Repeated parsing adds work and obscures where the mismatch began. |
| Invalid input | Surface the failing field and underlying error. Empty objects, invented defaults, and retry loops hide the cause. |

During review, follow changed aliases to their definitions. Check for `ReturnType<typeof JSON.parse>`, schemas that always succeed, unchecked generic conversions, dynamic property helpers, and files moved into lint exclusions. A lower error count means little if callers can still pass the same invalid data.

## 4. Measure both a single action and repeated use

Target older Android devices with 4 GB of RAM or less. The user described local backups ranging from 4 to 100 GB. Treat that range as a design constraint. Report the sizes actually tested separately.

| Scenario | What to measure or verify |
| --- | --- |
| Start the app and send one message | Count requests, repeated keys, transferred bytes, and time to first display. Inspect the queries inside a batch for duplicate work. |
| Switch repeatedly between chats A and B | Track latency, memory growth, retained images, subscriptions, and cache entries. Check whether a late response for A can overwrite B. |
| Change a value through a plugin or another client | Verify that the UI and legacy objects update before the cache expires. TTL controls retention. Change events invalidate stale values. |
| Export and restore a large backup | Track throughput by phase, peak memory, and completion after the last asset. Use streams and bounded batches. Avoid copying or recursively validating the whole file. |

Trace repeated requests to their callers. Remove unnecessary reads, batch the fields still needed, then share identical in-flight requests where useful. For each cache, define its key, what invalidates it, and when entries leave memory. TTLs and batch intervals tried in one session are workload-specific.

## 5. Make code and screens easy to follow

- **Structure.** The user favors object-oriented design and single responsibilities. Group related state and lifecycle operations in classes, such as a restore stage or storage domain. Extract independent decisions into small, clearly named functions. Avoid pass-through wrappers, duplicate interfaces, and domain-specific exceptions in shared query code.
- **Names and comments.** Let directories and classes supply context so names stay short. Write new function comments in TSDoc with English as the source and a complete, concise Korean translation. Explain when to call the function, its parameters, return value, and pitfalls. Add an `@example` when usage is hard to infer. Leave implementation history and self-praise out of comments.
- **Mobile UI.** Reserve space for the main input and common actions. Remove duplicate titles, stacked panels, and excess padding. Expanding a menu should leave the selection alone. Verify that Back returns to the original chat. Check desktop layouts, narrow windows, and both light and dark themes after mobile changes.

## 6. Verify and hand off the work

- Place contract tests directly under [tests/storage](../../tests/storage/). Use [describeSqlStorage and withSqlStorage](../../tests/storage/helpers/storageDrivers.ts) with real databases. Reserve driver subdirectories for engine-specific behavior. Report which drivers ran and which were skipped.
- Reproduce the user's steps in [UI end-to-end tests](../../tests/playwright/). For a bot creation bug, create the bot through the UI, check that the sidebar updates, and reopen it. Creating it through an API or injecting an error response can bypass the failing step.
- For a review, read the diff and callers. Look for data loss, weaker types, duplicate requests, and behavior changes. Distinguish lint, TypeScript checks, Svelte checks, builds, automated tests, and device reproduction. State clearly when an Android report was checked only on desktop.
- When asked to commit, separate independent fixes from structural changes. For a PR, follow the [repository template](../../.github/pull_request_template.md). Describe the reason, user-visible impact, verification, and remaining risks. Leave out internal process details and competition with other contributors.

**Completion report.** Give the reproduction conditions, cause, change and rationale, tested environments, results, and unverified scope. Support performance claims with before-and-after measurements taken under the same conditions.
