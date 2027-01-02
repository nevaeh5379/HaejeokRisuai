import { Hono, type Context } from "hono";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  cryptoRequestSchema,
  loginRequestSchema,
  setPasswordRequestSchema,
  type LoginPublicKey,
} from "./schema.ts";

/**
 * Node-server state and helpers accessed by the auth routes.
 * 인증 라우트가 접근하는 노드 서버 상태와 헬퍼이다.
 */
export interface AuthRouteDependencies {
  /** Whether the request carries a valid auth token. 유효한 인증 토큰 포함 여부. */
  isAuthorized: (request: Request) => Promise<boolean>;
  /** Current password, empty while unset. 현재 비밀번호 (미설정 시 빈 문자열). */
  getPassword: () => string;
  /** Stores and persists the first password. 최초 비밀번호를 저장하고 영속화한다. */
  commitPassword: (value: string) => void;
  /** Remembers a client public key hash and persists the list. 클라이언트 공개키 해시를 기억하고 목록을 영속화한다. */
  rememberPublicKey: (publicKey: LoginPublicKey) => Promise<void>;
}

/**
 * Parses the JSON body with a schema, returning a 400 response when invalid.
 * JSON 본문을 스키마로 파싱하고, 올바르지 않으면 400 응답을 반환한다.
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
 * Builds the core authentication routes bound to the node server state.
 * 노드 서버 상태를 연결한 핵심 인증 라우트를 생성한다.
 *
 * @param deps - State accessors and helpers. 상태 접근기와 헬퍼.
 * @returns Route app to mount under `/api`. `/api` 아래에 마운트할 라우트 앱.
 */
export function createAuthRoutes(deps: AuthRouteDependencies) {
  const app = new Hono();

  app.get("/test_auth", async (c) => {
    if (!deps.getPassword()) return c.json({ status: "unset" });
    const authorized = await deps.isAuthorized(c.req.raw);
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
