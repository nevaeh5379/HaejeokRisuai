import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{bgm}}`.
 * `{{bgm}}` 문서 전용 CBS 항목입니다.
 */
export class BgmCbsFunction extends CbsDocFunction {
  readonly name = "bgm";
  readonly alias = [];
  readonly description = "Inserts background music control element.\n\nUsage:: {{bgm::musicName}}";
}
