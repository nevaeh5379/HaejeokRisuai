import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{path}}`.
 * `{{path}}` 문서 전용 CBS 항목입니다.
 */
export class PathCbsFunction extends CbsDocFunction {
  readonly name = "path";
  readonly alias = ["raw"];
  readonly description = "Returns additional asset A's path data.\n\nUsage:: {{path::assetName}}";
}
