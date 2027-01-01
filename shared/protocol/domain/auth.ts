import { z } from "zod";
import { nonNegativeSafeIntegerSchema } from "./primitives.ts";

/**
 * Core EC JWK public key fields shared across login, JWT verification, and
 * stored client identities.
 * 로그인, JWT 검증 및 저장된 클라이언트 신원에서 공유하는 핵심 EC JWK 공개키 필드.
 */
export const jwkPublicKeyCoreSchema = z.strictObject({
  kty: z.string().min(1),
  crv: z.string().min(1),
  x: z.string().min(1),
  y: z.string().min(1),
});

/**
 * Type inferred from {@link jwkPublicKeyCoreSchema}.
 * {@link jwkPublicKeyCoreSchema}에서 추론한 타입.
 */
export type JwkPublicKeyCore = z.infer<typeof jwkPublicKeyCoreSchema>;

/**
 * Client JWK public key accepted by `POST /api/login` and embedded in JWTs.
 * Declares standard EC JWK metadata fields explicitly so they are preserved
 * verbatim when hashing the key.
 * `POST /api/login`이 수신하고 JWT에 포함되는 클라이언트 JWK 공개키 스키마.
 * 키 해시 시 표준 EC JWK 메타데이터가 그대로 보존되도록 명시적으로 선언한다.
 */
export const loginPublicKeySchema = jwkPublicKeyCoreSchema.extend({
  key_ops: z.array(z.string()).optional(),
  ext: z.boolean().optional(),
  alg: z.string().optional(),
  use: z.string().optional(),
  kid: z.string().optional(),
});

/**
 * Type inferred from {@link loginPublicKeySchema}.
 * {@link loginPublicKeySchema}에서 추론한 타입.
 */
export type LoginPublicKey = z.infer<typeof loginPublicKeySchema>;

/**
 * Loosely shaped JWK public key record stored in IndexedDB keypair persistence.
 * IndexedDB 키 쌍 저장소에 보관되는 완화형 JWK 공개키 레코드 스키마.
 */
export const storedJwkPublicKeySchema = z.object({
  kty: z.string().optional(),
  crv: z.string().optional(),
  x: z.string().optional(),
  y: z.string().optional(),
  ext: z.boolean().optional(),
  key_ops: z.array(z.string()).optional(),
});

/**
 * Type inferred from {@link storedJwkPublicKeySchema}.
 * {@link storedJwkPublicKeySchema}에서 추론한 타입.
 */
export type StoredJwkPublicKey = z.infer<typeof storedJwkPublicKeySchema>;

/**
 * Header of a client-signed `risu-auth` ES256 JWT shared between the remote
 * client emitter and Node server verifier.
 * 원격 클라이언트 발급기와 Node 서버 검증기가 공유하는 클라이언트 서명 `risu-auth` ES256 JWT 헤더 스키마.
 */
export const authJwtHeaderSchema = z.strictObject({
  alg: z.string().min(1),
  typ: z.literal("JWT").optional(),
});

/**
 * Type inferred from {@link authJwtHeaderSchema}.
 * {@link authJwtHeaderSchema}에서 추론한 타입.
 */
export type AuthJwtHeader = z.infer<typeof authJwtHeaderSchema>;

/**
 * Payload of a client-signed `risu-auth` ES256 JWT shared between the remote
 * client emitter and Node server verifier.
 * 원격 클라이언트 발급기와 Node 서버 검증기가 공유하는 클라이언트 서명 `risu-auth` ES256 JWT 페이로드 스키마.
 */
export const authJwtPayloadSchema = z.strictObject({
  iat: nonNegativeSafeIntegerSchema.optional(),
  exp: nonNegativeSafeIntegerSchema,
  pub: loginPublicKeySchema,
});

/**
 * Type inferred from {@link authJwtPayloadSchema}.
 * {@link authJwtPayloadSchema}에서 추론한 타입.
 */
export type AuthJwtPayload = z.infer<typeof authJwtPayloadSchema>;

/**
 * Body of `POST /api/login`: the password digest plus the client public key.
 * `POST /api/login` 본문: 비밀번호 다이제스트와 클라이언트 공개키.
 */
export const loginRequestSchema = z.strictObject({
  password: z.string(),
  publicKey: loginPublicKeySchema,
});

/**
 * Type inferred from {@link loginRequestSchema}.
 * {@link loginRequestSchema}에서 추론한 타입.
 */
export type LoginRequest = z.infer<typeof loginRequestSchema>;

/**
 * Body of `POST /api/crypto`: the text to hash.
 * `POST /api/crypto` 본문: 해시할 텍스트.
 */
export const cryptoRequestSchema = z.strictObject({
  data: z.string(),
});

/**
 * Body of `POST /api/set_password`: the first password to store.
 * `POST /api/set_password` 본문: 저장할 최초 비밀번호.
 */
export const setPasswordRequestSchema = z.strictObject({
  password: z.string(),
});

/**
 * Status value returned by `GET /api/test_auth`.
 * `GET /api/test_auth`가 반환하는 인증 상태 값.
 */
export const authStatusSchema = z.enum(["unset", "success", "incorrect"]);

/**
 * Type inferred from {@link authStatusSchema}.
 * {@link authStatusSchema}에서 추론한 타입.
 */
export type AuthStatus = z.infer<typeof authStatusSchema>;

/**
 * Response body returned by `GET /api/test_auth`.
 * `GET /api/test_auth` 응답 본문 스키마.
 */
export const authStatusResponseSchema = z.strictObject({
  status: authStatusSchema,
});

/**
 * Type inferred from {@link authStatusResponseSchema}.
 * {@link authStatusResponseSchema}에서 추론한 타입.
 */
export type AuthStatusResponse = z.infer<typeof authStatusResponseSchema>;
