import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{//}}`.
 * `{{//}}` 문서 전용 CBS 항목.
 */
export class CommentLineCbsFunction extends CbsDocFunction {
  readonly name = "//";
  readonly alias = [];
  readonly description = "A comment CBS for commenting out code.\n\nUsage:: {{// this is a comment}}";
}
