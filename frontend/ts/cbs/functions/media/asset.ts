import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{asset}}`.
 * `{{asset}}` 문서 전용 CBS 항목입니다.
 */
export class AssetCbsFunction extends CbsDocFunction {
  readonly name = "asset";
  readonly alias = [];
  readonly description = "Displays additional asset A as appropriate element type.\n\nUsage:: {{asset::assetName}}";
}
