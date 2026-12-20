import type { CbsEntry } from "../../base";
import { ArrayLengthCbsFunction } from "./arrayLength";
import { ArrayElementCbsFunction } from "./arrayElement";
import { DictElementCbsFunction } from "./dictElement";
import { ObjectAssertCbsFunction } from "./objectAssert";
import { ElementCbsFunction } from "./element";
import { ArrayShiftCbsFunction } from "./arrayShift";
import { ArrayPopCbsFunction } from "./arrayPop";
import { ArrayPushCbsFunction } from "./arrayPush";
import { ArraySpliceCbsFunction } from "./arraySplice";
import { ArrayAssertCbsFunction } from "./arrayAssert";
import { MakeArrayCbsFunction } from "./makeArray";
import { MakeDictCbsFunction } from "./makeDict";
import { RangeCbsFunction } from "./range";
import { FilterCbsFunction } from "./filter";

/**
 * Creates all array and dictionary CBS entries.
 * 배열·딕셔너리 CBS 항목을 모두 생성합니다.
 *
 * @returns List of array and dictionary CBS entries. 배열·딕셔너리 CBS 항목 목록입니다.
 */
export function createCollectionCbsEntries(): CbsEntry[] {
  return [
    new ArrayLengthCbsFunction(),
    new ArrayElementCbsFunction(),
    new DictElementCbsFunction(),
    new ObjectAssertCbsFunction(),
    new ElementCbsFunction(),
    new ArrayShiftCbsFunction(),
    new ArrayPopCbsFunction(),
    new ArrayPushCbsFunction(),
    new ArraySpliceCbsFunction(),
    new ArrayAssertCbsFunction(),
    new MakeArrayCbsFunction(),
    new MakeDictCbsFunction(),
    new RangeCbsFunction(),
    new FilterCbsFunction(),
  ];
}
