import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{inlay}}`.
 * `{{inlay}}` 문서 전용 CBS 항목입니다.
 */
export class InlayCbsFunction extends CbsDocFunction {
  readonly name = "inlay";
  readonly alias = [];
  readonly description = "Displays unstyled inlay asset A, which doesn't inserts at model request.\n\nUsage:: {{inlay::inlayName}}";
}
