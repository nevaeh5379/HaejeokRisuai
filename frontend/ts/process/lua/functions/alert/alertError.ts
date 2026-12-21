import { getLogger } from "@logtape/logtape";
import { alertError } from "../../../../gui/alert";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "alert"]);

/**
 * Scripting API definition for `alertError`.
 * Shows an error alert with the given message without waiting for it to be dismissed.
 * The API is only available for ids present in the context's safe id set.
 *
 * `alertError` 스크립팅 API 정의입니다.
 * 주어진 메시지로 오류 얼럿을 표시하며, 닫힐 때까지 기다리지 않습니다.
 * 이 API는 컨텍스트의 안전(id) ID 집합에 포함된 ID에 대해서만 사용할 수 있습니다.
 */
export const alertErrorApi: ScriptingApiDefinition = {
  name: "alertError",
  /**
   * Creates the `alertError` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `alertError` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return (id: string, value: string) => {
      logger.debug("alertError called: {id}", {
        id,
        length: value.length,
        mode: ctx.mode,
      });

      if (!ctx.safeIds.has(id)) {
        logger.debug("alertError denied: id not allowed: {id}", {
          id,
          mode: ctx.mode,
        });
        return;
      }

      void alertError(value);
    };
  },
};