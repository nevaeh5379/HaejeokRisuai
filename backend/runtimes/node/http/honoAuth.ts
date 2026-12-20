import type { MiddlewareHandler } from "hono";
import type { AuthEvaluation } from "../serverTypes.ts";

/** Builds a JSON error response without asserting the status code. */
function jsonErrorResponse(error: string, status: number): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { "Content-Type": "application/json; charset=UTF-8" },
  });
}

/**
 * Builds the Hono auth middleware from a request-based auth evaluator.
 요청 기반 인증 평가기에서 Hono 인증 미들웨어를 만듭니다.
 *
 * @param evaluateAuth - Result-based authentication evaluator. 결과 기반
 *   인증 평가기입니다.
 * @returns The middleware to mount on a route group. 라우트 그룹에 마운트할
 *   미들웨어입니다.
 */
export function createHonoAuthMiddleware(
  evaluateAuth: (request: Request) => Promise<AuthEvaluation>,
): MiddlewareHandler {
  return async (c, next) => {
    const result = await evaluateAuth(c.req.raw);
    if (result.ok) return next();
    return jsonErrorResponse(result.error, result.status);
  };
}