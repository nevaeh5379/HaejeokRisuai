import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{video-img}}`.
 * `{{video-img}}` 문서 전용 CBS 항목입니다.
 */
export class VideoImgCbsFunction extends CbsDocFunction {
  readonly name = "video-img";
  readonly alias = [];
  readonly description = "Displays video asset A as image-like element.\n\nUsage:: {{video-img::videoName}}";
}
