# Docker 실행 가이드

[English](docker.md) | [한국어](docker.ko.md)

HaejeokRisuAI를 Docker로 실행할 때 상황에 맞는 설치 방식을 고르고, `.env` 설정부터 업데이트·백업·환경변수 튜닝까지 한 번에 참고할 수 있는 공식 안내서입니다.

## 어떤 방식을 고르면 되나요?

| 목적 | 권장 방식 | 구성 요소 |
| --- | --- | --- |
| 저장소 클론 없이 가장 빠르게 실행 | [`install.sh`](#1-원라인-빠른-설치-installsh) | 사전 빌드 이미지 + PostgreSQL + RustFS + restic |
| 직접 `docker compose`로 제어하며 실행 | [`docker-compose.yml`](#2-직접-docker-compose로-실행하기) | 사전 빌드 이미지 + PostgreSQL + RustFS + restic(선택) |
| 도메인, 자동 HTTPS(Caddy), DDNS, 리버스 프록시 연동 | [`./risuai.sh install`](#3-도메인--https--ddns--리버스-프록시-risuaish) | 소스 빌드(Node/Static) + PostgreSQL + RustFS + Caddy/DDNS |
| 로컬 코드 개발용 DB·S3만 띄우기 | [`docker-compose.dev.yml`](#4-로컬-개발용-스토리지만-띄우기) | PostgreSQL + RustFS (호스트에서 `pnpm dev` / `pnpm runserver`) |

> [!NOTE]
> 저장소 루트에는 사용자가 직접 다루는 `docker-compose.yml`과 `docker-compose.dev.yml` 두 개만 남겼습니다. `risuai.sh`가 내부적으로 조합하는 고급 오버레이 파일은 [`deploy/rustfs/compose/`](../deploy/rustfs/compose/) 아래에 있습니다.

---

## 사전 준비

- **Docker Engine** 또는 **Docker Desktop**
- **Docker Compose v2** (`docker compose version`으로 확인)

---

## 1. 원라인 빠른 설치 (`install.sh`)

저장소를 클론하지 않고 사전 빌드된 `ubfaole9/risuai` 이미지로 바로 띄우고 싶을 때 사용합니다.

```sh
curl -fsSL https://raw.githubusercontent.com/nevaeh5379/HaejeokRisuAI/main/install.sh | sh
```

기본적으로 `~/haejeok-risuai`에 `docker-compose.yml`, `backup.sh`, 무작위 비밀번호가 채워진 `.env`를 생성하고 스택을 시작합니다. 완료 후 `http://localhost:6001`로 접속하면 됩니다.

자세한 옵션과 `backup.sh` 사용법은 [빠른 Docker 설치 가이드](../deploy/quick/README.ko.md)를 참고하세요.

---

## 2. 직접 `docker compose`로 실행하기

저장소를 클론한 뒤 직접 `.env`와 `docker-compose.yml`을 관리하려는 경우 아래 순서대로 진행합니다.

### 1단계: `.env` 파일 생성

루트의 `.env.example`을 복사한 뒤 필수 비밀번호를 안전한 무작위 값으로 바꿉니다.

```sh
cp .env.example .env
chmod 600 .env
```

무작위 비밀번호는 다음 명령으로 생성할 수 있습니다.

```sh
openssl rand -hex 32
```

`.env`에서 최소한 아래 세 값은 반드시 변경해야 합니다.

```env
POSTGRES_PASSWORD=<생성한-비밀번호>
RUSTFS_ACCESS_KEY=risuai-<생성한-키>
RUSTFS_SECRET_KEY=<생성한-시크릿>
```

> [!IMPORTANT]
> `POSTGRES_PASSWORD`, `RUSTFS_ACCESS_KEY`, `RUSTFS_SECRET_KEY`는 최초 기동 시 볼륨에 초기화됩니다. 한 번 실행한 뒤에는 임의로 바꾸지 말고 안전하게 보관하세요.

### 2단계: 컨테이너 실행 및 확인

```sh
docker compose up -d
docker compose ps
docker compose logs -f risuai
```

기본 포트 매핑은 모두 루프백(`127.0.0.1`) 전용으로 열립니다.

- **HaejeokRisuAI**: `http://localhost:6001`
- **RustFS S3 API**: `http://127.0.0.1:9000`
- **RustFS 콘솔**: `http://127.0.0.1:9001`
- **PostgreSQL**: 호스트 외부 미노출 (Docker 내부 네트워크 전용)

### 3단계: 이미지 채널 변경 및 업데이트

`ubfaole9/risuai` 이미지는 다음 태그를 제공합니다.

| 태그 | 설명 |
| --- | --- |
| `latest` | 최신 안정판 (기본값) |
| `develop` | `main` 브랜치 기준 최신 개발 빌드 |
| `v26.12.1`, `b8502` 등 | 특정 릴리스/빌드 버전 고정 |

채널을 바꾸려면 `.env`의 `HAEJEOK_IMAGE_TAG`를 수정한 뒤 이미지를 다시 받아 재기동합니다.

```sh
# 예: .env에서 HAEJEOK_IMAGE_TAG=develop 설정 후
docker compose pull risuai && docker compose up -d --no-deps risuai
```

전체 스택을 최신 이미지로 업데이트할 때는 아래 명령을 사용합니다.

```sh
docker compose pull && docker compose up -d
```

### 자주 쓰는 관리 명령어

```sh
docker compose ps                  # 상태 및 헬스체크 확인
docker compose logs -f risuai      # 앱 로그 실시간 보기
docker compose stop                # 컨테이너 중지 (볼륨·데이터 유지)
docker compose up -d               # 중지된 스택 다시 시작
docker compose down                # 컨테이너·네트워크 제거 (데이터 볼륨 유지)
```

> [!WARNING]
> `docker compose down -v`는 PostgreSQL과 RustFS 데이터 볼륨까지 영구 삭제합니다. 데이터를 완전히 초기화하려는 경우가 아니면 `-v` 옵션을 붙이지 마세요.

---

## 3. 도메인 · HTTPS · DDNS · 리버스 프록시 (`risuai.sh`)

자동 HTTPS(Caddy), LAN 공개, Cloudflare/dynv6 DDNS, 외부 리버스 프록시 연동, 또는 브라우저 전용 정적 웹 배포가 필요하다면 안내형 설치 스크립트를 사용합니다.

```sh
./risuai.sh install
```

자세한 모드, 포트 옵션, `start`/`stop`/`rebuild`/`doctor`/`db` 명령어는 [고급 Docker 배포 가이드](../deploy/rustfs/README.ko.md)를 참고하세요.

---

## 4. 로컬 개발용 스토리지만 띄우기

호스트에서 Node 서버(`pnpm runserver`)와 프론트엔드(`pnpm dev`)를 직접 띄우고, PostgreSQL과 RustFS만 Docker로 실행하려면 개발용 Compose 파일을 사용합니다.

```sh
cp .env.dev.example .env.dev
docker compose -f docker-compose.dev.yml up -d
```

기본 호스트 포트는 PostgreSQL `127.0.0.1:5433`, RustFS API `127.0.0.1:9100`, RustFS 콘솔 `127.0.0.1:9101`로 운영 스택과 충돌하지 않게 분리되어 있습니다.

---

## 영구 데이터와 백업

`docker-compose.yml` 기준 영구 데이터 위치는 다음과 같습니다.

- `./save/`: 인증 정보, 서버 설정, 로컬 에셋
- `postgres-data` 볼륨: PostgreSQL 데이터베이스
- `rustfs-data` 볼륨: RustFS S3 오브젝트 스토리지

`docker-compose.yml`에는 `backup` 프로필로 `restic` 서비스가 포함되어 있습니다. 원라인 설치(`install.sh`)를 사용하면 함께 내려받는 `./backup.sh`가 앱 일시 중지 → `pg_dump` 생성 → `save/`·RustFS·덤프 암호화 백업 → 서비스 재시작까지 자동으로 처리합니다. 자세한 절차는 [빠른 Docker 설치 가이드의 백업 항목](../deploy/quick/README.ko.md#백업)을 참고하세요.

---

## 환경변수 레퍼런스

HaejeokRisuAI의 앱 고유 환경변수는 모두 `HAEJEOK_` 접두사를 사용합니다(브라우저 번들에 노출되는 Vite 변수는 `HAEJEOK_VITE_`). `PORT`, `DATABASE_URL`, `TRUST_PROXY` 같은 범용 표준 변수와 `POSTGRES_*`, `RUSTFS_*`, `RESTIC_*`, `AWS_*` 같은 서드파티 변수는 표준 이름을 그대로 유지합니다.

### Docker Compose 및 배포

| 변수명 | 기본값 | 설명 |
| --- | --- | --- |
| `HAEJEOK_IMAGE_TAG` | `latest` | 사용할 `ubfaole9/risuai` 이미지 태그 (`latest`, `develop`, 특정 버전) |
| `HAEJEOK_PORT` | `6001` | 호스트에 바인딩할 앱 포트 |
| `POSTGRES_PASSWORD` | *(필수)* | PostgreSQL `risuai` 계정 비밀번호 |
| `RUSTFS_ACCESS_KEY` | *(필수)* | RustFS S3 액세스 키 |
| `RUSTFS_SECRET_KEY` | *(필수)* | RustFS S3 시크릿 키 |
| `RUSTFS_API_PORT` | `9000` | 호스트에 바인딩할 RustFS S3 API 포트 |
| `RUSTFS_CONSOLE_PORT` | `9001` | 호스트에 바인딩할 RustFS 콘솔 포트 |
| `RESTIC_PASSWORD` | *(백업 시 필수)* | restic 백업 저장소 암호화 비밀번호 |
| `RESTIC_REPOSITORY` | `/repository` | restic 저장소 경로 또는 원격 URI |

### 서버 일반

| 변수명 | 기본값 | 설명 |
| --- | --- | --- |
| `PORT` | `6001` | 컨테이너/Node 서버 내부 리스닝 포트 |
| `TRUST_PROXY` | `0` (`docker-compose.yml`에서는 `1`) | 리버스 프록시 신뢰 설정 (`1`, `true`, `uniquelocal` 등) |
| `HAEJEOK_SAVE_PATH` | `./save` | 서버 영구 상태 디렉터리 경로 |
| `HAEJEOK_LOG_LEVEL` | `info` | 서버 로그 레벨 (`trace`, `debug`, `info`, `warning`, `error`, `fatal`) |
| `HAEJEOK_SAFE_MODE` | *(비활성)* | `1`로 설정 시 안전 모드 플래그 주입 |
| `HAEJEOK_HOST` | `127.0.0.1` | 네이티브/Termux 배포 시 바인딩 호스트 |

### 데이터베이스 (PostgreSQL / SQL)

| 변수명 | 기본값 | 설명 |
| --- | --- | --- |
| `DATABASE_URL` | *(비어 있음)* | PostgreSQL 연결 문자열 (설정 시 UI DB 설정은 읽기 전용) |
| `DB_VENDOR` | 자동 감지 (`postgres`) | SQL 벤더 명시 (`postgres`, `oracle`, `azure`) |
| `HAEJEOK_POSTGRES_ENABLED` | `true` | `false`로 설정 시 PostgreSQL 비활성화 |
| `HAEJEOK_POSTGRES_BOOTSTRAP_URL` | *(비어 있음)* | 최초 기동 시 편집 가능한 PG 설정 파일 시드 URL |
| `HAEJEOK_POSTGRES_POOL_MAX` | `10` | PostgreSQL 커넥션 풀 최대 크기 |
| `HAEJEOK_POSTGRES_JSON_BODY_LIMIT` | `1gb` | 대용량 SQL RPC/마이그레이션 JSON 본문 제한 |
| `HAEJEOK_STORAGE_CONNECT_TIMEOUT_MS` | `30000` | 초기 DB 연결 최대 대기 시간 (ms) |
| `HAEJEOK_STORAGE_STARTUP_TIMEOUT_MS` | `180000` | 전체 저장소 초기화 하드 타임아웃 (ms) |
| `HAEJEOK_STORAGE_STARTUP_HEARTBEAT_MS` | `10000` | 기동 진행 로그 출력 주기 (ms) |
| `HAEJEOK_SQL_BATCH_ROWS` | `1000` | SQL 일괄 삽입 배치 크기 |
| `HAEJEOK_SQL_OBJECT_CACHE` | `0` | `1`로 설정 시 프로세스 전역 객체 캐시 활성화 (메모리 사용 증가) |

### S3 / RustFS 오브젝트 스토리지 및 마이그레이션

| 변수명 | 기본값 | 설명 |
| --- | --- | --- |
| `HAEJEOK_STORAGE_TYPE` | `fs` | 에셋 저장소 유형 (`fs`, `s3`, `azuresql`) |
| `HAEJEOK_S3_ENABLED` | `false` | `true`로 설정 시 환경 관리 S3 활성화 |
| `HAEJEOK_S3_ENDPOINT` | *(비어 있음)* | S3 엔드포인트 URL (예: `http://rustfs:9000`) |
| `HAEJEOK_S3_BUCKET` | `risuai-assets` | 대상 S3 버킷명 |
| `HAEJEOK_S3_ACCESS_KEY_ID` | *(비어 있음)* | S3 액세스 키 (미설정 시 `AWS_ACCESS_KEY_ID`, `RUSTFS_ACCESS_KEY` 참조) |
| `HAEJEOK_S3_SECRET_ACCESS_KEY` | *(비어 있음)* | S3 시크릿 키 (미설정 시 `AWS_SECRET_ACCESS_KEY`, `RUSTFS_SECRET_KEY` 참조) |
| `HAEJEOK_S3_REGION` | `us-east-1` | S3 리전 (미설정 시 `AWS_REGION` 참조) |
| `HAEJEOK_S3_FORCE_PATH_STYLE` | `true` | Path-style 주소 사용 (RustFS/MinIO 필수) |
| `HAEJEOK_S3_AUTO_CREATE_BUCKET` | `true` | 버킷 미존재 시 자동 생성 |
| `HAEJEOK_S3_BOOTSTRAP_ENDPOINT` | *(비어 있음)* | 최초 기동 시 편집 가능한 S3 설정 시드 엔드포인트 |
| `HAEJEOK_S3_BOOTSTRAP_BUCKET` | `risuai-assets` | 시드 버킷명 |
| `HAEJEOK_S3_BOOTSTRAP_KEY` | *(비어 있음)* | 시드 액세스 키 |
| `HAEJEOK_S3_BOOTSTRAP_SECRET` | *(비어 있음)* | 시드 시크릿 키 |
| `HAEJEOK_S3_MAX_SOCKETS` | `max(16, 2 × concurrency)` | S3 HTTP keep-alive 호스트당 최대 소켓 수 |
| `HAEJEOK_S3_BULK_UPLOAD_CONCURRENCY` | `12` | 대량 업로드 동시 요청 수 |
| `HAEJEOK_MIGRATE_CONCURRENCY` | `4` | 로컬↔S3 마이그레이션 동시 워커 수 |
| `HAEJEOK_MIGRATE_SKIP_EXISTS_CHECK` | `0` | `1` 또는 `true` 시 마이그레이션 중 기존 키 조회 생략 |

### 백업 · 프록시 · 메모리 튜닝

| 변수명 | 기본값 | 설명 |
| --- | --- | --- |
| `HAEJEOK_BACKUP_ASSET_CATALOG_BATCH_SIZE` | `256` | 로컬 백업 복원 시 SQL 에셋 카탈로그 일괄 기록 단위 |
| `HAEJEOK_RESTORE_MAX_OPEN_FILES` | `64` | 대량 쓰기 복원 시 동시 오픈 파일 상한 |
| `HAEJEOK_BULK_READ_PREFETCH_CONCURRENCY` | 기본값 | 대량 읽기 프리페치 동시성 |
| `HAEJEOK_PROXY_MAX_JOBS` | `16` | 동시 실행 가능한 프록시 스트림 작업 상한 |
| `HAEJEOK_PROXY_PENDING_EVENTS` | `128` | 프록시 스트림 작업당 대기 이벤트 버퍼 상한 |
| `HAEJEOK_PROXY_PENDING_BYTES` | `524288` | 프록시 스트림 작업당 대기 바이트 상한 |
| `HAEJEOK_HYPA_QUERY_CACHE_ENTRIES` | `1024` | HypaMemory 쿼리 임베딩 캐시 최대 항목 수 |
| `HAEJEOK_HYPA_QUERY_CACHE_MB` | `16` | HypaMemory 쿼리 캐시 최대 메모리 (MB) |
| `HAEJEOK_VECTOR_INDEX_MAX_MB` | `128` | 단일 벡터 인덱스 메모리 상한 (MB) |
| `HAEJEOK_VECTOR_INDEX_TOTAL_MAX_MB` | `256` | 전체 벡터 인덱스 메모리 상한 (MB) |
| `HAEJEOK_VECTOR_INDEX_DISK_MAX_MB` | `2048` | 벡터 인덱스 디스크 영구 저장 상한 (MB) |

### 빌드 및 프론트엔드 (`HAEJEOK_VITE_*`)

| 변수명 | 기본값 | 설명 |
| --- | --- | --- |
| `HAEJEOK_BUILD_NUMBER` | git 커밋 수 | 빌드 번호 주입 (Docker 빌드 인자) |
| `HAEJEOK_VITE_LEGAL_CONFIGURED` | *(비어 있음)* | `TRUE` 설정 시 법적 고지 확인 게이트 통과 |
| `HAEJEOK_VITE_STABLE_TAG` | *(비어 있음)* | 안정판 릴리스 태그 (예: `v26.12.1`) |
| `HAEJEOK_VITE_LITE` | `FALSE` | `TRUE` 설정 시 경량(Lite) UI 모드 |

---

## 자주 겪는 문제 (트러블슈팅)

- **`Set POSTGRES_PASSWORD` 등의 오류로 `docker compose up`이 실패함**: `.env` 파일이 없거나 필수 인증 변수가 비어 있는 상태입니다. `.env.example`을 `.env`로 복사하고 값을 채운 뒤 다시 실행하세요.
- **포트 충돌 (`address already in use`)**: `.env`에서 `HAEJEOK_PORT`, `RUSTFS_API_PORT`, `RUSTFS_CONSOLE_PORT`를 사용하지 않는 포트로 바꾸고 `docker compose up -d`를 다시 실행하세요.
- **초기 기동 시 `503 storage_unavailable`가 잠시 뜸**: PostgreSQL 스키마 초기화나 마이그레이션이 진행 중일 때 정상적으로 반환되는 상태입니다. `docker compose logs -f risuai`로 완료 여부를 확인하고, 느린 디스크 환경이라면 `HAEJEOK_STORAGE_STARTUP_TIMEOUT_MS`를 늘리세요.
- **외부 리버스 프록시(Nginx, Caddy 등) 뒤에 두었을 때**: 호스트 프록시에서 `http://127.0.0.1:6001`로 WebSocket 헤더(`Upgrade`, `Connection`)와 `X-Forwarded-For`/`X-Forwarded-Proto`를 전달하도록 설정하세요. `docker-compose.yml`은 기본적으로 `TRUST_PROXY=1`을 활성화합니다.
