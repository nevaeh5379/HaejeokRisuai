import type { CbsEntry } from "../../base";
import { EqualCbsFunction } from "./equal";
import { NotEqualCbsFunction } from "./notEqual";
import { GreaterCbsFunction } from "./greater";
import { LessCbsFunction } from "./less";
import { GreaterEqualCbsFunction } from "./greaterEqual";
import { LessEqualCbsFunction } from "./lessEqual";
import { AndCbsFunction } from "./and";
import { OrCbsFunction } from "./or";
import { NotCbsFunction } from "./not";
import { AllCbsFunction } from "./all";
import { AnyCbsFunction } from "./any";

/**
 * Creates all comparison and logic CBS entries.
 * 비교·논리 CBS 항목을 모두 생성합니다.
 *
 * @returns List of comparison and logic CBS entries. 비교·논리 CBS 항목 목록입니다.
 */
export function createLogicCbsEntries(): CbsEntry[] {
  return [
    new EqualCbsFunction(),
    new NotEqualCbsFunction(),
    new GreaterCbsFunction(),
    new LessCbsFunction(),
    new GreaterEqualCbsFunction(),
    new LessEqualCbsFunction(),
    new AndCbsFunction(),
    new OrCbsFunction(),
    new NotCbsFunction(),
    new AllCbsFunction(),
    new AnyCbsFunction(),
  ];
}
