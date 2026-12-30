# Docker Deployment Guide

[English](docker.md) | [한국어](docker.ko.md)

This guide covers every supported way to run HaejeokRisuAI with Docker, from a one-line install to direct `docker compose` usage, updates, backups, and the full `HAEJEOK_*` environment variable reference.

## Choose Your Setup

| Goal | Recommended Method | Included Services |
| --- | --- | --- |
| Fastest setup without cloning the repo | [`install.sh`](#1-one-line-quick-install-installsh) | Prebuilt image + PostgreSQL + RustFS + restic |
| Direct `docker compose` control | [`docker-compose.yml`](#2-run-directly-with-docker-compose) | Prebuilt image + PostgreSQL + RustFS + optional restic |
| Domain, automatic HTTPS (Caddy), DDNS, or reverse proxy | [`./risuai.sh install`](#3-domain-https-ddns-and-reverse-proxy-risuaish) | Local source build (Node/Static) + PostgreSQL + RustFS + Caddy/DDNS |
| Local dev storage only | [`docker-compose.dev.yml`](#4-local-development-storage-only) | PostgreSQL + RustFS (run `pnpm dev` / `pnpm runserver` on host) |

> [!NOTE]
> Only the two user-facing Compose files (`docker-compose.yml` and `docker-compose.dev.yml`) live at the repository root. Internal overlays used by `risuai.sh` live under [`deploy/rustfs/compose/`](../deploy/rustfs/compose/).

---

## Prerequisites

- **Docker Engine** or **Docker Desktop**
- **Docker Compose v2** (verify with `docker compose version`)

---

## 1. One-Line Quick Install (`install.sh`)

Run HaejeokRisuAI using the prebuilt `ubfaole9/risuai` image without cloning the repository:

```sh
curl -fsSL https://raw.githubusercontent.com/nevaeh5379/HaejeokRisuAI/main/install.sh | sh
```

By default this prepares `~/haejeok-risuai` with `docker-compose.yml`, `backup.sh`, and a `.env` file populated with random credentials, then starts the stack on `http://localhost:6001`.

See [Quick Docker Install Guide](../deploy/quick/README.md) for installer variables and `backup.sh` details.

---

## 2. Run Directly with `docker compose`

If you cloned the repository and want to manage `.env` and `docker-compose.yml` directly:

### Step 1: Create `.env`

```sh
cp .env.example .env
chmod 600 .env
```

Generate strong random secrets (e.g. `openssl rand -hex 32`) and set at least these four values in `.env`:

```env
POSTGRES_PASSWORD=<generated-password>
RUSTFS_ACCESS_KEY=risuai-<generated-key>
RUSTFS_SECRET_KEY=<generated-secret>
RESTIC_PASSWORD=<generated-backup-password>
```

> [!IMPORTANT]
> `POSTGRES_PASSWORD`, `RUSTFS_ACCESS_KEY`, and `RUSTFS_SECRET_KEY` are initialized into the persistent volumes on first start. Keep them backed up and do not change them casually after initialization.

### Step 2: Start and Verify

```sh
docker compose up -d
docker compose ps
docker compose logs -f risuai
```

Default endpoints are bound to loopback (`127.0.0.1`) only:

- **HaejeokRisuAI**: `http://localhost:6001`
- **RustFS S3 API**: `http://127.0.0.1:9000`
- **RustFS Console**: `http://127.0.0.1:9001`
- **PostgreSQL**: Private to the Compose network (no host port exposed)

### Step 3: Switch Image Channels and Update

`ubfaole9/risuai` publishes multi-arch (`amd64` / `arm64`) images under:

| Tag | Meaning |
| --- | --- |
| `latest` | Latest stable release (default) |
| `develop` | Latest development build from `main` |
| `v26.12.1`, `b8502`, etc. | Pinned release or build tag |

To switch channels, update `HAEJEOK_IMAGE_TAG` in `.env` and recreate the app container:

```sh
docker compose pull risuai && docker compose up -d --no-deps risuai
```

To update the full stack (if upgrading from an older `.env`, rename `RISUAI_IMAGE_TAG` and `RISUAI_PORT` to `HAEJEOK_IMAGE_TAG` and `HAEJEOK_PORT` first):

```sh
docker compose pull && docker compose up -d
```

### Common Management Commands

```sh
docker compose ps                  # Check container and health status
docker compose logs -f risuai      # Follow application logs
docker compose stop                # Stop containers (keeps volumes/data)
docker compose up -d               # Start stopped stack
docker compose down                # Remove containers/networks (keeps volumes)
```

> [!WARNING]
> Never run `docker compose down -v` unless you intend to permanently delete your PostgreSQL and RustFS data volumes.

---

## 3. Domain, HTTPS, DDNS, and Reverse Proxy (`risuai.sh`)

For automatic HTTPS via Caddy, LAN exposure, Cloudflare/dynv6 DDNS, external reverse proxy integration, or a static browser-only build, use the guided installer:

```sh
./risuai.sh install
```

See [Advanced Docker Deployment Guide](../deploy/rustfs/README.md) for all modes, flags, and lifecycle commands.

---

## 4. Local Development Storage Only

To run PostgreSQL and RustFS in Docker while running the Node backend (`pnpm runserver`) and frontend (`pnpm dev`) directly on your host:

```sh
cp .env.dev.example .env.dev
docker compose --env-file .env.dev -f docker-compose.dev.yml up -d
```

Load `.env.dev` before starting the host Node server (or run `./risuai.sh dev node` to launch both storage and server together):

```sh
set -a && . ./.env.dev && set +a
pnpm runserver

# In another terminal, start the Vite dev server pointing at port 6002
VITE_NODE_SERVER=true VITE_BACKEND_URL=http://127.0.0.1:6002 pnpm dev
```

Default dev ports (`127.0.0.1:5433` for PostgreSQL, `127.0.0.1:9100` / `9101` for RustFS) are offset so they do not conflict with a production stack.

---

## Persistent Data and Backups

With `docker-compose.yml`, persistent state lives in:

- `./save/`: Authentication state, server config, and local assets
- `postgres-data` volume: PostgreSQL database
- `rustfs-data` volume: RustFS S3 object storage

`docker-compose.yml` includes a `restic` service under the `backup` profile. `install.sh` installs `backup.sh` into `~/haejeok-risuai`; for a cloned repository, copy `deploy/quick/backup.sh` next to `docker-compose.yml` and `.env` and run `./backup.sh`. See the [Backup section of the Quick Docker Guide](../deploy/quick/README.md#backups) for details.

---

## Environment Variable Reference

All application-specific environment variables use the `HAEJEOK_` prefix (`HAEJEOK_VITE_` for client-exposed Vite build variables). Standard runtime variables (`PORT`, `DATABASE_URL`, `TRUST_PROXY`, `DB_VENDOR`) and third-party container/SDK variables (`POSTGRES_*`, `RUSTFS_*`, `RESTIC_*`, `AWS_*`) keep their standard names.

> [!NOTE]
> `docker-compose.yml` only forwards variables explicitly listed under `services.risuai.environment`. To pass additional server tuning variables (such as `HAEJEOK_POSTGRES_JSON_BODY_LIMIT` or `HAEJEOK_HYPA_QUERY_CACHE_MB`), add them under `services.risuai.environment` (or in a `docker-compose.override.yml`).

### Docker Compose & Deployment

| Variable | Default | Description |
| --- | --- | --- |
| `HAEJEOK_IMAGE_TAG` | `latest` | `ubfaole9/risuai` image tag (`latest`, `develop`, or pinned tag) |
| `HAEJEOK_PORT` | `6001` | Host port bound to the application |
| `POSTGRES_PASSWORD` | *(required)* | Password for the `risuai` PostgreSQL user |
| `RUSTFS_ACCESS_KEY` | *(required)* | RustFS S3 access key |
| `RUSTFS_SECRET_KEY` | *(required)* | RustFS S3 secret key |
| `RUSTFS_API_PORT` | `9000` | Host port for RustFS S3 API |
| `RUSTFS_CONSOLE_PORT` | `9001` | Host port for RustFS Web Console |
| `RESTIC_PASSWORD` | *(required for backup)* | Encryption password for the restic repository |
| `RESTIC_REPOSITORY` | `/repository` | Local path or remote URI for restic backups |

### General Server

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `6001` | Internal Node server listening port |
| `TRUST_PROXY` | `0` (`1` in `docker-compose.yml`) | Reverse-proxy trust setting (`1`, `true`, `uniquelocal`, etc.) |
| `HAEJEOK_SAVE_PATH` | `./save` | Persistent server state directory |
| `HAEJEOK_LOG_LEVEL` | `info` | Server log level (`trace`, `debug`, `info`, `warning`, `error`, `fatal`) |
| `HAEJEOK_SAFE_MODE` | *(disabled)* | Set to `1` to inject the safe-mode flag |
| `HAEJEOK_HOST` | `127.0.0.1` | Bind host for native/Termux deployments |

### Database (PostgreSQL / SQL)

| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_URL` | *(empty)* | PostgreSQL connection URL (makes DB UI settings read-only) |
| `DB_VENDOR` | auto (`postgres`) | Explicit SQL vendor (`postgres`, `oracle`, `azure`) |
| `HAEJEOK_POSTGRES_ENABLED` | `true` | Set to `false` to disable PostgreSQL |
| `HAEJEOK_POSTGRES_BOOTSTRAP_URL` | *(empty)* | Seeds editable PostgreSQL config on first start |
| `HAEJEOK_POSTGRES_POOL_MAX` | `10` | Maximum PostgreSQL connection pool size |
| `HAEJEOK_POSTGRES_JSON_BODY_LIMIT` | `1gb` | Decompressed JSON body limit for large SQL/migration RPCs |
| `HAEJEOK_STORAGE_CONNECT_TIMEOUT_MS` | `30000` | Initial DB connection wait timeout (ms) |
| `HAEJEOK_STORAGE_STARTUP_TIMEOUT_MS` | `180000` | Hard timeout for full storage startup (ms) |
| `HAEJEOK_STORAGE_STARTUP_HEARTBEAT_MS` | `10000` | Startup progress log interval (ms) |
| `HAEJEOK_SQL_BATCH_ROWS` | `1000` | Bounded batch size for bulk SQL inserts |

### S3 / RustFS Object Storage & Migration

| Variable | Default | Description |
| --- | --- | --- |
| `HAEJEOK_STORAGE_TYPE` | `fs` | Asset storage backend (`fs`, `s3`, `azuresql`) |
| `HAEJEOK_S3_ENABLED` | `false` | Set to `true` to enable env-managed S3 storage |
| `HAEJEOK_S3_ENDPOINT` | *(empty)* | S3 endpoint URL (e.g. `http://rustfs:9000`) |
| `HAEJEOK_S3_BUCKET` | `risuai-assets` | Target S3 bucket name |
| `HAEJEOK_S3_ACCESS_KEY_ID` | *(empty)* | S3 access key (falls back to `AWS_ACCESS_KEY_ID`, `RUSTFS_ACCESS_KEY`) |
| `HAEJEOK_S3_SECRET_ACCESS_KEY` | *(empty)* | S3 secret key (falls back to `AWS_SECRET_ACCESS_KEY`, `RUSTFS_SECRET_KEY`) |
| `HAEJEOK_S3_REGION` | `us-east-1` | S3 region (falls back to `AWS_REGION`) |
| `HAEJEOK_S3_FORCE_PATH_STYLE` | `true` | Path-style addressing (required for RustFS/MinIO) |
| `HAEJEOK_S3_AUTO_CREATE_BUCKET` | `true` | Automatically create the bucket if missing |
| `HAEJEOK_S3_BOOTSTRAP_ENDPOINT` | *(empty)* | Seeds editable S3 config endpoint on first start |
| `HAEJEOK_S3_BOOTSTRAP_BUCKET` | `risuai-assets` | Bootstrap S3 bucket name |
| `HAEJEOK_S3_BOOTSTRAP_KEY` | *(empty)* | Bootstrap S3 access key |
| `HAEJEOK_S3_BOOTSTRAP_SECRET` | *(empty)* | Bootstrap S3 secret key |
| `HAEJEOK_S3_MAX_SOCKETS` | `max(16, 2 × concurrency)` | Max HTTP keep-alive sockets per S3 host |
| `HAEJEOK_S3_BULK_UPLOAD_CONCURRENCY` | `12` | Concurrency for bulk S3 uploads |
| `HAEJEOK_MIGRATE_CONCURRENCY` | `4` | Worker count for local↔S3 asset migration |
| `HAEJEOK_MIGRATE_SKIP_EXISTS_CHECK` | `0` | Set to `1` or `true` to skip `ListObjectsV2` existence checks |

### Backup, Proxy & Memory Tuning

| Variable | Default | Description |
| --- | --- | --- |
| `HAEJEOK_BACKUP_ASSET_CATALOG_BATCH_SIZE` | `256` | SQL asset catalog batch size during local backup restore |
| `HAEJEOK_RESTORE_MAX_OPEN_FILES` | `64` | Max concurrent open files during bulk restore |
| `HAEJEOK_BULK_READ_PREFETCH_CONCURRENCY` | default | Concurrency for bulk read prefetch |
| `HAEJEOK_PROXY_MAX_JOBS` | `16` | Max concurrent proxy stream jobs |
| `HAEJEOK_PROXY_PENDING_EVENTS` | `128` | Max queued events per proxy stream job |
| `HAEJEOK_PROXY_PENDING_BYTES` | `524288` | Max queued bytes per proxy stream job |
| `HAEJEOK_HYPA_QUERY_CACHE_ENTRIES` | `1024` | Max entries in HypaMemory query embedding cache |
| `HAEJEOK_HYPA_QUERY_CACHE_MB` | `16` | Max memory (MB) for HypaMemory query cache |
| `HAEJEOK_VECTOR_INDEX_MAX_MB` | `128` | Max memory (MB) per vector index |
| `HAEJEOK_VECTOR_INDEX_TOTAL_MAX_MB` | `256` | Max total memory (MB) across vector indexes |
| `HAEJEOK_VECTOR_INDEX_DISK_MAX_MB` | `2048` | Max persisted disk size (MB) for vector indexes |

### Build & Frontend (`HAEJEOK_VITE_*`)

| Variable | Default | Description |
| --- | --- | --- |
| `HAEJEOK_BUILD_NUMBER` | git commit count | Build number injected at build time |
| `HAEJEOK_VITE_LEGAL_CONFIGURED` | *(empty)* | Set to `TRUE` when legal notices are configured |
| `HAEJEOK_VITE_STABLE_TAG` | *(empty)* | Stable release tag (e.g. `v26.12.1`) |
| `HAEJEOK_VITE_LITE` | `FALSE` | Set to `TRUE` to enable Lite UI mode |

---

## Troubleshooting

- **`Set POSTGRES_PASSWORD` or missing variable error**: Copy `.env.example` to `.env` and fill in the required credentials before running `docker compose up -d`.
- **Port already in use**: Change `HAEJEOK_PORT`, `RUSTFS_API_PORT`, or `RUSTFS_CONSOLE_PORT` in `.env` and rerun `docker compose up -d`.
- **Temporary `503 storage_unavailable` on startup**: Normal while PostgreSQL schema initialization or migrations are running. Watch `docker compose logs -f risuai` and increase `HAEJEOK_STORAGE_STARTUP_TIMEOUT_MS` on slower disks.
- **Behind a reverse proxy**: Forward WebSocket headers (`Upgrade`, `Connection`) and `X-Forwarded-For` / `X-Forwarded-Proto` to `http://127.0.0.1:6001`. `docker-compose.yml` enables `TRUST_PROXY=1` by default.
