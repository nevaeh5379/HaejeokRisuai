import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{#pure}}`.
 * `{{#pure}}` 문서 전용 CBS 항목입니다.
 */
export class PureBlockCbsFunction extends CbsDocFunction {
  readonly name = "#pure";
  readonly alias = [];
  readonly description = "displays content without any CBS processing. Useful for displaying raw HTML or other content without parsing.\n\nUsage:: {{#puredisplay}}...{{/puredisplay}}";
  readonly deprecated = {
      message:
        "Due to reparsing issue, #pure is deprecated and replaced with #puredisplay. Use #puredisplay instead.",
      replacement: "#puredisplay",
    };
}
