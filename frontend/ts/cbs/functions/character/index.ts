import type { CbsEntry } from "../../base";
import { CharCbsFunction } from "./char";
import { UserCbsFunction } from "./user";
import { PersonalityCbsFunction } from "./personality";
import { DescriptionCbsFunction } from "./description";
import { ScenarioCbsFunction } from "./scenario";
import { ExampleDialogueCbsFunction } from "./exampleDialogue";
import { PersonaCbsFunction } from "./persona";
import { EmotionListCbsFunction } from "./emotionList";
import { AssetListCbsFunction } from "./assetList";
import { CharDisplayAssetCbsFunction } from "./charDisplayAsset";

/**
 * Creates all character-related CBS entries.
 * 캐릭터 관련 CBS 항목을 모두 생성합니다.
 *
 * @returns List of character-related CBS entries. 캐릭터 관련 CBS 항목 목록입니다.
 */
export function createCharacterCbsEntries(): CbsEntry[] {
  return [
    new CharCbsFunction(),
    new UserCbsFunction(),
    new PersonalityCbsFunction(),
    new DescriptionCbsFunction(),
    new ScenarioCbsFunction(),
    new ExampleDialogueCbsFunction(),
    new PersonaCbsFunction(),
    new EmotionListCbsFunction(),
    new AssetListCbsFunction(),
    new CharDisplayAssetCbsFunction(),
  ];
}
