import type { CbsEntry } from "../../base";
import { CommentLineCbsFunction } from "./commentLine";
import { CalcShorthandCbsFunction } from "./calcShorthand";
import { IfBlockCbsFunction } from "./ifBlock";
import { IfPureBlockCbsFunction } from "./ifPureBlock";
import { WhenBlockCbsFunction } from "./whenBlock";
import { ElseBlockCbsFunction } from "./elseBlock";
import { PureBlockCbsFunction } from "./pureBlock";
import { PureDisplayBlockCbsFunction } from "./pureDisplayBlock";
import { EscapeBlockCbsFunction } from "./escapeBlock";
import { EachBlockCbsFunction } from "./eachBlock";
import { SlotCbsFunction } from "./slot";
import { PositionCbsFunction } from "./position";

/**
 * Creates all syntax doc-only CBS entries.
 * 문법·블록 문서 전용 CBS 항목을 모두 생성합니다.
 *
 * @returns List of syntax doc-only CBS entries. 문법·블록 문서 전용 CBS 항목 목록입니다.
 */
export function createSyntaxCbsEntries(): CbsEntry[] {
  return [
    new CommentLineCbsFunction(),
    new CalcShorthandCbsFunction(),
    new IfBlockCbsFunction(),
    new IfPureBlockCbsFunction(),
    new WhenBlockCbsFunction(),
    new ElseBlockCbsFunction(),
    new PureBlockCbsFunction(),
    new PureDisplayBlockCbsFunction(),
    new EscapeBlockCbsFunction(),
    new EachBlockCbsFunction(),
    new SlotCbsFunction(),
    new PositionCbsFunction(),
  ];
}
