import { z } from "zod";

/**
 * Body of `POST /api/login`: the password digest plus the client public key.
 * The public key is hashed as JSON, so its shape stays open.
 * `POST /api/login`의 본문: 비밀번호 다이제스트와 클라이언트 공개키입니다.
 * 공개키는 JSON으로 해시되므로 형태가 열려 있습니다.
 */
export const loginRequestSchema = z.object({
  password: z.string(),
  publicKey: z.unknown(),
});

/**
 * Body of `POST /api/crypto`: the text to hash.
 * `POST /api/crypto`의 본문: 해시할 텍스트입니다.
 */
export const cryptoRequestSchema = z.object({
  data: z.string(),
});

/**
 * Body of `POST /api/set_password`: the first password to store.
 * `POST /api/set_password`의 본문: 저장할 최초 비밀번호입니다.
 */
export const setPasswordRequestSchema = z.object({
  password: z.string(),
});