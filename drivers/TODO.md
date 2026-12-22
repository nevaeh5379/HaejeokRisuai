# Storage Drivers TODO

All storage drivers must implement `IStorageDriver` (`shared/storage/driverSpi.ts`) and return an `ISqlStorage` instance (`shared/storage/sqlStorage.ts`) that passes `drivers/conformance/`.

## Official Built-in Drivers

- [x] **PostgreSQL** (`drivers/postgres/`) — Implemented & verified against PostgreSQL 17.
- [x] **SQLite** (`drivers/sqlite/`) — Implemented on top of `ISqlStorage` + `IStorageDriver` (`SqliteStorage` + platform adapters) and verified against real SQLite:
  - [x] Web (`adapters/wasmAdapter.ts` — SQLite WASM + OPFS, runs inside Dedicated Web Worker)
  - [x] Tauri (`adapters/tauriAdapter.ts` — Linux, macOS, Windows via `@tauri-apps/plugin-sql`)
  - [x] Android / Capacitor (`adapters/capacitorAdapter.ts` — low-memory PRAGMAs for <= 4GB RAM)
  - [x] Node (`adapters/nodeAdapter.ts` — built-in `node:sqlite`, conformance-verified)

## Optional / Additional Drivers

- [ ] **Oracle Database** (`drivers/oracle/`) — Re-implement on top of `ISqlStorage` + `IStorageDriver`.
- [ ] **Azure SQL** (`drivers/azure/`) — Re-implement on top of `ISqlStorage` + `IStorageDriver`.
