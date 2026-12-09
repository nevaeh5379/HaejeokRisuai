import { Hono } from "hono";
import * as htmlparser from "node-html-parser";
import { readFile } from "fs/promises";
import * as path from "path";
import { promisify } from "util";
import { gzip } from "zlib";
import type { HonoBridgeBindings } from "../../http/honoBridge.ts";
import type { PrimaryStorageRuntime } from "../../serverTypes.ts";

const gzipAsync = promisify(gzip);

/**
 * Server state the system routes reach through accessors. Neither route is
 * rate limited or authenticated in the express server, and neither changes.
 * 시스템 라우트가 접근기를 통해 도달하는 서버 상태입니다. 두 라우트 모두
 * express 서버에서 속도 제한도 인증도 없으며, 그것도 바뀌지 않습니다.
 */
export interface SystemRouteDependencies {
  /** Primary storage runtime snapshot. 프라이머리 저장소 런타임 스냅샷입니다. */
  getRuntime: () => PrimaryStorageRuntime;
  /** Active SQL vendor. 활성 SQL 벤더입니다. */
  getVendor: () => string;
}

/**
 * Builds the system information routes (health, client capabilities).
 * 시스템 정보 라우트(헬스, 클라이언트 능력)를 만듭니다.
 *
 * @param deps - Middleware and state accessors. 미들웨어와 상태 접근기입니다.
 * @returns The route app to mount under `/api`. `/api` 아래에 마운트할 라우트
 *   앱입니다.
 */
export function createSystemRoutes(deps: SystemRouteDependencies) {
  const app = new Hono();

  app.get("/health", async (c) => {
    const runtime = deps.getRuntime();
    const healthy =
      runtime.status === "ready" || runtime.status === "unconfigured";
    return c.json(
      {
        status: healthy ? "ok" : "degraded",
        storage: runtime,
      },
      healthy ? 200 : 503,
    );
  });

  app.get("/client-capabilities", async (c) => {
    return c.json({
      apiVersion: 1,
      features: {
        sqlStorage: true,
        assetStorage: true,
        dataChangeEvents: true,
        storageSync: ["postgres", "oracle", "azure"].includes(
          deps.getVendor(),
        ),
        modelExecution: false,
        vectorSearch: false,
      },
    });
  });

  return app;
}

export type SystemRoutes = ReturnType<typeof createSystemRoutes>;
/**
 * Builds the root index route: serves dist/index.html with the injected
 * runtime flags, gzipped when the client accepts it, mirroring the express
 * handler byte for byte.
 * 루트 인덱스 라우트: 주입된 런타임 플래그와 함께 dist/index.html을
 * 서빙하고, 클라이언트가 gzip을 수용하면 압축한다. express 핸들러를 바이트
 * 단위로 미러링한다.
 *
 * @returns The route app to mount at `/`. `/`에 마운트할 라우트 앱입니다.
 */
export function createSystemRootRoutes() {
  const app = new Hono<{ Bindings: HonoBridgeBindings }>();

  app.get("/", async (c) => {
    const nodeReq = c.env.nodeRequest;
    const clientIP =
      nodeReq.headers["x-forwarded-for"] ||
      nodeReq.ip ||
      nodeReq.socket.remoteAddress ||
      "Unknown IP";
    const timestamp = new Date().toISOString();
    console.log(`[Server] ${timestamp} | Connection from: ${clientIP}`);

    try {
      const mainIndex = await readFile(
        path.join(process.cwd(), "dist", "index.html"),
      );
      const root = htmlparser.parse(mainIndex.toString("utf8"));
      const head = root.querySelector("head");
      const legalConfigured =
        process.env.VITE_RISU_LEGAL_CONFIGURED?.trim().toUpperCase() ===
        "TRUE";
      if (!head) throw new Error("dist/index.html has no <head> element");
      head.innerHTML =
        `<script>globalThis.__NODE__ = true;globalThis.__HAEJEOK_SAFE_MODE__ = ${process.env.HAEJEOK_SAFE_MODE === "1"};globalThis.__RISU_LEGAL_CONFIGURED__ = ${legalConfigured}</script>` +
        head.innerHTML;

      const html = root.toString();
      const bodyBuffer = Buffer.from(html, "utf-8");
      const headers: Record<string, string> = {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-cache, must-revalidate",
        Vary: "Accept-Encoding",
      };

      const acceptEncoding = String(nodeReq.headers["accept-encoding"] || "");
      if (
        bodyBuffer.length >= 1024 &&
        /(^|,|\s)gzip(\s|,|;|$)/i.test(acceptEncoding)
      ) {
        const compressed = await gzipAsync(bodyBuffer, { level: 6 });
        headers["Content-Encoding"] = "gzip";
        headers["Content-Length"] = String(compressed.length);
        return new Response(new Uint8Array(compressed), { headers });
      }

      headers["Content-Length"] = String(bodyBuffer.length);
      return new Response(new Uint8Array(bodyBuffer), { headers });
    } catch (error) {
      console.log(error);
      throw error;
    }
  });

  return app;
}

export type SystemRootRoutes = ReturnType<typeof createSystemRootRoutes>;
