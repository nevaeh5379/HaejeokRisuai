import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { base64url } from "src/ts/util/util";
import { vertexTokenResponseSchema } from "./schemas";

type VertexStorage = Awaited<ReturnType<typeof getSqlStorage>>;

function getSubtleCrypto(): SubtleCrypto {
  const cryptoObj: { subtle?: SubtleCrypto } = window.crypto;
  if (!cryptoObj.subtle) {
    throw new Error(
      "Web Crypto API is not available in this environment. Please ensure you are using HTTPS.",
    );
  }
  return cryptoObj.subtle;
}

function validateVertexCredentials(email: string, key: string): string {
  const normalizedEmail = email.trim();
  if (
    !/^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.gserviceaccount\.com$/i.test(
      normalizedEmail,
    )
  ) {
    throw new Error(
      "Invalid Vertex client email. Must be a Google service account address",
    );
  }
  if (
    !key.includes("-----BEGIN PRIVATE KEY-----") ||
    !key.includes("-----END PRIVATE KEY-----")
  ) {
    throw new Error(
      "Invalid Vertex private key. Must include proper key markers.",
    );
  }
  return normalizedEmail;
}

function privateKeyToArrayBuffer(privateKey: string): ArrayBuffer {
  const binaryString = atob(
    privateKey.replace(
      /-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\\n/g,
      "",
    ),
  );
  const bytes = new Uint8Array(binaryString.length);
  for (let index = 0; index < binaryString.length; index++) {
    bytes[index] = binaryString.charCodeAt(index);
  }
  return bytes.buffer;
}

function encodeJwtSegments(
  email: string,
  time: number,
): { encodedHeader: string; encodedClaimSet: string } {
  const header = { alg: "RS256", typ: "JWT" };
  const claimSet = {
    iss: email,
    iat: time,
    exp: time + 3600,
    scope: "https://www.googleapis.com/auth/cloud-platform",
    aud: "https://oauth2.googleapis.com/token",
  };
  return {
    encodedHeader: base64url(
      new TextEncoder().encode(JSON.stringify(header)),
    ),
    encodedClaimSet: base64url(
      new TextEncoder().encode(JSON.stringify(claimSet)),
    ),
  };
}

async function signJwt(
  encodedHeader: string,
  encodedClaimSet: string,
  key: string,
): Promise<string> {
  const subtle = getSubtleCrypto();
  const cryptokey = await subtle.importKey(
    "pkcs8",
    privateKeyToArrayBuffer(key),
    {
      name: "RSASSA-PKCS1-v1_5",
      hash: { name: "SHA-256" },
    },
    false,
    ["sign"],
  );
  const signature = await subtle.sign(
    "RSASSA-PKCS1-v1_5",
    cryptokey,
    new TextEncoder().encode(`${encodedHeader}.${encodedClaimSet}`),
  );
  return `${encodedHeader}.${encodedClaimSet}.${base64url(new Uint8Array(signature))}`;
}

async function readTokenError(response: Response): Promise<string> {
  try {
    const errorData: unknown = await response.json();
    return JSON.stringify(errorData);
  } catch {
    return response.status.toString();
  }
}

async function fetchGoogleAccessToken(jwt: string): Promise<string> {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${jwt}`,
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
  });
  if (!response.ok) {
    const errorText = await readTokenError(response);
    throw new Error(`Failed to refresh google access token: ${errorText}`);
  }

  const data: unknown = await response.json();
  const parsed = vertexTokenResponseSchema.safeParse(data);
  const token = parsed.success ? parsed.data.access_token : undefined;
  if (!token) throw new Error("No google access token in the response");
  return token;
}

/**
 * Generates and persists a Vertex AI OAuth access token from service account credentials.
 * 서비스 계정 자격 증명으로 Vertex AI OAuth 액세스 토큰을 생성하고 저장합니다.
 */
export async function generateVertexToken(
  email: string,
  key: string,
  sql: VertexStorage,
): Promise<string> {
  const normalizedEmail = validateVertexCredentials(email, key);
  const time = Math.floor(Date.now() / 1000);
  const { encodedHeader, encodedClaimSet } = encodeJwtSegments(
    normalizedEmail,
    time,
  );
  const jwt = await signJwt(encodedHeader, encodedClaimSet, key);
  const token = await fetchGoogleAccessToken(jwt);
  await sql.setting.set("vertexAccessToken", token);
  await sql.setting.set("vertexAccessTokenExpires", Date.now() + 3500 * 1000);
  return token;
}
