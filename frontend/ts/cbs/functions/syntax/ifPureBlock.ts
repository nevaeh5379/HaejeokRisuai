import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{#if_pure}}`.
 * `{{#if_pure}}` 문서 전용 CBS 항목입니다.
 */
export class IfPureBlockCbsFunction extends CbsDocFunction {
  readonly name = "#if_pure";
  readonly alias = [];
  readonly description = 'Conditional statement for CBS, which has keep whitespace handling. 1 and "true" are truty, and otherwise false.\n\nUsage:: {{#if_pure condition}}...{{/if_pure}}';
  readonly deprecated = {
      message:
        "Due to limitations of adding operators, #if_pure is deprecated and replaced with #when with keep operator. Use #when::keep::condition instead.",
      replacement: "#when",
    };
}
