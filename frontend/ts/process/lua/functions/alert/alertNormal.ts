import { getLogger } from "@logtape/logtape";
import { alertNormal } from "../../../../gui/alert";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "alert"]);

/**
 * Scripting API definition for `alertNormal`.
 * Shows a plain (non error) alert message without waiting for it to be dismissed.
 * The API is only available for ids present in the context's safe id set.
 *
 * `alertNormal` 스크립팅 API 정의입니다.
 * 일반(오류가 아닌) 얼럿 메시지를 표시하며, 닫힐 때까지 기다리지 않습니다.
 * 이 API는 컨텍스트의 안전(id) ID 집합에 포함된 ID에 대해서만 사용할 수 있습니다.
 */
export const alertNormalApi: ScriptingApiDefinition = {
  name: "alertNormal",
  /**
   * Creates the `alertNormal` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `alertNormal` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return (id: string, value: string) => {
      logger.debug("alertNormal called: {id}", {
        id,
        length: value.length,
        mode: ctx.mode,
      });

      if (!ctx.safeIds.has(id)) {
        logger.debug("alertNormal denied: id not allowed: {id}", {
          id,
          mode: ctx.mode,
        });
        return;
      }

      alertNormal(value);
    };
  },
};