import { Hono, type Context } from "hono";
import type { Configuration } from "openid-client";
import { loadOpenid } from "../../util/runtimeModules.ts";
import { parseJsonObject } from "../../../../../shared/protocol/jsonValue.ts";
import { objectProperty } from "../../../../../shared/protocol/objectProperty.ts";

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
 * Node-server state and helpers the OAuth2 routes reach through accessors.
 * OAuth2 라우트가 접근기를 통해 도달하는 노드 서버 상태와 헬퍼입니다.
 */
export interface OAuthRouteDependencies {
  /** The shared OAuth2 client state. 공유되는 OAuth2 클라이언트 상태입니다. */
  getOAuthData: () => OAuthDataState;
  /** Absolute request URL used for redirect and token endpoints. 리다이렉트
   * 및 토큰 엔드포인트에 쓰이는 절대 요청 URL입니다. */
  getRequestUrl: (request: Request) => URL;
  /** Persists the exchanged access token. 교환된 액세스 토큰을 영속화합니다. */
  commitAccessToken: (accessToken: string) => void;
}

function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

async function registerClient(
  oauthData: OAuthDataState,
  redirectUri: string,
): Promise<Configuration | null> {
  const openid = await loadOpenid();
  const discovery = await openid.discovery(
    new URL("https://account.sionyw.com/"),
    "",
    "",
  );
  oauthData.config = discovery;
  const serverMeta = discovery.serverMetadata();
  const registrationEndpoint = serverMeta.registration_endpoint;
  if (!registrationEndpoint) {
    throw new Error("OAuth provider does not expose a registration endpoint");
  }
  const registrationResponse = await fetch(registrationEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${serverMeta.registration_access_token || ""}`,
    },
    body: JSON.stringify({
      client_id: oauthData.client_id,
      client_secret: oauthData.client_secret,
      redirect_uris: [redirectUri],
      response_types: ["code"],
      grant_types: ["authorization_code"],
      scope: "risuai",
      token_endpoint_auth_method: "client_secret_basic",
      client_name: "Risuai Node Server",
    }),
  });
  if (
    registrationResponse.status !== 201 &&
    registrationResponse.status !== 200
  ) {
    console.error(
      "[Server] OAuth2 dynamic client registration failed:",
      registrationResponse.statusText,
    );
    return null;
  }
  const registrationData = parseJsonObject(await registrationResponse.json());
  const clientId = registrationData
    ? readString(objectProperty(registrationData, "client_id"))
    : "";
  const clientSecret = registrationData
    ? readString(objectProperty(registrationData, "client_secret"))
    : "";
  oauthData.client_id = clientId;
  oauthData.client_secret = clientSecret;
  const config = new openid.Configuration(discovery.serverMetadata(), clientId, {
    ...discovery.clientMetadata(),
    client_id: clientId,
    client_secret: clientSecret,
  });
  oauthData.config = config;
  return config;
}

async function handleLogin(
  deps: OAuthRouteDependencies,
  c: Context,
) {
  const oauthData = deps.getOAuthData();
  const redirectUri = new URL(
    "/api/oauth_callback",
    deps.getRequestUrl(c.req.raw),
  ).toString();
  if (oauthData.client_id && oauthData.client_secret) {
    return c.json({ error: "OAuth2 login failed" }, 500);
  }
  const config = await registerClient(oauthData, redirectUri);
  if (!config) return c.json({ error: "OAuth2 client registration failed" }, 500);
  const openid = await loadOpenid();
  const codeVerifier = openid.randomPKCECodeVerifier();
  const codeChallenge = await openid.calculatePKCECodeChallenge(codeVerifier);
  oauthData.code_verifier = codeVerifier;
  const redirectTo = openid.buildAuthorizationUrl(config, {
    redirect_uri: redirectUri,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    scope: "risuai",
  });
  return c.redirect(redirectTo.toString());
}

/**
 * Builds the OAuth2 login routes with the node server's state bound to them.
 * 노드 서버의 상태를 연결해 OAuth2 로그인 라우트를 만듭니다.
 */
export function createOAuthRoutes(deps: OAuthRouteDependencies) {
  const app = new Hono();
  app.get("/oauth_login", async (c) => handleLogin(deps, c));

  app.get("/oauth_callback", async (c) => {
    const oauthData = deps.getOAuthData();
    const params = new URL(c.req.url).searchParams;
    const code = params.get("code");
    if (!code) return c.json({ error: "code is required" }, 400);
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
    ).authorizationCodeGrant(oauthConfig, deps.getRequestUrl(c.req.raw), {
      pkceCodeVerifier: oauthData.code_verifier,
    });
    deps.commitAccessToken(tokens.access_token);
    return c.json(tokens);
  });

  return app;
}

export type OAuthRoutes = ReturnType<typeof createOAuthRoutes>;
