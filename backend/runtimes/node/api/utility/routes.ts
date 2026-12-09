import { Hono, type Context, type MiddlewareHandler } from "hono";
import { z } from "zod";
import type { HonoBridgeBindings } from "../../http/honoBridge.ts";
import { toServerError } from "../../http/serverError.ts";
import { countTokensBatch } from "../../util/tokenizeCount.ts";
import { matchLoreBatch } from "../../util/loreMatch.ts";
import { resolveLoreEntries } from "../../util/loreResolve.ts";
import {
  checkVectorIndexRevision,
  clearVectorIndexCache,
  getVectorIndexCacheStats,
  searchVectorIndex,
  syncVectorIndex,
  upsertVectorIndex,
} from "../../util/vectorIndex.ts";
import {
  loreMatchBatchRequestSchema,
  loreResolveRequestSchema,
  tokenizeCountRequestSchema,
  vectorIndexRequestSchema,
} from "./schema.ts";

/**
 * Middleware and server state the utility routes reach through accessors.
 * The compute utilities are pure modules and imported directly.
 * 유틸리티 라우트가 접근기를 통해 도달하는 미들웨어와 서버 상태입니다. 연산
 * 유틸리티는 순수 모듈이라 직접 가져옵니다.
 */
export interface UtilityRouteDependencies {
  /** Per-route rate limiter. 라우트 단위 속도 제한기입니다. */
  limiter: MiddlewareHandler;
  /** Per-route authentication middleware. 라우트 단위 인증 미들웨어입니다. */
  requireAuth: MiddlewareHandler;
  /** Hash of the caller's public key, used as the index scope. 호출자의
   * 공개키 해시로, 인덱스 스코프로 쓰입니다. */
  getIndexScope: (req: HonoBridgeBindings["nodeRequest"]) => Promise<string>;
  /** Query cache statistics for one scope. 한 스코프의 쿼리 캐시 통계입니다. */
  getQueryCacheStats: (scope: string) => unknown;
  /** Clears the query cache for one scope. 한 스코프의 쿼리 캐시를 지웁니다. */
  clearQueryCache: (scope: string) => unknown;
}

/**
 * Parses the JSON body with a schema, returning a 400 response when invalid.
 * JSON 본문을 스키마로 파싱하고, 올바르지 않으면 400 응답을 반환합니다.
 */
async function readJson<S extends z.ZodType>(
  c: Context,
  schema: S,
): Promise<z.infer<S> | Response> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  return parsed.success
    ? parsed.data
    : c.json({ error: z.prettifyError(parsed.error) }, 400);
}

/**
 * Runs a route body, mapping type errors to 400 like the express routes
 * did, and rethrowing everything else for the root app's error mapping.
 * express 라우트처럼 타입 오류를 400으로 매핑하고, 나머지는 루트 앱의 에러
 * 매핑용으로 다시 던지는 라우트 본문을 실행합니다.
 */
async function runGuarded(
  c: Context,
  body: () => Promise<Response>,
): Promise<Response> {
  try {
    return await body();
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) {
      return c.json({ error: toServerError(error).message }, 400);
    }
    throw error;
  }
}

/**
 * Builds the JSON compute routes (tokenization, lore, vector index) with the
 * node server's middleware and state bound to them.
 * 노드 서버의 미들웨어와 상태를 연결해 JSON 연산 라우트(토크나이저, 로어,
 * vector index)를 만듭니다.
 *
 * @param deps - Middleware and state accessors. 미들웨어와 상태 접근기입니다.
 * @returns The route app to mount under `/api`. `/api` 아래에 마운트할 라우트
 *   앱입니다.
 */
export function createUtilityRoutes(deps: UtilityRouteDependencies) {
  const app = new Hono<{ Bindings: HonoBridgeBindings }>();

  app.post(
    "/tokenize-count",
    deps.limiter,
    deps.requireAuth,
    async (c) =>
      runGuarded(c, async () => {
        const body = await readJson(c, tokenizeCountRequestSchema);
        if (body instanceof Response) return body;
        const counts = await countTokensBatch(body.texts, body.encoding);
        return c.json({ counts });
      }),
  );

  app.post(
    "/lore-match-batch",
    deps.limiter,
    deps.requireAuth,
    async (c) =>
      runGuarded(c, async () => {
        const body = await readJson(c, loreMatchBatchRequestSchema);
        if (body instanceof Response) return body;
        const messages = body.messages;
        if (messages.length > 10000) {
          return c.json({ error: "Too many lore scan messages" }, 400);
        }
        const results = matchLoreBatch(messages, body.requests, {
          username: body.username,
          charName: body.charName,
        });
        return c.json({ results });
      }),
  );

  app.post(
    "/lore-resolve",
    deps.limiter,
    deps.requireAuth,
    async (c) =>
      runGuarded(c, async () => {
        const body = await readJson(c, loreResolveRequestSchema);
        if (body instanceof Response) return body;
        const result = resolveLoreEntries(body.messages, body.entries, {
          username: body.username,
          charName: body.charName,
        });
        return c.json(result);
      }),
  );

  app.post(
    "/vector-index/status",
    deps.limiter,
    deps.requireAuth,
    async (c) =>
      runGuarded(c, async () => {
        const scope = await deps.getIndexScope(c.env.nodeRequest);
        const body = await readJson(c, vectorIndexRequestSchema);
        if (body instanceof Response) return body;
        const scopedIndexId = `${scope}:${body.indexId}`;
        if (body.descriptors === undefined) {
          return c.json(
            checkVectorIndexRevision(scopedIndexId, body.revision),
          );
        }
        return c.json(
          syncVectorIndex(
            scopedIndexId,
            body.descriptors,
            body.revision ?? null,
          ),
        );
      }),
  );

  app.post(
    "/vector-index/upsert",
    deps.limiter,
    deps.requireAuth,
    async (c) =>
      runGuarded(c, async () => {
        const scope = await deps.getIndexScope(c.env.nodeRequest);
        const body = await readJson(c, vectorIndexRequestSchema);
        if (body instanceof Response) return body;
        return c.json(
          upsertVectorIndex(`${scope}:${body.indexId}`, body.entries),
        );
      }),
  );

  app.post(
    "/vector-index/search",
    deps.limiter,
    deps.requireAuth,
    async (c) =>
      runGuarded(c, async () => {
        const scope = await deps.getIndexScope(c.env.nodeRequest);
        const body = await readJson(c, vectorIndexRequestSchema);
        if (body instanceof Response) return body;
        const results = searchVectorIndex(
          `${scope}:${body.indexId}`,
          body.queries,
          body.metric,
          body.topK ?? null,
        );
        if (results === null) {
          return c.json(
            { error: "Vector index not found", code: "vector_index_missing" },
            404,
          );
        }
        return c.json({ results });
      }),
  );

  // The cache routes keep the express behavior of forwarding every error to
  // the root mapping, without the type-error branch the POST routes had.
  // 캐시 라우트는 POST 라우트가 갖던 타입 오류 분기 없이 모든 에러를 루트
  // 매핑으로 넘기는 express 동작을 유지한다.
  app.get(
    "/vector-index/cache",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const scope = await deps.getIndexScope(c.env.nodeRequest);
      return c.json({
        vector: await getVectorIndexCacheStats(`${scope}:`),
        query: deps.getQueryCacheStats(scope),
      });
    },
  );

  app.delete(
    "/vector-index/cache",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const scope = await deps.getIndexScope(c.env.nodeRequest);
      return c.json({
        vector: await clearVectorIndexCache(`${scope}:`),
        query: deps.clearQueryCache(scope),
      });
    },
  );

  return app;
}

export type UtilityRoutes = ReturnType<typeof createUtilityRoutes>;