import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{#escape}}`.
 * `{{#escape}}` 문서 전용 CBS 항목입니다.
 */
export class EscapeBlockCbsFunction extends CbsDocFunction {
  readonly name = "#escape";
  readonly alias = [];
  readonly description = `Escapes curly braces and parentheses, treating content as literal text. Useful for displaying CBS syntax without evaluation.

Operators:
{{#escape::keep}} - keeps whitespace inside the block without trimming.

Usage:: {{#escape}}...{{/escape}}`;
}
