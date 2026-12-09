import { Hono, type Context } from "hono";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { HonoBridgeBindings } from "../../http/honoBridge.ts";
import {
  cryptoRequestSchema,
  loginRequestSchema,
  setPasswordRequestSchema,
} from "./schema.ts";

/**
 * Node-server state and helpers the auth routes reach through accessors, so
 * the route module stays decoupled from the server module's internals.
 * 인증 라우트가 접근기를 통해 도달하는 노드 서버 상태와 헬퍼입니다. 따라서
 * 라우트 모듈은 서버 모듈 내부와 결합되지 않습니다.
 */
export interface AuthRouteDependencies {
  /** Whether the request carries a valid auth token. 요청이 유효한 인증
   * 토큰을 갖췄는지 여부입니다. */
  isAuthorized: (req: HonoBridgeBindings["nodeRequest"]) => Promise<boolean>;
  /** Current password, empty while unset. 현재 비밀번호이며, 미설정 시 빈
   * 문자열입니다. */
  getPassword: () => string;
  /** Stores the first password and persists it. 최초 비밀번호를 저장하고
   * 영속화합니다. */
  commitPassword: (value: string) => void;
  /** Remembers a client public key hash and persists the list. 클라이언트
   * 공개키 해시를 기억하고 목록을 영속화합니다. */
  rememberPublicKey: (publicKey: unknown) => Promise<void>;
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
 * Builds the core authentication routes with the node server's state bound
 * to them. Rate limiting stays on the express mount for these routes so the
 * limiter instances keep counting together with the not-yet-migrated
 * routes that share them.
 * 노드 서버의 상태를 연결해 핵심 인증 라우트를 만듭니다. 속도 제한은 이
 * 라우트들의 express 마운트에 남겨, 공유하는 아직 마이그레이션되지 않은
 * 라우트들과 카운터가 함께 유지됩니다.
 *
 * @param deps - State accessors and helpers. 상태 접근기와 헬퍼입니다.
 * @returns The route app to mount under `/api`. `/api` 아래에 마운트할 라우트
 *   앱입니다.
 */
export function createAuthRoutes(deps: AuthRouteDependencies) {
  const app = new Hono<{ Bindings: HonoBridgeBindings }>();

  app.get("/test_auth", async (c) => {
    if (!deps.getPassword()) return c.json({ status: "unset" });
    const authorized = await deps.isAuthorized(c.env.nodeRequest);
    return c.json({ status: authorized ? "success" : "incorrect" });
  });

  app.post("/login", async (c) => {
    if (deps.getPassword() === "") {
      return c.json({ error: "Password not set" }, 400);
    }
    const body = await readJson(c, loginRequestSchema);
    if (body instanceof Response) return body;
    if (body.password && body.password.trim() === deps.getPassword().trim()) {
      await deps.rememberPublicKey(body.publicKey);
      return c.json({ status: "success" });
    }
    return c.json({ error: "Password incorrect" }, 400);
  });

  app.post("/crypto", async (c) => {
    try {
      const body = await readJson(c, cryptoRequestSchema);
      if (body instanceof Response) return body;
      const hash = createHash("sha256");
      hash.update(Buffer.from(body.data, "utf-8"));
      return c.body(hash.digest("hex"));
    } catch {
      return c.json({ error: "Crypto operation failed" }, 500);
    }
  });

  app.post("/set_password", async (c) => {
    if (deps.getPassword() === "") {
      const body = await readJson(c, setPasswordRequestSchema);
      if (body instanceof Response) return body;
      deps.commitPassword(body.password);
      return c.json({ status: "success" });
    }
    return c.body("already set", 400);
  });

  return app;
}

export type AuthRoutes = ReturnType<typeof createAuthRoutes>;