import { v4 } from "uuid";
import { fetchNative, openURL } from "../../core/globalApi.svelte";
import { alertInput } from "../../gui/alert";
import { z } from "zod";
import type { MCPClient } from "./mcplib";

const SHARED_TEXT_ENCODER = new TextEncoder();

const tokenResponseSchema = z.object({
  access_token: z.string().optional().catch(undefined),
  refresh_token: z.string().optional().catch(undefined),
});

const discoveryResponseSchema = z.object({
  authorization_endpoint: z.string().optional().catch(undefined),
  token_endpoint: z.string().optional().catch(undefined),
  registration_endpoint: z.string().optional().catch(undefined),
});

const registerClientResponseSchema = z.object({
  client_id: z.string().min(1),
  client_secret: z.string().min(1),
});

const authHelperResponseSchema = z.object({
  success: z.literal(true),
  payload: z
    .object({
      code: z.string().optional(),
      state: z.string().optional(),
    })
    .optional(),
});

type DiscoveryUrls = {
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint: string;
};

async function tryRefreshToken(client: MCPClient): Promise<boolean> {
  const getRefreshToken = client.getRefreshToken;
  if (!getRefreshToken) return false;
  const refreshTokenData = await getRefreshToken();
  const tokenResponse = await fetchNative(refreshTokenData.tokenUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshTokenData.refreshToken,
      client_id: refreshTokenData.clientId,
      client_secret: refreshTokenData.clientSecret,
    }).toString(),
  });
  if (tokenResponse.status === 200) return false;
  const raw: unknown = await tokenResponse.json();
  const parsed = tokenResponseSchema.safeParse(raw);
  client.accessToken = parsed.success ? (parsed.data.access_token ?? null) : null;
  return true;
}

async function discoverUrls(discoveryUrl: URL): Promise<DiscoveryUrls> {
  const oauthResponse = await fetchNative(discoveryUrl.toString(), {
    method: "GET",
    headers: {
      Accept: "application/json",
    },
  });

  const defaults: DiscoveryUrls = {
    authorization_endpoint: discoveryUrl.origin + "/authorize",
    token_endpoint: discoveryUrl.origin + "/token",
    registration_endpoint: discoveryUrl.origin + "/register",
  };
  if (oauthResponse.status !== 200) return defaults;
  const raw: unknown = await oauthResponse.json();
  const parsed = discoveryResponseSchema.safeParse(raw);
  const data = parsed.success ? parsed.data : {};
  return {
    authorization_endpoint:
      data.authorization_endpoint ?? defaults.authorization_endpoint,
    token_endpoint: data.token_endpoint ?? defaults.token_endpoint,
    registration_endpoint:
      data.registration_endpoint ?? defaults.registration_endpoint,
  };
}

async function registerClient(
  registrationEndpoint: string,
  redirectURL: string,
): Promise<{ clientId: string; clientSecret: string }> {
  const registerResponse = await fetchNative(registrationEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      client_name: "RS-MCP-CLIENT",
      redirect_uris: [redirectURL],
      response_types: ["code"],
      grant_types: ["authorization_code"],
      token_endpoint_auth_method: "client_secret_basic",
    }),
  });
  if (registerResponse.status !== 201) {
    throw new Error("Failed to register client with OAuth server");
  }
  const raw: unknown = await registerResponse.json();
  const parsed = registerClientResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("Failed to register client with OAuth server");
  }
  return {
    clientId: parsed.data.client_id,
    clientSecret: parsed.data.client_secret,
  };
}

async function buildAuthorizationUrl(
  discoveryURLS: DiscoveryUrls,
  clientId: string,
  redirectURL: string,
): Promise<{ authUrl: URL; codeVerifier: string; state: string }> {
  const codeVerifier = (v4() + v4()).replace(/-/g, "");
  const state = v4();
  const sha256 = await crypto.subtle.digest(
    "SHA-256",
    SHARED_TEXT_ENCODER.encode(codeVerifier),
  );
  const codeChallenge = Buffer.from(sha256)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");

  const authUrl = new URL(discoveryURLS.authorization_endpoint);
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("redirect_uri", redirectURL);
  authUrl.searchParams.set("scope", "");
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("code_challenge", codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  return { authUrl, codeVerifier, state };
}

async function requestAuthorizationCode(expectedState: string): Promise<string> {
  const code = await alertInput("Input Authorization Code");
  const authHelperResponse = await fetchNative(
    "https://account.sionyw.com/oauthhelper/api",
    {
      method: "POST",
      body: JSON.stringify({
        code: code,
      }),
      headers: {
        Accept: "application/json",
      },
    },
  );

  const raw: unknown = await authHelperResponse.json();
  const parsed = authHelperResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("Failed to get authorization code from helper");
  }
  if (parsed.data.payload?.state !== expectedState) {
    throw new Error("OAuth state mismatch");
  }
  return parsed.data.payload?.code ?? "";
}

type TokenExchangeContext = {
  client: MCPClient;
  discoveryURLS: DiscoveryUrls;
  clientId: string;
  clientSecret: string;
  redirectURL: string;
  codeVerifier: string;
  state: string;
};

async function exchangeAuthorizationCode(
  context: TokenExchangeContext,
): Promise<void> {
  const {
    client,
    discoveryURLS,
    clientId,
    clientSecret,
    redirectURL,
    codeVerifier,
    state,
  } = context;
  const code = await requestAuthorizationCode(state);
  const tokenResponse = await fetchNative(discoveryURLS.token_endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: code,
      redirect_uri: redirectURL,
      client_id: clientId,
      client_secret: clientSecret,
      code_verifier: codeVerifier,
    }).toString(),
  });

  if (tokenResponse.status !== 200) {
    throw new Error("Failed to exchange authorization code for access token");
  }

  const raw: unknown = await tokenResponse.json();
  const parsed = tokenResponseSchema.safeParse(raw);
  const data = parsed.success ? parsed.data : {};
  const refreshToken = data.refresh_token ?? "";
  if (client.registerRefreshToken) {
    client.registerRefreshToken({
      clientId,
      clientSecret,
      refreshToken,
      tokenUrl: discoveryURLS.token_endpoint,
    });
  }
  client.accessToken = data.access_token ?? null;
}

export async function performOAuthLogin(client: MCPClient): Promise<void> {
  if (await tryRefreshToken(client)) return;

  const OauthDiscovery = new URL(client.url);
  OauthDiscovery.pathname = "/.well-known/oauth-authorization-server";
  const discoveryURLS = await discoverUrls(OauthDiscovery);
  const redirectURL = "https://account.sionyw.com/oauthhelper";
  const { clientId, clientSecret } = await registerClient(
    discoveryURLS.registration_endpoint,
    redirectURL,
  );
  const { authUrl, codeVerifier, state } = await buildAuthorizationUrl(
    discoveryURLS,
    clientId,
    redirectURL,
  );
  openURL(authUrl.toString());
  await exchangeAuthorizationCode({
    client,
    discoveryURLS,
    clientId,
    clientSecret,
    redirectURL,
    codeVerifier,
    state,
  });
}
