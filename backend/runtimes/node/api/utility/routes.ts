import { Hono, type Context, type MiddlewareHandler } from "hono";
import { z } from "zod";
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
import { parseJsonValue } from "../../../../../shared/protocol/jsonValue.ts";
import type { JsonValue } from "../../../../../shared/protocol/json.ts";

/** Dependencies and compute utilities used by JSON utility routes. */
export interface UtilityRouteDependencies {
  limiter: MiddlewareHandler;
  requireAuth: MiddlewareHandler;
  getIndexScope: (request: Request) => Promise<string>;
  getQueryCacheStats: (scope: string) => unknown;
  clearQueryCache: (scope: string) => unknown;
}

/** Parses JSON with a schema and returns a 400 response when invalid. */
async function readJson<S extends z.ZodType>(
  c: Context,
  schema: S,
): Promise<z.infer<S> | Response> {
  const parsed = schema.safeParse(await c.req.json<unknown>().catch(() => null));
  return parsed.success
    ? parsed.data
    : c.json({ error: z.prettifyError(parsed.error) }, 400);
}

/** Maps type errors to 400 and rethrows other errors. */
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

function safeJson(value: unknown): JsonValue {
  return parseJsonValue(value) ?? null;
}

function registerComputeRoutes(app: Hono, deps: UtilityRouteDependencies): void {
  app.post("/tokenize-count", deps.limiter, deps.requireAuth, async (c) =>
    runGuarded(c, async () => {
      const body = await readJson(c, tokenizeCountRequestSchema);
      if (body instanceof Response) return body;
      const counts = safeJson(await countTokensBatch(body.texts, body.encoding));
      return c.json({ counts });
    }),
  );

  app.post("/lore-match-batch", deps.limiter, deps.requireAuth, async (c) =>
    runGuarded(c, async () => {
      const body = await readJson(c, loreMatchBatchRequestSchema);
      if (body instanceof Response) return body;
      const messages = body.messages;
      if (messages.length > 10000) {
        return c.json({ error: "Too many lore scan messages" }, 400);
      }
      const results = safeJson(matchLoreBatch(messages, body.requests, {
        username: body.username,
        charName: body.charName,
      }));
      return c.json({ results });
    }),
  );

  app.post("/lore-resolve", deps.limiter, deps.requireAuth, async (c) =>
    runGuarded(c, async () => {
      const body = await readJson(c, loreResolveRequestSchema);
      if (body instanceof Response) return body;
      const result = safeJson(resolveLoreEntries(body.messages, body.entries, {
        username: body.username,
        charName: body.charName,
      }));
      return c.json(result);
    }),
  );
}

function registerVectorRoutes(app: Hono, deps: UtilityRouteDependencies): void {
  app.post("/vector-index/status", deps.limiter, deps.requireAuth, async (c) =>
    runGuarded(c, async () => {
      const scope = await deps.getIndexScope(c.req.raw);
      const body = await readJson(c, vectorIndexRequestSchema);
      if (body instanceof Response) return body;
      const scopedIndexId = `${scope}:${body.indexId}`;
      if (body.descriptors === undefined) {
        return c.json(safeJson(checkVectorIndexRevision(scopedIndexId, body.revision)));
      }
      return c.json(safeJson(syncVectorIndex(scopedIndexId, body.descriptors, body.revision ?? null)));
    }),
  );

  app.post("/vector-index/upsert", deps.limiter, deps.requireAuth, async (c) =>
    runGuarded(c, async () => {
      const scope = await deps.getIndexScope(c.req.raw);
      const body = await readJson(c, vectorIndexRequestSchema);
      if (body instanceof Response) return body;
      return c.json(safeJson(upsertVectorIndex(`${scope}:${body.indexId}`, body.entries)));
    }),
  );

  app.post("/vector-index/search", deps.limiter, deps.requireAuth, async (c) =>
    runGuarded(c, async () => {
      const scope = await deps.getIndexScope(c.req.raw);
      const body = await readJson(c, vectorIndexRequestSchema);
      if (body instanceof Response) return body;
      const results = safeJson(searchVectorIndex(
        `${scope}:${body.indexId}`,
        body.queries,
        body.metric,
        body.topK ?? null,
      ));
      if (results === null) {
        return c.json(
          { error: "Vector index not found", code: "vector_index_missing" },
          404,
        );
      }
      return c.json({ results: safeJson(results) });
    }),
  );

  app.get("/vector-index/cache", deps.limiter, deps.requireAuth, async (c) => {
    const scope = await deps.getIndexScope(c.req.raw);
    return c.json({
      vector: safeJson(await getVectorIndexCacheStats(`${scope}:`)),
      query: safeJson(deps.getQueryCacheStats(scope)),
    });
  });

  app.delete("/vector-index/cache", deps.limiter, deps.requireAuth, async (c) => {
    const scope = await deps.getIndexScope(c.req.raw);
    return c.json({
      vector: safeJson(await clearVectorIndexCache(`${scope}:`)),
      query: safeJson(deps.clearQueryCache(scope)),
    });
  });
}

/** Builds JSON compute routes for tokenization, lore, and vector indexes. */
export function createUtilityRoutes(deps: UtilityRouteDependencies) {
  const app = new Hono();
  registerComputeRoutes(app, deps);
  registerVectorRoutes(app, deps);
  return app;
}

export type UtilityRoutes = ReturnType<typeof createUtilityRoutes>;
