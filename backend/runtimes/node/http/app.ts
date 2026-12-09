import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import {
  createDbConfigRoutes,
  type DbConfigRouteDependencies,
} from "../api/dbConfig/routes.ts";
import {
  createAuthRoutes,
  type AuthRouteDependencies,
} from "../api/auth/routes.ts";
import {
  createOAuthRoutes,
  type OAuthRouteDependencies,
} from "../api/oauth/routes.ts";
import {
  createUtilityRoutes,
  type UtilityRouteDependencies,
} from "../api/utility/routes.ts";
import {
  createSystemRoutes,
  createSystemRootRoutes,
  type SystemRouteDependencies,
} from "../api/system/routes.ts";
import {
  createRealtimeRoutes,
  type RealtimeRouteDependencies,
} from "../api/realtime/routes.ts";
import {
  createPushRoutes,
  type PushRouteDependencies,
} from "../api/push/routes.ts";
import {
  createPostgresConfigRoutes,
  type PostgresConfigRouteDependencies,
} from "../api/postgresConfig/routes.ts";
import {
  createCharxExportRoutes,
  type CharxExportRouteDependencies,
} from "../api/charxExport/routes.ts";
import {
  createLocalBackupRoutes,
  type LocalBackupRouteDependencies,
} from "../api/localBackup/routes.ts";
import {
  createStorageSyncRoutes,
  type StorageSyncRouteDependencies,
} from "../api/storageSync/routes.ts";
import {
  createAssetRoutes,
  type AssetRouteDependencies,
} from "../api/asset/routes.ts";
import {
  createBulkRoutes,
  type BulkRouteDependencies,
} from "../api/bulk/routes.ts";
import {
  createProxyRoutes,
  type ProxyRouteDependencies,
} from "../api/proxy/routes.ts";
import type { HonoBridgeBindings } from "./honoBridge.ts";
import { mapServerError } from "./serverError.ts";

/**
 * State the root node server app is composed from. Each migrated route group
 * contributes one dependency bundle; groups still served by express are not
 * listed here yet.
 * 루트 노드 서버 앱이 조립되는 상태입니다. 이전된 각 라우트 그룹은 의존성
 * 번들 하나를 공헌하며, 아직 express가 서빙하는 그룹은 여기에 아직 나열되지
 * 않습니다.
 */
export interface NodeServerAppOptions {
  dbConfig: DbConfigRouteDependencies;
  auth: AuthRouteDependencies;
  oauth: OAuthRouteDependencies;
  utility: UtilityRouteDependencies;
  system: SystemRouteDependencies;
  realtime: RealtimeRouteDependencies;
  push: PushRouteDependencies;
  postgresConfig: PostgresConfigRouteDependencies;
  charxExport: CharxExportRouteDependencies;
  localBackup: LocalBackupRouteDependencies;
  storageSync: StorageSyncRouteDependencies;
  asset: AssetRouteDependencies;
  bulk: BulkRouteDependencies;
  proxy: ProxyRouteDependencies;
}

/**
 * Builds the root Hono application of the node server.
 *
 * Migrated route groups mount here as sub-apps under `/api`. Sub-app
 * middleware must stay scoped to its own paths: a sub-app `use("*")` leaks
 * into sibling mounts, so every group attaches middleware per route.
 * 이전된 라우트 그룹은 `/api` 아래 서브 앱으로 여기에 마운트됩니다. 서브 앱
 * 미들웨어는 자체 경로로 스코프해야 합니다: 서브 앱 `use("*")`는 형제 마운트로
 * 새어 나가므로, 모든 그룹은 라우트 단위로 미들웨어를 연결합니다.
 * 앱은 모든 그룹이 이동할 때까지 express 브릿지를 통해 디스패치됩니다.
 *
 * @param options - Dependency bundles of the migrated route groups.
 *   이전된 라우트 그룹들의 의존성 번들입니다.
 * @returns The root Hono application. 루트 Hono 애플리케이션입니다.
 */
export function createNodeServerApp(options: NodeServerAppOptions) {
  const app = new Hono<{ Bindings: HonoBridgeBindings }>();
  // Thrown route errors take the same mapping the express error middleware
  // applies, so migrated routes keep one failure contract.
  // 발생한 라우트 에러는 express 에러 미들웨어가 적용하는 것과 동일한 매핑을
  // 받아, 마이그레이션된 라우트가 하나의 실패 계약을 유지한다.
  app.onError((error, c) => {
    const mapped = mapServerError(error, {
      method: c.req.method,
      path: c.req.path,
    });
    return c.json(mapped.body, mapped.status as ContentfulStatusCode);
  });
  app.route("/api", createDbConfigRoutes(options.dbConfig));
  app.route("/api", createAuthRoutes(options.auth));
  app.route("/api", createOAuthRoutes(options.oauth));
  app.route("/api", createUtilityRoutes(options.utility));
  app.route("/api", createSystemRoutes(options.system));
  app.route("/", createSystemRootRoutes());
  app.route("/api", createRealtimeRoutes(options.realtime));
  app.route("/api", createPushRoutes(options.push));
  app.route("/api", createPostgresConfigRoutes(options.postgresConfig));
  app.route("/api", createCharxExportRoutes(options.charxExport));
  app.route("/api", createLocalBackupRoutes(options.localBackup));
  app.route("/api", createStorageSyncRoutes(options.storageSync));
  app.route("/api", createAssetRoutes(options.asset));
  app.route("/api", createBulkRoutes(options.bulk));
  app.route("/", createProxyRoutes(options.proxy));
  return app;
}