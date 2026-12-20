import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{emotion}}`.
 * `{{emotion}}` 문서 전용 CBS 항목입니다.
 */
export class EmotionCbsFunction extends CbsDocFunction {
  readonly name = "emotion";
  readonly alias = [];
  readonly description = "Displays emotion image A as image element.\n\nUsage:: {{emotion::emotionName}}";
}
