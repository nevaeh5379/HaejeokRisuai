import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{#if}}`.
 * `{{#if}}` 문서 전용 CBS 항목입니다.
 */
export class IfBlockCbsFunction extends CbsDocFunction {
  readonly name = "#if";
  readonly alias = [];
  readonly description = 'Conditional statement for CBS. 1 and "true" are truty, and otherwise false.\n\nUsage:: {{#if condition}}...{{/if}}.';
  readonly deprecated = {
      message:
        "Due to limitations of adding operators, #if is deprecated and replaced with #when. Use #when instead.",
      replacement: "#when",
    };
}
