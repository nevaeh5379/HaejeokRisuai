import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{video}}`.
 * `{{video}}` 문서 전용 CBS 항목입니다.
 */
export class VideoCbsFunction extends CbsDocFunction {
  readonly name = "video";
  readonly alias = [];
  readonly description = "Displays video asset A as video element.\n\nUsage:: {{video::videoName}}";
}
