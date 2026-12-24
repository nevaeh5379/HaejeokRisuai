import { getLogger } from "@logtape/logtape";
import { hasher } from "../../../../parser/parser.svelte";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "util"]);

/**
 * Scripting API definition for `hash`.
 * Computes a SHA-256 hash of the given string value and returns it as a
 * hexadecimal string.
 *
 * `hash` 스크립팅 API 정의.
 * 주어진 문자열 값의 SHA-256 해시를 계산하고 16진수 문자열로 반환함.
 */
export const hashApi: ScriptingApiDefinition = {
  name: "hash",
  /**
   * Creates the `hash` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `hash` 핸들러를 생성함.
   */
  create: (ctx) => {
    return async (id: string, value: string) => {
      logger.debug("hash called: length={length}, mode={mode}", {
        length: typeof value === "string" ? value.length : 0,
        mode: ctx.mode,
      });

      return await hasher(new TextEncoder().encode(value));
    };
  },
};