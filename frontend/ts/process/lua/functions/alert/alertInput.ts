import { getLogger } from "@logtape/logtape";
import { alertInput } from "../../../../gui/alert";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "alert"]);

/**
 * Scripting API definition for `alertInput`.
 * Shows a text input dialog and returns the entered value.
 * The API is only available for ids present in the context's safe id set.
 *
 * `alertInput` 스크립팅 API 정의.
 * 텍스트 입력 대화상자를 표시하고 입력된 값을 반환함.
 * 이 API는 컨텍스트의 안전 ID 집합에 포함된 ID에 대해서만 사용 가능함.
 */
export const alertInputApi: ScriptingApiDefinition = {
  name: "alertInput",
  /**
   * Creates the `alertInput` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `alertInput` 핸들러를 생성함.
   */
  create: (ctx) => {
    return (id: string, value: string, defaultValue?: string) => {
      logger.debug("alertInput called: {id}", {
        id,
        length: value.length,
        mode: ctx.mode,
      });

      if (!ctx.safeIds.has(id)) {
        logger.debug("alertInput denied: id not allowed: {id}", {
          id,
          mode: ctx.mode,
        });
        return;
      }

      return alertInput(value, undefined, defaultValue);
    };
  },
};