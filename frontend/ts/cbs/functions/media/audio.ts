import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{audio}}`.
 * `{{audio}}` 문서 전용 CBS 항목입니다.
 */
export class AudioCbsFunction extends CbsDocFunction {
  readonly name = "audio";
  readonly alias = [];
  readonly description = "Displays audio asset A as audio element.\n\nUsage:: {{audio::audioName}}";
}
