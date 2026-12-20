import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{inlayeddata}}`.
 * `{{inlayeddata}}` 문서 전용 CBS 항목입니다.
 */
export class InlayedDataCbsFunction extends CbsDocFunction {
  readonly name = "inlayeddata";
  readonly alias = [];
  readonly description = "Displays styled inlay asset A, which inserts at model request.\n\nUsage:: {{inlayeddata::inlayName}}";
}
