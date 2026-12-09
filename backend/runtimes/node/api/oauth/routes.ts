import { Hono } from "hono";
import type { Configuration } from "openid-client";
import type { HonoBridgeBindings } from "../../http/honoBridge.ts";
import { loadOpenid } from "../../util/runtimeModules.ts";

/**
 * The mutable OAuth2 client state shared with the node server.
 * 노드 서버와 공유되는 가변 OAuth2 클라이언트 상태입니다.
 */
export interface OAuthDataState {
  client_id: string;
  client_secret: string;
  config: Configuration | null;
  code_verifier: string;
}

/**
 * Node-server state and helpers the OAuth2 routes reach through accessors, so
 * the route module stays decoupled from the server module's internals and
 * keeps the openid-client module lazily loaded.
 * OAuth2 라우트가 접근기를 통해 도달하는 노드 서버 상태와 헬퍼입니다. 따라서
 * 라우트 모듈은 서버 모듈 내부와 결합되지 않고, openid-client 모듈은 지연
 * 로드로 유지됩니다.
 */
export interface OAuthRouteDependencies {
  /** The shared OAuth2 client state. 공유되는 OAuth2 클라이언트 상태입니다. */
  getOAuthData: () => OAuthDataState;
  /** Absolute request URL used for redirect and token endpoints. 리다이렉트
   * 및 토큰 엔드포인트에 쓰이는 절대 요청 URL입니다. */
  getRequestUrl: (req: HonoBridgeBindings["nodeRequest"]) => URL;
  /** Persists the exchanged access token. 교환된 액세스 토큰을 영속화합니다. */
  commitAccessToken: (accessToken: string) => void;
}

/**
 * Builds the OAuth2 login routes with the node server's state bound to them.
 * Thrown errors propagate to the root app's error mapping, exactly like the
 * express error middleware applied to these routes before the migration.
 * 노드 서버의 상태를 연결해 OAuth2 로그인 라우트를 만듭니다. 발생한 에러는
 * 루트 앱의 에러 매핑으로 전파되며, 마이그레이션 전 이 라우트에 적용되던
 * express 에러 미들웨어와 정확히 동일합니다.
 *
 * @param deps - State accessors and helpers. 상태 접근기와 헬퍼입니다.
 * @returns The route app to mount under `/api`. `/api` 아래에 마운트할 라우트
 *   앱입니다.
 */
export function createOAuthRoutes(deps: OAuthRouteDependencies) {
  const app = new Hono<{ Bindings: HonoBridgeBindings }>();

  app.get("/oauth_login", async (c) => {
    const oauthData = deps.getOAuthData();
    const redirect_uri = new URL(
      "/api/oauth_callback",
      deps.getRequestUrl(c.env.nodeRequest),
    ).toString();

    if (!redirect_uri) {
      return c.json({ error: "redirect_uri is required" }, 400);
    }
    if (!oauthData.client_id || !oauthData.client_secret) {
      const discovery = await (
        await loadOpenid()
      ).discovery(new URL("https://account.sionyw.com/"), "", "");
      oauthData.config = discovery;

      //oauth dynamic client registration
      //https://datatracker.ietf.org/doc/html/rfc7591

      const serverMeta = discovery.serverMetadata();
      //since we can't find a good library to do this, we will do it manually
      const registrationEndpoint = serverMeta.registration_endpoint;
      if (!registrationEndpoint) {
        throw new Error(
          "OAuth provider does not expose a registration endpoint",
        );
      }
      const registrationResponse = await fetch(registrationEndpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization:
            "Bearer " + (serverMeta.registration_access_token || ""),
        },
        body: JSON.stringify({
          client_id: oauthData.client_id,
          client_secret: oauthData.client_secret,
          redirect_uris: [redirect_uri],
          response_types: ["code"],
          grant_types: ["authorization_code"],
          scope: "risuai",
          token_endpoint_auth_method: "client_secret_basic",
          client_name: "Risuai Node Server",
        }),
      });

      if (
        registrationResponse.status === 201 ||
        registrationResponse.status === 200
      ) {
        const registrationData = await registrationResponse.json();
        oauthData.client_id = registrationData.client_id;
        oauthData.client_secret = registrationData.client_secret;
        oauthData.config = new (await loadOpenid()).Configuration(
          discovery.serverMetadata(),
          oauthData.client_id,
          {
            ...discovery.clientMetadata(),
            client_id: oauthData.client_id,
            client_secret: oauthData.client_secret,
          },
        );
      } else {
        console.error(
          "[Server] OAuth2 dynamic client registration failed:",
          registrationResponse.statusText,
        );
        return c.json({ error: "OAuth2 client registration failed" }, 500);
      }

      //now lets request
      const openid = await loadOpenid();
      const code_verifier = openid.randomPKCECodeVerifier();
      const code_challenge =
        await openid.calculatePKCECodeChallenge(code_verifier);

      oauthData.code_verifier = code_verifier;
      const redirectTo = openid.buildAuthorizationUrl(oauthData.config, {
        redirect_uri,
        code_challenge,
        code_challenge_method: "S256",
        scope: "risuai",
      });

      return c.redirect(redirectTo.toString());
    }

    return c.json({ error: "OAuth2 login failed" }, 500);
  });

  app.get("/oauth_callback", async (c) => {
    //since this is a callback we don't need to check password
    const oauthData = deps.getOAuthData();
    const params = new URL(c.req.url).searchParams;
    const code = params.get("code");

    if (!code) {
      return c.json({ error: "code is required" }, 400);
    }
    if (
      !oauthData.client_id ||
      !oauthData.client_secret ||
      !oauthData.code_verifier
    ) {
      return c.json({ error: "OAuth2 not initialized" }, 400);
    }

    const oauthConfig = oauthData.config;
    if (!oauthConfig) {
      return c.json({ error: "OAuth2 configuration is missing" }, 400);
    }
    const tokens = await (
      await loadOpenid()
    ).authorizationCodeGrant(oauthConfig, deps.getRequestUrl(c.env.nodeRequest), {
      pkceCodeVerifier: oauthData.code_verifier,
    });

    deps.commitAccessToken(tokens.access_token);

    return c.json(tokens);
  });

  return app;
}

export type OAuthRoutes = ReturnType<typeof createOAuthRoutes>;