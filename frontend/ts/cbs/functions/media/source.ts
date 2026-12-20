import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{source}}`.
 * `{{source}}` 문서 전용 CBS 항목입니다.
 */
export class SourceCbsFunction extends CbsDocFunction {
  readonly name = "source";
  readonly alias = [];
  readonly description = 'Returns the source URL of user or character\'s profile. argument must be "user" or "char".\n\nUsage:: {{source::user}} or {{source::char}}';
}
