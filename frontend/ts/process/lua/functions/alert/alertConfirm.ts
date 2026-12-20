import { getLogger } from "@logtape/logtape";
import { alertConfirm } from "../../../../gui/alert";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "alert"]);

/**
 * Scripting API definition for `alertConfirm`.
 * Shows a yes/no confirmation dialog and resolves to `true` only when confirmed.
 * The API is only available for ids present in the context's safe id set.
 *
 * `alertConfirm` 스크립팅 API 정의입니다.
 * 예/아니오 확인 대화상자를 표시하며, 확인할 경우에만 `true`로 해결됩니다.
 * 이 API는 컨텍스트의 안전(id) ID 집합에 포함된 ID에 대해서만 사용할 수 있습니다.
 */
export const alertConfirmApi: ScriptingApiDefinition = {
  name: "alertConfirm",
  /**
   * Creates the `alertConfirm` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `alertConfirm` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return (id: string, value: string) => {
      logger.debug("alertConfirm called: {id}", {
        id,
        length: value.length,
        mode: ctx.mode,
      });

      if (!ctx.safeIds.has(id)) {
        logger.debug("alertConfirm denied: id not allowed: {id}", {
          id,
          mode: ctx.mode,
        });
        return;
      }

      return alertConfirm(value).then((res) => (res ? true : false));
    };
  },
};