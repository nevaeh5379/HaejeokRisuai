import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{slot}}`.
 * `{{slot}}` 문서 전용 CBS 항목입니다.
 */
export class SlotCbsFunction extends CbsDocFunction {
  readonly name = "slot";
  readonly alias = [];
  readonly description = "Used in various CBS functions to access specific slots or properties.\n\nUsage:: {{slot::propertyName}} or {{slot}}, depending on context.";
}
