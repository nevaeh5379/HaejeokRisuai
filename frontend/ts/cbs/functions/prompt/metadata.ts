import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { CbsContext } from "../../context";
import type {
  PresetState,
  RegisterCallbackResult,
  SettingsState,
} from "../../types";
import type { LLMModel } from "../../../model/types";

const STATIC_METADATA: ReadonlyMap<
  string,
  (ctx: CbsContext, db: SettingsState) => string
> = new Map<string, (ctx: CbsContext, db: SettingsState) => string>([
  ["mobile", (ctx) => (ctx.isMobile ? "1" : "0")],
  ["local", (ctx) => (ctx.isTauri ? "1" : "0")],
  ["node", (ctx) => (ctx.isNodeServer ? "1" : "0")],
  ["version", (ctx) => ctx.appVer],
  ["majorversion", (ctx) => ctx.appVer.split(".")[0]],
  ["majorver", (ctx) => ctx.appVer.split(".")[0]],
  ["major", (ctx) => ctx.appVer.split(".")[0]],
  ["language", (_ctx, db) => db.language],
  ["locale", (_ctx, db) => db.language],
  ["lang", (_ctx, db) => db.language],
  ["browserlanguage", () => navigator.language],
  ["browserlocale", () => navigator.language],
  ["browserlang", () => navigator.language],
]);

const MODEL_METADATA: ReadonlyMap<string, (modelInfo: LLMModel) => string> =
  new Map<string, (modelInfo: LLMModel) => string>([
    ["modelshortname", (modelInfo) => modelInfo.shortName ?? modelInfo.name],
    ["modelname", (modelInfo) => modelInfo.name],
    ["modelinternalid", (modelInfo) => modelInfo.internalID ?? modelInfo.id],
    ["modelformat", (modelInfo) => modelInfo.format.toString()],
    ["modelprovider", (modelInfo) => modelInfo.provider.toString()],
    ["modeltokenizer", (modelInfo) => modelInfo.tokenizer.toString()],
  ]);

/**
 * Resolves the current runtime type label used by the `risutype` metadata key.
 * `risutype` 메타데이터 키에서 쓰는 현재 실행 환경 유형 라벨을 결정합니다.
 *
 * @param ctx - Shared CBS runtime context. CBS 실행 컨텍스트입니다.
 * @returns `"local"`, `"node"`, or `"web"`. `"local"`, `"node"`, 또는 `"web"`입니다.
 */
function resolveRisuType(ctx: CbsContext): string {
  if (ctx.isTauri) return "local";
  if (ctx.isNodeServer) return "node";
  return "web";
}

/**
 * CBS function `{{metadata}}`.
 * `{{metadata}}` CBS 함수입니다.
 */
export class MetadataCbsFunction extends CbsFunction {
  readonly name = "metadata";
  readonly alias = [];
  readonly description =
    "Returns various system and application metadata. Supported keys: mobile, local, node, version, language, modelname, etc. Returns error message for invalid keys.\n\nUsage:: {{metadata::version}}";

  /**
   * Runs `{{metadata}}` and returns the result.
   * `{{metadata}}`을 실행해 결과를 반환합니다.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`이며 필요한 항목만 구조 분해합니다.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`입니다.
   */
  execute(...[ctx, , , args]: CbsExecuteParams): RegisterCallbackResult {
    const db = ctx.getSettings();
    const preset: PresetState = ctx.getPresetSettings();
    const key = args[0].toLocaleLowerCase();
    if (key === "imateapot") return "🫖";
    if (key === "risutype") return resolveRisuType(ctx);
    if (key === "maxcontext") return preset.maxContext.toString();

    const staticResolver = STATIC_METADATA.get(key);
    if (staticResolver) return staticResolver(ctx, db);

    const modelResolver = MODEL_METADATA.get(key);
    if (modelResolver) return modelResolver(ctx.getModelInfo(preset.aiModel));

    return `Error: ${args[0]} is not a valid metadata key.`;
  }
}
