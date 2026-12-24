import { getLogger } from "@logtape/logtape";
import { withAxModel } from "@risuai/cbs";
import { risuChatParser } from "../../../../parser/parser.svelte";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "util"]);

/**
 * Scripting API definition for `cbs`.
 * Parses the given string with the RisuAI chat parser using the current
 * scripting character, chat target, and trigger id from the scripting state,
 * converting character template macros into plain text.
 *
 * `cbs` 스크립팅 API 정의.
 * 스크립팅 상태의 현재 스크립팅 캐릭터, 채팅 대상, 트리거 ID를 사용해
 * 주어진 문자열을 RisuAI 채팅 파서로 파싱하며, 캐릭터 템플릿 매크로를
 * 일반 텍스트로 변환함.
 */
export const cbsApi: ScriptingApiDefinition = {
  name: "cbs",
  /**
   * Creates the `cbs` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `cbs` 핸들러를 생성함.
   */
  create: (ctx) => {
    return (value: string) => {
      logger.debug("cbs called: length={length}, mode={mode}", {
        length: value.length,
        mode: ctx.mode,
      });

      return withAxModel(ctx.state.subModel, () =>
        risuChatParser(value, {
          chara: ctx.getScriptingCharacter(),
          chatTarget: ctx.state.chatTarget,
          triggerId: ctx.state.triggerId,
        }),
      );
    };
  },
};