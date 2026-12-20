import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{?}}`.
 * `{{?}}` 문서 전용 CBS 항목입니다.
 */
export class CalcShorthandCbsFunction extends CbsDocFunction {
  readonly name = "?";
  readonly alias = [];
  readonly description = "Runs math operations on numbers. Supports +, -, *, /, %, ^ (exponentiation), % (modulo), < (less than), > (greater than), <= (less than or equal), >= (greater than or equal), == (equal), != (not equal), and brackets for grouping.\n\nUsage:: {{? 1+2}} → 3, {{? (2*3)+4}} → 10";
}
