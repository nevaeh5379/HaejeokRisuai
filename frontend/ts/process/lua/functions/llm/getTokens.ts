import { tokenize } from "../../../../tokenizer";
import type { ScriptingApiDefinition } from "../../types";

/**
 * Scripting API definition for `getTokens`.
 * Tokenizes the given text and returns the resulting token list.
 * The API is only available for ids present in the context's safe id set.
 *
 * `getTokens` 스크립팅 API 정의입니다.
 * 주어진 텍스트를 토크나이즈하고 결과를 토큰 목록으로 반환합니다.
 * 이 API는 컨텍스트의 안전(safe) ID 집합에 포함된 ID에 대해서만 사용할 수 있습니다.
 */
export const getTokensApi: ScriptingApiDefinition = {
  name: "getTokens",
  /**
   * Creates the `getTokens` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `getTokens` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return async (id: string, value: string) => {
      if (!ctx.safeIds.has(id)) return;

      return await tokenize(value);
    };
  },
};