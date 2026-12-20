import { CbsFunction } from "../../base";
import type { CbsContext } from "../../context";
import type { matcherArg, RegisterCallbackResult } from "../../types";

/**
 * CBS function `{{metadata}}`.
 * `{{metadata}}` CBS 함수입니다.
 */
export class MetadataCbsFunction extends CbsFunction {
  readonly name = "metadata";
  readonly alias = [];
  readonly description = "Returns various system and application metadata. Supported keys: mobile, local, node, version, language, modelname, etc. Returns error message for invalid keys.\n\nUsage:: {{metadata::version}}";

  /**
   * Runs `{{metadata}}` and returns the result.
   * `{{metadata}}`을 실행해 결과를 반환합니다.
   *
   * @param ctx - Shared CBS runtime context. CBS 실행 컨텍스트입니다.
   * @param _str - Raw matched CBS text (unused). 매칭된 원본 CBS 문자열입니다(미사용).
   * @param _matcherArg - Current parser state and chat info (unused). 현재 파서 상태와 채팅 정보입니다(미사용).
   * @param args - Arguments passed after `::`. `::` 뒤에 전달된 인자 목록입니다.
   * @param _vars - Temporary variables for this parse pass, or `null` (unused). 이번 파싱에서 쓰는 임시 변수 맵이며 없으면 `null`입니다(미사용).
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(
    ctx: CbsContext,
    _str: string,
    _matcherArg: matcherArg,
    args: string[],
    _vars: { [key: string]: string } | null,
  ): RegisterCallbackResult {
      const db = ctx.getSettings();
      const preset = ctx.getPresetSettings();
      switch (args[0].toLocaleLowerCase()) {
        case "mobile": {
          return ctx.isMobile ? "1" : "0";
        }
        case "local": {
          return ctx.isTauri ? "1" : "0";
        }
        case "node": {
          return ctx.isNodeServer ? "1" : "0";
        }
        case "version": {
          return ctx.appVer;
        }
        case "majorversion":
        case "majorver":
        case "major": {
          return ctx.appVer.split(".")[0];
        }
        case "language":
        case "locale":
        case "lang": {
          return db.language;
        }
        case "browserlanguage":
        case "browserlocale":
        case "browserlang": {
          return navigator.language;
        }
        case "modelshortname": {
          const modelInfo = ctx.getModelInfo(preset.aiModel);
          return modelInfo.shortName ?? modelInfo.name ?? modelInfo.id;
        }
        case "modelname": {
          const modelInfo = ctx.getModelInfo(preset.aiModel);
          return modelInfo.name ?? modelInfo.id;
        }
        case "modelinternalid": {
          const modelInfo = ctx.getModelInfo(preset.aiModel);
          return modelInfo.internalID ?? modelInfo.id;
        }
        case "modelformat": {
          const modelInfo = ctx.getModelInfo(preset.aiModel);
          return modelInfo.format.toString();
        }
        case "modelprovider": {
          const modelInfo = ctx.getModelInfo(preset.aiModel);
          return modelInfo.provider.toString();
        }
        case "modeltokenizer": {
          const modelInfo = ctx.getModelInfo(preset.aiModel);
          return modelInfo.tokenizer.toString();
        }
        case "imateapot": {
          return "🫖";
        }
        case "risutype": {
          return ctx.isTauri ? "local" : ctx.isNodeServer ? "node" : "web";
        }
        case "maxcontext": {
          return preset.maxContext.toString();
        }
        default: {
          return `Error: ${args[0]} is not a valid metadata key.`;
        }
      }
    }
}
