import { CbsDocFunction } from "../../base";

/**
 * Doc-only CBS entry for `{{:else}}`.
 * `{{:else}}` 문서 전용 CBS 항목입니다.
 */
export class ElseBlockCbsFunction extends CbsDocFunction {
  readonly name = ":else";
  readonly alias = [];
  readonly description = "Else statement for CBS. Must be used inside {{#when}}. if {{#when}} is multiline, :else must be on line without additional string. if {{#when}} is used with operator 'legacy', it will not work.\n\nUsage:: {{#when condition}}...{{:else}}...{{/when}} or {{#when::not::condition}}...{{:else}}...{{/when}}";
}
