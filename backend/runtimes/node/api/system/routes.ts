import { Hono } from "hono";
import * as htmlparser from "node-html-parser";
import { readFile } from "fs/promises";
import * as path from "path";
import { promisify } from "util";
import { gzip } from "zlib";
import { getClientAddress } from "../../http/clientAddress.ts";
import type { PrimaryStorageRuntime } from "../../serverTypes.ts";

const gzipAsync = promisify(gzip);

/**
 * Server state accessed by the system routes (neither rate limited nor authenticated).
 * 시스템 라우트가 접근하는 서버 상태 (속도 제한 및 인증 없음).
 */
export interface SystemRouteDependencies {
  /** Primary storage runtime snapshot. 프라이머리 저장소 런타임 스냅샷. */
  getRuntime: () => PrimaryStorageRuntime;
  /** Active SQL vendor. 활성 SQL 벤더. */
  getVendor: () => string;
}

/**
 * Builds the system information routes (health, client capabilities).
 * 시스템 정보 라우트(헬스, 클라이언트 능력)를 생성한다.
 *
 * @param deps - State accessors. 상태 접근기.
 * @returns Route app to mount under `/api`. `/api` 아래에 마운트할 라우트 앱.
 */
export function createSystemRoutes(deps: SystemRouteDependencies) {
  const app = new Hono();

  app.get("/health", (c) => {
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

  app.get("/client-capabilities", (c) => {
    return c.json({
      apiVersion: 1,
      features: {
        sqlStorage: true,
        assetStorage: true,
        dataChangeEvents: true,
        storageSync: ["postgres", "oracle", "azure"].includes(deps.getVendor()),
        modelExecution: false,
        vectorSearch: false,
      },
    });
  });

  return app;
}

export type SystemRoutes = ReturnType<typeof createSystemRoutes>;
/**
 * Builds the root index route serving `dist/index.html` with injected runtime flags.
 * 런타임 플래그를 주입한 `dist/index.html`을 서빙하는 루트 인덱스 라우트를 생성한다.
 *
 * @returns Route app to mount at `/`. `/`에 마운트할 라우트 앱.
 */
export function createSystemRootRoutes() {
  const app = new Hono();

  app.get("/", async (c) => {
    const clientIP =
      c.req.header("x-forwarded-for") || getClientAddress(c) || "Unknown IP";
    const timestamp = new Date().toISOString();
    const safeClientIP = clientIP
      .replace(/[^0-9A-Za-z.:, -]/g, "_")
      .slice(0, 128);
    console.log(`[Server] ${timestamp} | Connection from: ${safeClientIP}`);

    try {
      const mainIndex = await readFile(
        path.join(process.cwd(), "dist", "index.html"),
      );
      const root = htmlparser.parse(mainIndex.toString("utf8"));
      const head = root.querySelector("head");
      const legalConfigured =
        process.env.HAEJEOK_VITE_LEGAL_CONFIGURED?.trim().toUpperCase() === "TRUE";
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

      const acceptEncoding = c.req.header("accept-encoding") ?? "";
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
