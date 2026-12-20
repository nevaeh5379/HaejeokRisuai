import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{bg}}`.
 * `{{bg}}` 문서 전용 CBS 항목입니다.
 */
export class BgCbsFunction extends CbsDocFunction {
  readonly name = "bg";
  readonly alias = [];
  readonly description = "Displays background image A as background image element.\n\nUsage:: {{bg::backgroundName}}";
}
