import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{inlayed}}`.
 * `{{inlayed}}` 문서 전용 CBS 항목입니다.
 */
export class InlayedCbsFunction extends CbsDocFunction {
  readonly name = "inlayed";
  readonly alias = [];
  readonly description = "Displays styled inlay asset A, which doesn't inserts at model request.\n\nUsage:: {{inlayed::inlayName}}";
}
