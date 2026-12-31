import { z } from "zod";

/**
 * Client JWK public key accepted by `POST /api/login`.
 * Declares standard EC JWK metadata fields explicitly so they are preserved
 * verbatim when hashing the key.
 * `POST /api/login`이 받는 클라이언트 JWK 공개키.
 * 키 해시 시 표준 EC JWK 메타데이터가 그대로 보존되도록 명시적으로 선언한다.
 */
export const loginPublicKeySchema = z.strictObject({
  kty: z.string().min(1),
  crv: z.string().min(1),
  x: z.string().min(1),
  y: z.string().min(1),
  key_ops: z.array(z.string()).optional(),
  ext: z.boolean().optional(),
  alg: z.string().optional(),
  use: z.string().optional(),
  kid: z.string().optional(),
});
export type LoginPublicKey = z.infer<typeof loginPublicKeySchema>;

/**
 * Body of `POST /api/login`: the password digest plus the client public key.
 * `POST /api/login` 본문: 비밀번호 다이제스트와 클라이언트 공개키.
 */
export const loginRequestSchema = z.strictObject({
  password: z.string(),
  publicKey: loginPublicKeySchema,
});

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