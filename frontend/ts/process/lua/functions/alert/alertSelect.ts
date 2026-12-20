import { getLogger } from "@logtape/logtape";
import { alertSelect } from "../../../../gui/alert";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "alert"]);

/**
 * Scripting API definition for `alertSelect`.
 * Shows a select list dialog and returns the selected value.
 * The API is only available for ids present in the context's safe id set.
 *
 * `alertSelect` 스크립팅 API 정의입니다.
 * 선택 목록 대화상자를 표시하고 선택된 값을 반환합니다.
 * 이 API는 컨텍스트의 안전(id) ID 집합에 포함된 ID에 대해서만 사용할 수 있습니다.
 */
export const alertSelectApi: ScriptingApiDefinition = {
  name: "alertSelect",
  /**
   * Creates the `alertSelect` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `alertSelect` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return (id: string, value: string[]) => {
      logger.debug("alertSelect called: {id}", {
        id,
        count: value.length,
        mode: ctx.mode,
      });

      if (!ctx.safeIds.has(id)) {
        logger.debug("alertSelect denied: id not allowed: {id}", {
          id,
          mode: ctx.mode,
        });
        return;
      }

      return alertSelect(value);
    };
  },
};