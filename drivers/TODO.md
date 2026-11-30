# Storage Drivers TODO

All storage drivers must implement `IStorageDriver` (`shared/storage/driverSpi.ts`) and return an `ISqlStorage` instance (`shared/storage/sqlStorage.ts`) that passes `drivers/conformance/`.

## Official Built-in Drivers

- [x] **PostgreSQL** (`drivers/postgres/`) — Implemented & verified against PostgreSQL 17.
- [ ] **SQLite** (`drivers/sqlite/`) — Re-implement on top of `ISqlStorage` + `IStorageDriver`:
  - [ ] Web (SQLite WASM + OPFS, runs inside Dedicated Web Worker)
  - [ ] Tauri (Linux, macOS, Windows)
  - [ ] Android / Capacitor (optimized for <= 4GB RAM)

## Optional / Additional Drivers

- [ ] **Oracle Database** (`drivers/oracle/`) — Re-implement on top of `ISqlStorage` + `IStorageDriver`.
- [ ] **Azure SQL** (`drivers/azure/`) — Re-implement on top of `ISqlStorage` + `IStorageDriver`.
