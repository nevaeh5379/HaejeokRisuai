import { getLogger } from "@logtape/logtape";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "character"]);

/**
 * Scripting API definition for `getBackgroundEmbedding`.
 * Returns the character's background HTML embedding when the id is a safe
 * id, or an empty string if no character is available.
 *
 * `getBackgroundEmbedding` 스크립팅 API 정의입니다.
 * id가 안전한 id인 경우 캐릭터의 배경 HTML 임베딩을 반환하며, 사용 가능한
 * 캐릭터가 없는 경우 빈 문자열을 반환합니다.
 */
export const getBackgroundEmbeddingApi: ScriptingApiDefinition = {
  name: "getBackgroundEmbedding",
  /**
   * Creates the `getBackgroundEmbedding` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `getBackgroundEmbedding` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return (id: string) => {
      logger.debug("getBackgroundEmbedding called: id={id}", {
        id,
        mode: ctx.mode,
      });
      if (!ctx.safeIds.has(id)) {
        logger.debug("getBackgroundEmbedding: permission denied");
        return;
      }
      return ctx.getScriptingCharacter()?.backgroundHTML ?? "";
    };
  },
};