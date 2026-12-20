import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{#puredisplay}}`.
 * `{{#puredisplay}}` 문서 전용 CBS 항목입니다.
 */
export class PureDisplayBlockCbsFunction extends CbsDocFunction {
  readonly name = "#puredisplay";
  readonly alias = [];
  readonly description = "displays content without any CBS processing. Useful for displaying raw HTML or other content without parsing.\n\nUsage:: {{#puredisplay}}...{{/puredisplay}}";
}
