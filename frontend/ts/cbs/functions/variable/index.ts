import type { CbsEntry } from "../../base";
import { TempVarCbsFunction } from "./tempVar";
import { SetTempVarCbsFunction } from "./setTempVar";
import { GetVarCbsFunction } from "./getVar";
import { AddVarCbsFunction } from "./addVar";
import { SetVarCbsFunction } from "./setVar";
import { SetDefaultVarCbsFunction } from "./setDefaultVar";
import { GetGlobalVarCbsFunction } from "./getGlobalVar";

/**
 * Creates all variable CBS entries.
 * 변수 CBS 항목을 모두 생성합니다.
 *
 * @returns List of variable CBS entries. 변수 CBS 항목 목록입니다.
 */
export function createVariableCbsEntries(): CbsEntry[] {
  return [
    new TempVarCbsFunction(),
    new SetTempVarCbsFunction(),
    new GetVarCbsFunction(),
    new AddVarCbsFunction(),
    new SetVarCbsFunction(),
    new SetDefaultVarCbsFunction(),
    new GetGlobalVarCbsFunction(),
  ];
}
