import { getLogger } from "@logtape/logtape";
import { displayController } from "../../../../chatRender";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "util"]);

/**
 * Scripting API definition for `reloadDisplay`.
 * Increments the GUI reload pointer, asking the frontend to refresh the
 * display. The API is only available for ids present in the context's safe
 * id set.
 *
 * `reloadDisplay` 스크립팅 API 정의.
 * GUI 새로고침 포인터를 증가시켜 프론트엔드가 디스플레이를 새로고침하도록
 * 요청함. 컨텍스트의 안전 ID 집합에 포함된 ID에 대해서만 사용 가능함.
 */
export const reloadDisplayApi: ScriptingApiDefinition = {
  name: "reloadDisplay",
  /**
   * Creates the `reloadDisplay` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `reloadDisplay` 핸들러를 생성함.
   */
  create: (ctx) => {
    return (id: string) => {
      logger.debug("reloadDisplay called: mode={mode}", { mode: ctx.mode });

      if (!ctx.safeIds.has(id)) {
        logger.debug("reloadDisplay denied: id not allowed: {id}", {
          id,
          mode: ctx.mode,
        });
        return;
      }

      if (ctx.state.messagesMutated && ctx.state.flushMessages) {
        void ctx.state.flushMessages().finally(() => {
          displayController.reload();
        });
        return;
      }

      displayController.reload();
    };
  },
};