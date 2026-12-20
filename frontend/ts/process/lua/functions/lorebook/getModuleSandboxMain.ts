import { getLogger } from "@logtape/logtape";
import { describeModuleSandbox } from "../../../modules/modules";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "lorebook"]);

/**
 * Scripting API definition for `getModuleSandboxMain`.
 * Returns a JSON string describing the active module sandbox bundle and its
 * visible members (including shared unbundled lorebook dependencies).
 *
 * `getModuleSandboxMain` 스크립팅 API 정의입니다.
 * 활성 모듈 샌드박스 번들과 노출된 멤버(공유된 비번들 로어북 의존성 포함)를
 * 설명하는 JSON 문자열을 반환합니다.
 */
export const getModuleSandboxMainApi: ScriptingApiDefinition = {
  name: "getModuleSandboxMain",
  /**
   * Creates the `getModuleSandboxMain` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `getModuleSandboxMain` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return () => {
      logger.debug("getModuleSandboxMain called", {
        sandboxGroupId: ctx.state.sandboxGroupId,
        mode: ctx.mode,
      });
      return JSON.stringify(
        describeModuleSandbox(
          ctx.state.sandboxGroupId,
          ctx.state.sandboxModuleIds,
        ),
      );
    };
  },
};
