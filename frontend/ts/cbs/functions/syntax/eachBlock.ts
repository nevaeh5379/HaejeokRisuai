import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{#each}}`.
 * `{{#each}}` 문서 전용 CBS 항목입니다.
 */
export class EachBlockCbsFunction extends CbsDocFunction {
  readonly name = "#each";
  readonly alias = [":each"];
  readonly description = `Iterates over an array.

Operators:
{{#each::keep A as V}} - keeps whitespace inside the block without trimming.

Usage:: {{#each A as V}} ... {{slot::V}} ... {{/each}}`;
}
