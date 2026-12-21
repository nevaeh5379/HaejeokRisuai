import { Hono } from "hono";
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
import {
  createStorageRoutes,
  type StorageRouteDependencies,
} from "../api/storage/routes.ts";
import { mapServerError } from "./serverError.ts";

/** Builds a JSON error response with a validated HTTP status code. 검증된 HTTP 상태 코드로 JSON 오류 응답을 생성한다. */
function jsonErrorResponse(
  body: { error: string; code?: string },
  status: number,
): Response {
  const safeStatus =
    status >= 200 && status <= 599 ? status : 500;
  return new Response(JSON.stringify(body), {
    status: safeStatus,
    headers: { "Content-Type": "application/json; charset=UTF-8" },
  });
}

/** Dependencies assembled by the Node process composition root. Node 프로세스 조립 루트가 구성하는 의존성. */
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
  storage: StorageRouteDependencies;
  /** Registers process-wide middleware before route groups. 라우트 그룹 전에 프로세스 전역 미들웨어를 등록한다. */
  configureMiddleware?: (app: Hono) => void;
  /** Registers Hono-native route modules that are not sub-apps. 서브 앱이 아닌 Hono 네이티브 라우트 모듈을 등록한다. */
  configureRoutes?: (app: Hono) => void;
}

/**
 * Builds the root Hono application for the Node server.
 * Node 서버의 루트 Hono 애플리케이션을 생성한다.
 *
 * @param options - Dependency bundles and composition hooks. 의존성 번들과 조립 훅.
 * @returns Root Hono application. 루트 Hono 애플리케이션.
 */
export function createNodeServerApp(options: NodeServerAppOptions) {
  const app = new Hono();
  app.onError((error, c) => {
    const mapped = mapServerError(error, {
      method: c.req.method,
      path: c.req.path,
    });
    return jsonErrorResponse(mapped.body, mapped.status);
  });

  options.configureMiddleware?.(app);
  options.configureRoutes?.(app);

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
  app.route("/", createStorageRoutes(options.storage));
  return app;
}
