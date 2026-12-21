import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{position}}`.
 * `{{position}}` 문서 전용 CBS 항목.
 */
export class PositionCbsFunction extends CbsDocFunction {
  readonly name = "position";
  readonly alias = [];
  readonly description = "Defines the position which can be used in various features such as @@position <positionName> decorator.\n\nUsage:: {{position::positionName}}";
}
