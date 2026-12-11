import { getLogger } from "@logtape/logtape";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "util"]);

/**
 * Scripting API definition for `logMain`.
 * Parses the given JSON string and prints the parsed value to the console.
 *
 * `logMain` 스크립팅 API 정의입니다.
 * 주어진 JSON 문자열을 파싱하고 파싱된 값을 콘솔에 출력합니다.
 */
export const logMainApi: ScriptingApiDefinition = {
  name: "logMain",
  /**
   * Creates the `logMain` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `logMain` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return (value: string) => {
      logger.debug("logMain called: length={length}, mode={mode}", {
        length: value?.length ?? 0,
        mode: ctx.mode,
      });

      console.log(JSON.parse(value));
    };
  },
};