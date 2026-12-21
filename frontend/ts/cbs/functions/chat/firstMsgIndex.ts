import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{firstmsgindex}}`.
 * `{{firstmsgindex}}` CBS 함수입니다.
 */
export class FirstMsgIndexCbsFunction extends CbsFunction {
  readonly name = "firstmsgindex";
  readonly alias = ["firstmessageindex", "first_msg_index"];
  readonly description = "Returns the index of the selected first message/alternate greeting as a string. -1 indicates the default first message is used.\n\nUsage:: {{firstmsgindex}}";

  /**
   * Runs `{{firstmsgindex}}` and returns the result.
   * `{{firstmsgindex}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg]: CbsExecuteParams): RegisterCallbackResult {
      const { chat } = ctx.getRoom(matcherArg);
      return (chat?.fmIndex ?? -1).toString();
    }
}
