import type { MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AuthEvaluation } from "../serverTypes.ts";
import type { HonoBridgeBindings } from "./honoBridge.ts";

/**
 * Builds the Hono auth middleware from the result-based auth evaluator, so a
 * migrated route group reports the exact same failure bodies as the express
 * routes it replaces.
 * 결과 기반 인증 평가기에서 Hono 인증 미들웨어를 만듭니다. 이전된 라우트
 * 그룹이 대체하는 express 라우트와 완전히 같은 실패 본문을 보고합니다.
 *
 * @param evaluateAuth - Result-based authentication evaluator. 결과 기반
 *   인증 평가기입니다.
 * @returns The middleware to mount on a route group. 라우트 그룹에 마운트할
 *   미들웨어입니다.
 */
export function createHonoAuthMiddleware(
  evaluateAuth: (
    req: HonoBridgeBindings["nodeRequest"],
  ) => Promise<AuthEvaluation>,
): MiddlewareHandler {
  return async (c, next) => {
    const result = await evaluateAuth(c.env.nodeRequest);
    if (result.ok) return next();
    return c.json(
      { error: result.error },
      result.status as ContentfulStatusCode,
    );
  };
}