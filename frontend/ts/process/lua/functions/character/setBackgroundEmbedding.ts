import { getLogger } from "@logtape/logtape";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "character"]);

/**
 * Scripting API definition for `setBackgroundEmbedding`.
 * Sets the character's background HTML embedding when the id is a safe id,
 * returning false for invalid data types or missing characters.
 *
 * `setBackgroundEmbedding` 스크립팅 API 정의.
 * id가 안전한 id인 경우 캐릭터의 배경 HTML 임베딩을 설정하며, 잘못된 데이터
 * 타입이거나 캐릭터가 없는 경우 false를 반환함.
 */
export const setBackgroundEmbeddingApi: ScriptingApiDefinition = {
  name: "setBackgroundEmbedding",
  /**
   * Creates the `setBackgroundEmbedding` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `setBackgroundEmbedding` 핸들러를 생성함.
   */
  create: (ctx) => {
    return (id: string, data: string) => {
      logger.debug("setBackgroundEmbedding called: length={length}", {
        length: typeof data === "string" ? data.length : 0,
        mode: ctx.mode,
      });
      if (!ctx.safeIds.has(id)) {
        logger.debug("setBackgroundEmbedding: permission denied");
        return;
      }
      if (typeof data !== "string") return false;
      const scriptingChar = ctx.getStoredScriptingCharacter();
      if (!scriptingChar) return false;
      scriptingChar.backgroundHTML = data;
      const chaId = scriptingChar.chaId || activeSelection.chaId;
      if (chaId) {
        void (async () => {
          const sql = await getSqlStorage();
          await sql.character.update(chaId, { backgroundHTML: data });
        })();
      }
      return true;
    };
  },
};