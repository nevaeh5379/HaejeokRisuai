import { getLogger } from "@logtape/logtape";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "util"]);

/**
 * Scripting API definition for `sleep`.
 * Pauses script execution for the given amount of milliseconds and resolves
 * with `true` once the wait is over. The API is only available for ids
 * present in the context's safe id set.
 *
 * `sleep` 스크립팅 API 정의입니다.
 * 주어진 밀리초 동안 스크립트 실행을 일시 중지하고 대기 종료 후 `true`와
 * 함께 resolve됩니다. 이 API는 컨텍스트의 안전(id) ID 집합에 포함된 ID에
 * 대해서만 사용할 수 있습니다.
 */
export const sleepApi: ScriptingApiDefinition = {
  name: "sleep",
  /**
   * Creates the `sleep` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `sleep` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return (id: string, time: number) => {
      logger.debug("sleep called: time={time}, mode={mode}", {
        time,
        mode: ctx.mode,
      });

      if (!ctx.safeIds.has(id)) {
        logger.debug("sleep denied: id not allowed: {id}", {
          id,
          mode: ctx.mode,
        });
        return;
      }

      return new Promise((resolve) => {
        setTimeout(() => {
          resolve(true);
        }, time);
      });
    };
  },
};