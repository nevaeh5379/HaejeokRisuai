import type { CbsEntry } from "../base";
import { createCharacterCbsEntries } from "./character";
import { createChatCbsEntries } from "./chat";
import { createPromptCbsEntries } from "./prompt";
import { createTimeCbsEntries } from "./time";
import { createVariableCbsEntries } from "./variable";
import { createLogicCbsEntries } from "./logic";
import { createMathCbsEntries } from "./math";
import { createStringCbsEntries } from "./string";
import { createCollectionCbsEntries } from "./collection";
import { createMediaCbsEntries } from "./media";
import { createSyntaxCbsEntries } from "./syntax";

/**
 * Creates all built-in CBS functions and doc-only entries across every category.
 * 모든 카테고리의 내장 CBS 함수와 문서 전용 항목을 생성합니다.
 *
 * @returns Complete list of built-in CBS entries. 전체 내장 CBS 항목 목록입니다.
 */
export function createAllCbsEntries(): CbsEntry[] {
  return [
    ...createCharacterCbsEntries(),
    ...createChatCbsEntries(),
    ...createPromptCbsEntries(),
    ...createTimeCbsEntries(),
    ...createVariableCbsEntries(),
    ...createLogicCbsEntries(),
    ...createMathCbsEntries(),
    ...createStringCbsEntries(),
    ...createCollectionCbsEntries(),
    ...createMediaCbsEntries(),
    ...createSyntaxCbsEntries(),
  ];
}
