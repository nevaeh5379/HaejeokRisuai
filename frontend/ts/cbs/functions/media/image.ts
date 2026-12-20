import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{image}}`.
 * `{{image}}` 문서 전용 CBS 항목입니다.
 */
export class ImageCbsFunction extends CbsDocFunction {
  readonly name = "image";
  readonly alias = [];
  readonly description = "Displays image asset A as image element.\n\nUsage:: {{image::imageName}}";
}
