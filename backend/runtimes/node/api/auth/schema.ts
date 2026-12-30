import { z } from "zod";

/**
 * Body of `POST /api/login`: the password digest plus the client public key.
 * The public key is hashed as JSON, so its shape stays open.
 * `POST /api/login` 본문: 비밀번호 다이제스트와 클라이언트 공개키.
 * 공개키는 JSON으로 해시되므로 형태가 고정되지 않는다.
 */
export const loginRequestSchema = z.strictObject({
  password: z.string(),
  publicKey: z.unknown(),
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