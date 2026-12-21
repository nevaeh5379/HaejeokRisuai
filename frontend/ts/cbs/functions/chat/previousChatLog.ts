import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{previouschatlog}}`.
 * `{{previouschatlog}}` CBS 함수입니다.
 */
export class PreviousChatLogCbsFunction extends CbsFunction {
  readonly name = "previouschatlog";
  readonly alias = ["previous_chat_log"];
  readonly description = 'Retrieves the message content at the specified index in the chat history. Returns "Out of range" if index is invalid.\n\nUsage:: {{previouschatlog::5}}';

  /**
   * Runs `{{previouschatlog}}` and returns the result.
   * `{{previouschatlog}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , matcherArg, args]: CbsExecuteParams): RegisterCallbackResult {
      const { chat } = ctx.getRoom(matcherArg);
      return chat?.message[Number(args[0])]?.data ?? "Out of range";
    }
}
