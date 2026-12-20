import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{//}}`.
 * `{{//}}` 문서 전용 CBS 항목입니다.
 */
export class CommentLineCbsFunction extends CbsDocFunction {
  readonly name = "//";
  readonly alias = [];
  readonly description = "A comment CBS for commenting out code.\n\nUsage:: {{// this is a comment}}";
}
