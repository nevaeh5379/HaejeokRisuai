import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{img}}`.
 * `{{img}}` 문서 전용 CBS 항목입니다.
 */
export class ImgCbsFunction extends CbsDocFunction {
  readonly name = "img";
  readonly alias = [];
  readonly description = "Displays A as unstyled image element.\n\nUsage:: {{img::imageName}}";
}
