# Docker 실행 가이드

[English](docker.md) | [한국어](docker.ko.md)

HaejeokRisuAI를 Docker로 실행하는 방법을 정리한 문서입니다. 환경에 맞는 실행 방식을 고른 뒤 `.env` 설정, 업데이트, 백업, 환경변수 옵션까지 이 문서에서 바로 확인할 수 있습니다.

## 실행 방식 고르기

| 상황 | 추천 방식 | 포함 구성 |
| --- | --- | --- |
| 저장소를 받지 않고 가장 빨리 띄우고 싶을 때 | [`install.sh`](#1-간편-설치-installsh) | 공식 이미지 + PostgreSQL + RustFS + restic |
| `docker compose`로 직접 설정을 관리하고 싶을 때 | [`docker-compose.yml`](#2-docker-compose로-직접-실행하기) | 공식 이미지 + PostgreSQL + RustFS + restic(선택) |
| 도메인, 자동 HTTPS(Caddy), DDNS, 리버스 프록시까지 한 번에 설정할 때 | [`./risuai.sh install`](#3-도메인--https--ddns--리버스-프록시-risuaish) | 소스 빌드(Node/정적 웹) + PostgreSQL + RustFS + Caddy/DDNS |
| 로컬에서 개발할 때 DB와 S3만 Docker로 띄우고 싶을 때 | [`docker-compose.dev.yml`](#4-로컬-개발용-db와-s3만-실행하기) | PostgreSQL + RustFS (앱은 호스트에서 `pnpm dev` / `pnpm runserver`) |

> [!NOTE]
> 저장소 루트에는 사용자가 직접 실행하는 `docker-compose.yml`과 `docker-compose.dev.yml` 두 파일만 두었습니다. `risuai.sh`가 내부적으로 조합해 쓰는 세부 설정 파일은 [`deploy/rustfs/compose/`](../deploy/rustfs/compose/) 아래에 있습니다.

---

## 사전 준비

- **Docker Engine** 또는 **Docker Desktop**
- **Docker Compose v2** (`docker compose version`으로 설치 여부 확인)

---

## 1. 간편 설치 (`install.sh`)

저장소를 클론하지 않고 미리 빌드된 `ubfaole9/risuai` 이미지로 바로 실행할 때 사용합니다.

```sh
curl -fsSL https://raw.githubusercontent.com/nevaeh5379/HaejeokRisuAI/main/install.sh | sh
```

기본 경로인 `~/haejeok-risuai`에 `docker-compose.yml`, `backup.sh`, 무작위 비밀번호가 들어간 `.env` 파일을 만든 뒤 서비스를 바로 실행합니다. 설치가 끝나면 `http://localhost:6001`로 접속하면 됩니다.

설치 옵션과 `backup.sh` 사용법은 [빠른 Docker 설치 가이드](../deploy/quick/README.ko.md)를 참고하세요.

---

## 2. `docker compose`로 직접 실행하기

저장소를 클론한 뒤 `.env`와 `docker-compose.yml`을 직접 다루고 싶다면 아래 순서대로 진행합니다.

### 1단계: `.env` 파일 만들기

루트의 `.env.example`을 복사한 뒤 비밀번호를 안전한 무작위 값으로 바꿉니다.

```sh
cp .env.example .env
chmod 600 .env
```

무작위 비밀번호는 아래 명령으로 만들 수 있습니다.

```sh
openssl rand -hex 32
```

`.env`에서 최소한 다음 네 값은 꼭 바꿔야 합니다.

```env
POSTGRES_PASSWORD=<생성한-비밀번호>
RUSTFS_ACCESS_KEY=risuai-<생성한-키>
RUSTFS_SECRET_KEY=<생성한-시크릿>
RESTIC_PASSWORD=<생성한-백업-비밀번호>
```

> [!IMPORTANT]
> `POSTGRES_PASSWORD`, `RUSTFS_ACCESS_KEY`, `RUSTFS_SECRET_KEY`는 처음 실행할 때 데이터 볼륨에 그대로 기록됩니다. 한 번 띄운 뒤에는 임의로 바꾸지 말고 안전한 곳에 따로 백업해 두세요.

### 2단계: 실행 및 확인

```sh
docker compose up -d
docker compose ps
docker compose logs -f risuai
```

기본 포트는 모두 이 PC(`127.0.0.1`)에서만 접속할 수 있게 열립니다.

- **HaejeokRisuAI**: `http://localhost:6001`
- **RustFS S3 API**: `http://127.0.0.1:9000`
- **RustFS 웹 콘솔**: `http://127.0.0.1:9001`
- **PostgreSQL**: 외부 포트 미개방 (Docker 내부 네트워크에서만 통신)

### 3단계: 버전 채널 변경 및 업데이트

`ubfaole9/risuai` 이미지는 아래 태그를 제공합니다.

| 태그 | 설명 |
| --- | --- |
| `latest` | 최신 안정판 (기본값) |
| `develop` | `main` 브랜치 기준 최신 개발 빌드 |
| `v26.12.1`, `b8502` 등 | 특정 버전으로 고정 |

채널을 바꾸려면 `.env`의 `HAEJEOK_IMAGE_TAG` 값을 수정한 뒤 이미지를 새로 받아 앱 컨테이너만 다시 띄웁니다.

```sh
# 예: .env에서 HAEJEOK_IMAGE_TAG=develop 으로 바꾼 뒤 실행
docker compose pull risuai && docker compose up -d --no-deps risuai
```

전체 서비스를 최신 이미지로 업데이트할 때는 아래 명령을 실행합니다. 기존 `.env`에 예전 키(`RISUAI_IMAGE_TAG`, `RISUAI_PORT`)가 남아 있다면 먼저 `HAEJEOK_IMAGE_TAG`, `HAEJEOK_PORT`로 이름을 바꾼 뒤 실행하세요.

```sh
docker compose pull && docker compose up -d
```

### 자주 쓰는 명령어

```sh
docker compose ps                  # 컨테이너 상태 확인
docker compose logs -f risuai      # 앱 로그 실시간 보기
docker compose stop                # 컨테이너 중지 (데이터 유지)
docker compose up -d               # 중지한 서비스 다시 시작
docker compose down                # 컨테이너와 네트워크 제거 (데이터 볼륨 유지)
```

> [!WARNING]
> `docker compose down -v`를 실행하면 PostgreSQL과 RustFS 데이터 볼륨까지 완전히 지워집니다. 데이터를 처음부터 밀려는 경우가 아니라면 `-v` 옵션은 쓰지 마세요.

---

## 3. 도메인 · HTTPS · DDNS · 리버스 프록시 (`risuai.sh`)

자동 HTTPS(Caddy), LAN 접속 허용, Cloudflare/dynv6 DDNS, 외부 리버스 프록시 연동, 또는 브라우저 전용 정적 웹 배포가 필요하다면 대화형 설치 스크립트를 사용합니다.

```sh
./risuai.sh install
```

각 배포 모드와 포트 옵션, `start`/`stop`/`rebuild`/`doctor`/`db` 명령어는 [고급 Docker 배포 가이드](../deploy/rustfs/README.ko.md)를 참고하세요.

---

## 4. 로컬 개발용 DB와 S3만 실행하기

Node 서버(`pnpm runserver`)와 프론트엔드(`pnpm dev`)는 호스트에서 직접 띄우고, PostgreSQL과 RustFS만 Docker로 실행하려면 개발용 Compose 파일을 사용합니다.

```sh
cp .env.dev.example .env.dev
docker compose --env-file .env.dev -f docker-compose.dev.yml up -d
```

호스트에서 Node 서버를 띄울 때는 `.env.dev`를 함께 불러와야 합니다(또는 `./risuai.sh dev node`를 실행하면 개발용 스토리지와 서버를 한 번에 띄울 수 있습니다).

```sh
set -a && . ./.env.dev && set +a
pnpm runserver

# 다른 터미널에서 프론트엔드 개발 서버 실행 (포트 6002 백엔드 연결)
VITE_NODE_SERVER=true VITE_BACKEND_URL=http://127.0.0.1:6002 pnpm dev
```

운영용 스택과 포트가 겹치지 않도록 PostgreSQL은 `127.0.0.1:5433`, RustFS API는 `127.0.0.1:9100`, RustFS 콘솔은 `127.0.0.1:9101`로 열립니다.

---

## 데이터 저장 위치와 백업

`docker-compose.yml`로 실행했을 때 데이터가 쌓이는 위치는 다음과 같습니다.

- `./save/`: 로그인 인증 정보, 서버 설정 파일, 로컬 에셋
- `postgres-data` 볼륨: PostgreSQL 데이터베이스
- `rustfs-data` 볼륨: RustFS S3 오브젝트 스토리지

`docker-compose.yml`에는 `backup` 프로필로 `restic` 서비스가 들어 있습니다. 간편 설치(`install.sh`) 시 `~/haejeok-risuai/backup.sh`가 함께 설치되며, 저장소를 클론해 직접 실행하는 경우에는 `deploy/quick/backup.sh`를 루트(`docker-compose.yml`과 `.env` 옆)로 복사해 `./backup.sh`를 실행하면 앱 일시 중지 → `pg_dump` 생성 → `save/`·RustFS·덤프 암호화 백업 → 서비스 재시작 순서로 자동 처리됩니다. 자세한 내용은 [빠른 Docker 설치 가이드의 백업 항목](../deploy/quick/README.ko.md#백업)을 참고하세요.

---

## 환경변수 목록

HaejeokRisuAI 전용 환경변수는 모두 `HAEJEOK_`로 시작합니다(브라우저 번들에 포함되는 Vite 변수는 `HAEJEOK_VITE_`). `PORT`, `DATABASE_URL`, `TRUST_PROXY` 같은 범용 변수와 `POSTGRES_*`, `RUSTFS_*`, `RESTIC_*`, `AWS_*` 같은 외부 서비스 변수는 원래 이름을 그대로 사용합니다.

> [!NOTE]
> `docker-compose.yml`은 `services.risuai.environment`에 명시된 변수만 `.env`에서 컨테이너로 전달합니다. 아래 표의 추가 서버 튜닝 변수(예: `HAEJEOK_POSTGRES_JSON_BODY_LIMIT`, `HAEJEOK_HYPA_QUERY_CACHE_MB` 등)를 적용하려면 `docker-compose.yml` 또는 `docker-compose.override.yml`의 `services.risuai.environment`에 직접 추가하세요.

### Docker Compose 및 배포

| 변수명 | 기본값 | 설명 |
| --- | --- | --- |
| `HAEJEOK_IMAGE_TAG` | `latest` | 사용할 `ubfaole9/risuai` 이미지 태그 (`latest`, `develop`, 특정 버전) |
| `HAEJEOK_PORT` | `6001` | 호스트에 열 앱 포트 |
| `POSTGRES_PASSWORD` | *(필수)* | PostgreSQL `risuai` 계정 비밀번호 |
| `RUSTFS_ACCESS_KEY` | *(필수)* | RustFS S3 액세스 키 |
| `RUSTFS_SECRET_KEY` | *(필수)* | RustFS S3 시크릿 키 |
| `RUSTFS_API_PORT` | `9000` | 호스트에 열 RustFS S3 API 포트 |
| `RUSTFS_CONSOLE_PORT` | `9001` | 호스트에 열 RustFS 웹 콘솔 포트 |
| `RESTIC_PASSWORD` | *(백업 시 필수)* | restic 백업 암호화 비밀번호 |
| `RESTIC_REPOSITORY` | `/repository` | restic 백업 저장소 경로 또는 원격 주소 |

### 서버 일반

| 변수명 | 기본값 | 설명 |
| --- | --- | --- |
| `PORT` | `6001` | 컨테이너/Node 서버 내부 포트 |
| `TRUST_PROXY` | `0` (`docker-compose.yml`에서는 `1`) | 리버스 프록시 헤더 신뢰 설정 (`1`, `true`, `uniquelocal` 등) |
| `HAEJEOK_SAVE_PATH` | `./save` | 서버 데이터 저장 폴더 경로 |
| `HAEJEOK_LOG_LEVEL` | `info` | 서버 로그 출력 단계 (`trace`, `debug`, `info`, `warning`, `error`, `fatal`) |
| `HAEJEOK_SAFE_MODE` | *(꺼짐)* | `1`로 설정하면 안전 모드 활성화 |
| `HAEJEOK_HOST` | `127.0.0.1` | 네이티브/Termux 실행 시 바인딩할 호스트 주소 |

### 데이터베이스 (PostgreSQL / SQL)

| 변수명 | 기본값 | 설명 |
| --- | --- | --- |
| `DATABASE_URL` | *(비어 있음)* | PostgreSQL 접속 주소 (지정하면 웹 설정 화면의 DB 항목은 읽기 전용으로 잠김) |
| `DB_VENDOR` | 자동 감지 (`postgres`) | 사용할 SQL DB 종류 직접 지정 (`postgres`, `oracle`, `azure`) |
| `HAEJEOK_POSTGRES_ENABLED` | `true` | `false`로 설정하면 PostgreSQL 사용 안 함 |
| `HAEJEOK_POSTGRES_BOOTSTRAP_URL` | *(비어 있음)* | 처음 실행할 때 DB 설정 파일에 채워 넣을 초기 접속 주소 |
| `HAEJEOK_POSTGRES_POOL_MAX` | `10` | PostgreSQL 커넥션 풀 최대 개수 |
| `HAEJEOK_POSTGRES_JSON_BODY_LIMIT` | `1gb` | 대용량 SQL 요청/마이그레이션 JSON 본문 크기 제한 |
| `HAEJEOK_STORAGE_CONNECT_TIMEOUT_MS` | `30000` | 초기 DB 연결 대기 시간 제한 (ms) |
| `HAEJEOK_STORAGE_STARTUP_TIMEOUT_MS` | `180000` | 전체 저장소 초기화 최대 대기 시간 (ms) |
| `HAEJEOK_STORAGE_STARTUP_HEARTBEAT_MS` | `10000` | 초기화 진행 로그 출력 간격 (ms) |
| `HAEJEOK_SQL_BATCH_ROWS` | `1000` | SQL 일괄 삽입 시 한 번에 넣을 행 수 |

### S3 / RustFS 저장소 및 마이그레이션

| 변수명 | 기본값 | 설명 |
| --- | --- | --- |
| `HAEJEOK_STORAGE_TYPE` | `fs` | 에셋 저장 방식 (`fs`, `s3`, `azuresql`) |
| `HAEJEOK_S3_ENABLED` | `false` | `true`로 설정하면 환경변수로 S3 저장소 활성화 |
| `HAEJEOK_S3_ENDPOINT` | *(비어 있음)* | S3 엔드포인트 주소 (예: `http://rustfs:9000`) |
| `HAEJEOK_S3_BUCKET` | `risuai-assets` | 사용할 S3 버킷 이름 |
| `HAEJEOK_S3_ACCESS_KEY_ID` | *(비어 있음)* | S3 액세스 키 (비어 있으면 `AWS_ACCESS_KEY_ID`, `RUSTFS_ACCESS_KEY` 사용) |
| `HAEJEOK_S3_SECRET_ACCESS_KEY` | *(비어 있음)* | S3 시크릿 키 (비어 있으면 `AWS_SECRET_ACCESS_KEY`, `RUSTFS_SECRET_KEY` 사용) |
| `HAEJEOK_S3_REGION` | `us-east-1` | S3 리전 (비어 있으면 `AWS_REGION` 사용) |
| `HAEJEOK_S3_FORCE_PATH_STYLE` | `true` | Path-style 주소 사용 여부 (RustFS/MinIO에서는 `true` 필요) |
| `HAEJEOK_S3_AUTO_CREATE_BUCKET` | `true` | 버킷이 없을 때 자동 생성 여부 |
| `HAEJEOK_S3_BOOTSTRAP_ENDPOINT` | *(비어 있음)* | 처음 실행할 때 S3 설정 파일에 채워 넣을 초기 엔드포인트 주소 |
| `HAEJEOK_S3_BOOTSTRAP_BUCKET` | `risuai-assets` | 초기 설정용 버킷 이름 |
| `HAEJEOK_S3_BOOTSTRAP_KEY` | *(비어 있음)* | 초기 설정용 액세스 키 |
| `HAEJEOK_S3_BOOTSTRAP_SECRET` | *(비어 있음)* | 초기 설정용 시크릿 키 |
| `HAEJEOK_S3_MAX_SOCKETS` | `max(16, 2 × 동시 작업 수)` | S3 호스트당 최대 HTTP 연결 수 |
| `HAEJEOK_S3_BULK_UPLOAD_CONCURRENCY` | `12` | 대량 업로드 동시 요청 수 |
| `HAEJEOK_MIGRATE_CONCURRENCY` | `4` | 로컬↔S3 파일 옮기기 동시 작업 수 |
| `HAEJEOK_MIGRATE_SKIP_EXISTS_CHECK` | `0` | `1` 또는 `true`로 설정하면 마이그레이션 중 기존 파일 존재 여부 확인 생략 |

### 백업 · 프록시 · 메모리 튜닝

| 변수명 | 기본값 | 설명 |
| --- | --- | --- |
| `HAEJEOK_BACKUP_ASSET_CATALOG_BATCH_SIZE` | `256` | 로컬 백업 복원 시 SQL 에셋 목록에 한 번에 기록할 묶음 크기 |
| `HAEJEOK_RESTORE_MAX_OPEN_FILES` | `64` | 대량 복원 중 동시에 열 수 있는 파일 개수 제한 |
| `HAEJEOK_BULK_READ_PREFETCH_CONCURRENCY` | 기본값 | 대량 읽기 시 미리 불러오기 동시 작업 수 |
| `HAEJEOK_PROXY_MAX_JOBS` | `16` | 동시에 처리할 프록시 스트림 작업 수 제한 |
| `HAEJEOK_PROXY_PENDING_EVENTS` | `128` | 프록시 스트림 작업당 대기 이벤트 버퍼 제한 |
| `HAEJEOK_PROXY_PENDING_BYTES` | `524288` | 프록시 스트림 작업당 대기 버퍼 크기 제한 (바이트) |
| `HAEJEOK_HYPA_QUERY_CACHE_ENTRIES` | `1024` | HypaMemory 쿼리 임베딩 캐시 최대 개수 |
| `HAEJEOK_HYPA_QUERY_CACHE_MB` | `16` | HypaMemory 쿼리 캐시 최대 메모리 (MB) |
| `HAEJEOK_VECTOR_INDEX_MAX_MB` | `128` | 벡터 인덱스 1개당 메모리 제한 (MB) |
| `HAEJEOK_VECTOR_INDEX_TOTAL_MAX_MB` | `256` | 전체 벡터 인덱스 메모리 합계 제한 (MB) |
| `HAEJEOK_VECTOR_INDEX_DISK_MAX_MB` | `2048` | 벡터 인덱스 디스크 저장 용량 제한 (MB) |

### 빌드 및 프론트엔드 (`HAEJEOK_VITE_*`)

| 변수명 | 기본값 | 설명 |
| --- | --- | --- |
| `HAEJEOK_BUILD_NUMBER` | git 커밋 수 | 빌드에 넣을 빌드 번호 (Docker 빌드 인자) |
| `HAEJEOK_VITE_LEGAL_CONFIGURED` | *(비어 있음)* | `TRUE`로 설정하면 약관/법적 고지 확인 화면 건너뛰기 |
| `HAEJEOK_VITE_STABLE_TAG` | *(비어 있음)* | 안정판 릴리스 태그 (예: `v26.12.1`) |
| `HAEJEOK_VITE_LITE` | `FALSE` | `TRUE`로 설정하면 경량(Lite) UI 모드 사용 |

---

## 문제 해결

- **`Set POSTGRES_PASSWORD` 같은 오류로 `docker compose up`이 실패할 때**: `.env` 파일이 없거나 필수 비밀번호가 비어 있어서 발생하는 오류입니다. `.env.example`을 `.env`로 복사하고 값을 채운 뒤 다시 실행하세요.
- **포트 충돌 (`address already in use`)이 날 때**: `.env`에서 `HAEJEOK_PORT`, `RUSTFS_API_PORT`, `RUSTFS_CONSOLE_PORT`를 다른 번호로 바꾸고 `docker compose up -d`를 다시 실행하세요.
- **처음 켤 때 `503 storage_unavailable`가 잠깐 뜰 때**: PostgreSQL 테이블 초기화나 마이그레이션이 진행 중일 때 나오는 정상 응답입니다. `docker compose logs -f risuai`로 끝났는지 확인하고, 디스크가 느린 환경이라면 `HAEJEOK_STORAGE_STARTUP_TIMEOUT_MS` 값을 늘려 주세요.
- **외부 리버스 프록시(Nginx, Caddy 등) 뒤에 둘 때**: 프록시에서 `http://127.0.0.1:6001`로 WebSocket 헤더(`Upgrade`, `Connection`)와 `X-Forwarded-For`, `X-Forwarded-Proto`를 함께 넘기도록 설정하세요. `docker-compose.yml`은 기본적으로 `TRUST_PROXY=1`이 켜져 있습니다.
