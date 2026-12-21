import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
import type {
  customscript,
  loreBook,
  triggerscript,
} from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { CharacterBook } from "./types";

/** Asset id dictionary keyed by card asset index. 카드 에셋 인덱스별 에셋 id 사전입니다. */
export type ImportAssetDict = { [key: string]: string };

/** Typed view of the `risuai` card extension object. `risuai` 카드 확장 객체의 타입 표현입니다. */
export type RisuaiExtensions = {
  emotions?: [string, string][];
  bias?: [string, number][];
  viewScreen?: "emotion" | "none" | "imggen";
  customScripts?: customscript[];
  utilityBot?: boolean;
  sdData?: [string, string][];
  additionalAssets?: string[][];
  backgroundHTML?: string;
  license?: string;
  triggerscript?: triggerscript[];
  private?: boolean;
  additionalText?: string;
  largePortrait?: boolean;
  lorePlus?: boolean;
  inlayViewScreen?: boolean;
  newGenData?: character["newGenData"];
  vits?: { [key: string]: string };
  lowLevelAccess?: boolean;
  source?: string[];
  defaultVariables?: string;
  prebuiltAssetCommand?: boolean;
  prebuiltAssetExclude?: string[];
  prebuiltAssetStyle?: string;
  toggles?: string;
  moduleNamespace?: string;
  hideChatIcon?: boolean;
  onboarding?: JsonValue;
};

/** Normalized v3 asset entry with runtime-optional fields. 런타임 선택 필드를 갖는 정규화된 v3 에셋 엔트리입니다. */
export type V3Asset = {
  type: string | undefined;
  uri: string;
  name: string | undefined;
  ext: string | undefined;
};

/** Card data normalized from any import source. 모든 가져오기 출처에서 정규화된 카드 데이터입니다. */
export type NormalizedCardData = {
  name?: string;
  description?: string;
  personality?: string;
  scenario?: string;
  first_mes?: string;
  mes_example?: string;
  creator_notes?: string;
  system_prompt?: string;
  post_history_instructions?: string;
  alternate_greetings?: string[];
  tags?: string[];
  creator?: string;
  character_version?: string;
  character_book?: CharacterBook;
  risuai?: RisuaiExtensions;
  extensions?: JsonObject;
  assets?: V3Asset[];
  nickname?: string;
  source?: string[];
  group_only_greetings?: string[];
  creation_date?: number;
  modification_date?: number;
};

/** Card normalized to the shared import shape. 공유 가져오기 형태로 정규화된 카드입니다. */
export type NormalizedCard = {
  spec: "chara_card_v2" | "chara_card_v3";
  data: NormalizedCardData;
};

/** File argument of the shared import process. 공유 가져오기 프로세스의 파일 인자입니다. */
export type ImportProcessFile = {
  name: string;
  data: Uint8Array | File | ReadableStream<Uint8Array>;
  lightningRealmImport?: boolean;
  returnCharacter?: boolean;
};

/** Options of the normalized card import. 정규화된 카드 가져오기 옵션입니다. */
export type CardImportOptions = {
  img?: Uint8Array;
  mode?: "hub" | "normal";
  assetDict?: ImportAssetDict;
  overrideLorebook?: loreBook[] | null;
  returnValue?: boolean;
};

/** Public extra options of `importCharacterCardSpec`. `importCharacterCardSpec`의 공개 추가 옵션입니다. */
export type CardSpecPublicOptions = {
  assetDict?: ImportAssetDict;
  overrideLorebook?: loreBook[] | null;
  returnValue?: boolean;
};