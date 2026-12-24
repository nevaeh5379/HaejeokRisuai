import { getLogger } from "@logtape/logtape";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "character"]);

/**
 * Scripting API definition for `setDescription`.
 * Sets the character's description when the id is a safe id, throwing on
 * invalid data types or group characters.
 *
 * `setDescription` 스크립팅 API 정의.
 * id가 안전한 id인 경우 캐릭터의 설명을 설정하며, 잘못된 데이터 타입이거나
 * 그룹 캐릭터인 경우 예외를 발생시킴.
 */
export const setDescriptionApi: ScriptingApiDefinition = {
  name: "setDescription",
  /**
   * Creates the `setDescription` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `setDescription` 핸들러를 생성함.
   */
  create: (ctx) => {
    return (id: string, desc: string) => {
      logger.debug("setDescription called: length={length}", {
        length: typeof desc === "string" ? desc.length : 0,
        mode: ctx.mode,
      });
      if (!ctx.safeIds.has(id)) {
        logger.debug("setDescription: permission denied");
        return;
      }
      if (typeof desc !== "string") throw new Error("Invalid data type");
      const scriptingChar = ctx.getStoredScriptingCharacter();
      if (!scriptingChar || scriptingChar.type === "group") {
        throw new Error("Character is a group");
      }

      scriptingChar.desc = desc;
      const chaId = scriptingChar.chaId || activeSelection.chaId;
      if (chaId) {
        void (async () => {
          const sql = await getSqlStorage();
          await sql.character.update(chaId, { desc });
        })();
      }
    };
  },
};