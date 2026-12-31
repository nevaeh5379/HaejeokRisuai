import { z } from "zod";

/**
 * Client JWK public key accepted by `POST /api/login`.
 * Uses `z.looseObject` because extra JWK metadata (such as `key_ops` and `ext`)
 * is preserved verbatim when hashing the key.
 * `POST /api/login`이 받는 클라이언트 JWK 공개키.
 * `key_ops`나 `ext` 같은 추가 JWK 메타데이터를 해시할 때 그대로 보존해야 하므로 `z.looseObject`를 사용한다.
 */
export const loginPublicKeySchema = z.looseObject({
  kty: z.string().min(1),
  crv: z.string().min(1),
  x: z.string().min(1),
  y: z.string().min(1),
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