import { z } from "zod";
import { triggerscriptSchema } from "./importTriggerSchema";
import type { loreBook } from "@risuai/protocol/domain/database.ts";
import type { CharacterBook } from "./types";

/**
 * Wraps an optional schema so external `null` values normalize to `undefined`.
 * 외부 `null` 값을 `undefined`로 정규화하는 선택 스키마 래퍼.
 *
 * @param schema - Required schema for the field. 필드의 필수 스키마.
 * @returns Optional schema accepting `null` and `undefined`. `null`과 `undefined`를 허용하는 선택 스키마.
 */
export function nullishField<T extends z.ZodType>(schema: T) {
  return z.optional(schema.nullish().transform((value) => value ?? undefined));
}

/** Zod schema for one module request rule. 모듈 요청 규칙 하나의 Zod 스키마. */
const moduleRequestRuleSchema = z.strictObject({
  enabled: z.boolean(),
  phrases: z.array(z.string()),
  sourceModuleId: nullishField(z.string()),
  role: nullishField(z.enum(["user", "assistant", "system"])),
  lastMessages: nullishField(z.number()),
  matchMode: nullishField(z.enum(["any", "all", "all_request"])),
});

/** Zod schema for the known character-level extension fields. 캐릭터 레벨 확장 필드의 Zod 스키마. */
export const cardExtensionsSchema = z.strictObject({
  moduleSubModel: nullishField(z.string()),
  moduleSubModelRequestRules: nullishField(z.array(moduleRequestRuleSchema)),
  moduleNoneImage: nullishField(z.boolean()),
  pngExif: nullishField(z.record(z.string(), z.string())),
  risuRealmImportId: nullishField(z.string()),
});

/** Concrete character-level extension fields. 구체적인 캐릭터 레벨 확장 필드. */
export type CardExtensions = z.infer<typeof cardExtensionsSchema>;

/** Zod schema for the known character book extension fields. 캐릭터북 확장 필드의 Zod 스키마. */
export const charBookExtensionsSchema = z.strictObject({
  risu_fullWordMatching: nullishField(z.boolean()),
  risu_case_sensitive: nullishField(z.boolean()),
  risu_activationPercent: nullishField(z.number()),
  risu_loreCache: nullishField(
    z.strictObject({ key: z.string(), data: z.array(z.string()) }),
  ),
  selectiveLogic: nullishField(z.number()),
  useProbability: nullishField(z.boolean()),
  probability: nullishField(z.number()),
  position: nullishField(z.number()),
  depth: nullishField(z.number()),
  role: nullishField(z.number()),
  delay: nullishField(z.number()),
  match_whole_words: nullishField(z.boolean()),
});

/** Zod schema for one custom script. 커스텀 스크립트 하나의 Zod 스키마. */
const customScriptSchema = z.strictObject({
  comment: z.string(),
  in: z.string(),
  out: z.string(),
  type: z.string(),
  flag: nullishField(z.string()),
  ableFlag: nullishField(z.boolean()),
});

/** Zod schema for the new generation settings. 새로운 생성 설정의 Zod 스키마. */
const newGenDataSchema = z.strictObject({
  prompt: z.string(),
  negative: z.string(),
  instructions: z.string(),
  emotionInstructions: z.string(),
});

/** Zod schema for one raw onboarding option payload. 원본 온보딩 선택지 페이로드 하나의 Zod 스키마. */
const onboardingOptionSchema = z.strictObject({
  label: nullishField(z.string()),
  value: nullishField(z.string()),
});

/** Zod schema for one raw onboarding question payload. 원본 온보딩 질문 페이로드 하나의 Zod 스키마. */
const onboardingQuestionSchema = z.strictObject({
  id: nullishField(z.string()),
  title: nullishField(z.string()),
  description: nullishField(z.string()),
  type: nullishField(z.enum(["single", "multiple", "text"])),
  varName: nullishField(z.string()),
  required: nullishField(z.boolean()),
  options: nullishField(z.array(onboardingOptionSchema)),
  placeholder: nullishField(z.string()),
});

/** Zod schema for a raw onboarding payload. 원본 온보딩 페이로드의 Zod 스키마. */
const onboardingPayloadSchema = z.strictObject({
  enabled: nullishField(z.boolean()),
  mode: nullishField(z.enum(["form", "html"])),
  title: nullishField(z.string()),
  description: nullishField(z.string()),
  questions: nullishField(z.array(onboardingQuestionSchema)),
  html: nullishField(z.string()),
  floatingButton: nullishField(z.boolean()),
});

/** Raw onboarding payload carried until `normalizeOnboarding` runs. 정규화 전까지 전달되는 원본 온보딩 페이로드. */
export type RisuaiOnboardingPayload = z.infer<typeof onboardingPayloadSchema>;

/** Zod schema for the typed `risuai` card extension object. 타입화된 `risuai` 카드 확장 객체의 Zod 스키마. */
export const risuaiExtensionsSchema = z.strictObject({
  emotions: nullishField(z.array(z.tuple([z.string(), z.string()]))),
  bias: nullishField(z.array(z.tuple([z.string(), z.number()]))),
  viewScreen: nullishField(z.enum(["emotion", "none", "imggen"])),
  customScripts: nullishField(z.array(customScriptSchema)),
  utilityBot: nullishField(z.boolean()),
  sdData: nullishField(z.array(z.tuple([z.string(), z.string()]))),
  additionalAssets: nullishField(z.array(z.array(z.string()).min(2))),
  backgroundHTML: nullishField(z.string()),
  license: nullishField(z.string()),
  triggerscript: nullishField(z.array(triggerscriptSchema)),
  private: nullishField(z.boolean()),
  additionalText: nullishField(z.string()),
  largePortrait: nullishField(z.boolean()),
  lorePlus: nullishField(z.boolean()),
  inlayViewScreen: nullishField(z.boolean()),
  newGenData: nullishField(newGenDataSchema),
  vits: nullishField(z.record(z.string(), z.string())),
  lowLevelAccess: nullishField(z.boolean()),
  source: nullishField(z.array(z.string())),
  defaultVariables: nullishField(z.string()),
  prebuiltAssetCommand: nullishField(z.boolean()),
  prebuiltAssetExclude: nullishField(z.array(z.string())),
  prebuiltAssetStyle: nullishField(z.string()),
  toggles: nullishField(z.string()),
  moduleNamespace: nullishField(z.string()),
  hideChatIcon: nullishField(z.boolean()),
  onboarding: nullishField(onboardingPayloadSchema),
});

/** Typed view of the `risuai` card extension object. `risuai` 카드 확장 객체의 타입 표현. */
export type RisuaiExtensions = z.infer<typeof risuaiExtensionsSchema>;

/** Zod schema for a v3 asset entry. v3 에셋 엔트리의 Zod 스키마. */
export const v3AssetSchema = z.strictObject({
  type: nullishField(z.string()),
  uri: z.string(),
  name: nullishField(z.string()),
  ext: nullishField(z.string()),
});

/** Normalized v3 asset entry with runtime-optional fields. 런타임 선택 필드를 갖는 정규화된 v3 에셋 엔트리. */
export type V3Asset = z.infer<typeof v3AssetSchema>;

/** Zod schema for the raw card extension object including `risuai`. `risuai`를 포함한 원본 카드 확장 객체의 Zod 스키마. */
export const rawCardExtensionsSchema = cardExtensionsSchema.extend({
  risuai: nullishField(risuaiExtensionsSchema),
});

/** Raw card extension object. 원본 카드 확장 객체. */
export type RawCardExtensions = z.infer<typeof rawCardExtensionsSchema>;

/** Zod schema for one raw character book entry. 원본 캐릭터북 엔트리 하나의 Zod 스키마. */
const rawCharBookEntrySchema = z.strictObject({
  keys: nullishField(z.array(z.string())),
  content: nullishField(z.string()),
  extensions: nullishField(charBookExtensionsSchema),
  enabled: nullishField(z.boolean()),
  insertion_order: nullishField(z.number()),
  name: nullishField(z.string()),
  priority: nullishField(z.number()),
  id: nullishField(z.number()),
  comment: nullishField(z.string()),
  selective: nullishField(z.boolean()),
  secondary_keys: nullishField(z.array(z.string())),
  constant: nullishField(z.boolean()),
  position: nullishField(z.enum(["before_char", "after_char"])),
  case_sensitive: nullishField(z.boolean()),
  use_regex: nullishField(z.boolean()),
  mode: nullishField(z.string()),
  folder: nullishField(z.string()),
});

/** Raw character book entry. 원본 캐릭터북 엔트리. */
export type RawCharBookEntry = z.infer<typeof rawCharBookEntrySchema>;

/** Zod schema for a raw character book. 원본 캐릭터북의 Zod 스키마. */
const rawCharacterBookSchema = z.strictObject({
  name: nullishField(z.string()),
  description: nullishField(z.string()),
  scan_depth: nullishField(z.number()),
  token_budget: nullishField(z.number()),
  recursive_scanning: nullishField(z.boolean()),
  extensions: nullishField(charBookExtensionsSchema),
  entries: nullishField(z.array(rawCharBookEntrySchema)),
});

/** Raw character book. 원본 캐릭터북. */
export type RawCharacterBook = z.infer<typeof rawCharacterBookSchema>;

/** Zod schema for the legacy numeric-or-string character version. 레거시 숫자/문자열 캐릭터 버전의 Zod 스키마. */
const characterVersionSchema = nullishField(
  z.union([z.string(), z.number()]).transform((value) =>
    typeof value === "number" ? String(value) : value,
  ),
);

/** Zod schema for raw card data. 원본 카드 데이터의 Zod 스키마. */
const rawCardDataSchema = z.strictObject({
  name: nullishField(z.string()),
  description: nullishField(z.string()),
  personality: nullishField(z.string()),
  scenario: nullishField(z.string()),
  first_mes: nullishField(z.string()),
  mes_example: nullishField(z.string()),
  creator_notes: nullishField(z.string()),
  system_prompt: nullishField(z.string()),
  post_history_instructions: nullishField(z.string()),
  alternate_greetings: nullishField(z.array(z.string())),
  tags: nullishField(z.array(z.string())),
  creator: nullishField(z.string()),
  character_version: characterVersionSchema,
  character_book: nullishField(rawCharacterBookSchema),
  extensions: nullishField(rawCardExtensionsSchema),
  assets: nullishField(z.array(v3AssetSchema)),
  nickname: nullishField(z.string()),
  source: nullishField(z.array(z.string())),
  group_only_greetings: nullishField(z.array(z.string())),
  creation_date: nullishField(z.number()),
  modification_date: nullishField(z.number()),
});

/** Raw card data object. 원본 카드 데이터 객체. */
export type RawCardData = z.infer<typeof rawCardDataSchema>;

/** Zod schema for a raw card JSON object, including legacy flat cards. 레거시 평면 카드를 포함한 원본 카드 JSON 객체의 Zod 스키마. */
export const rawCardSchema = z.strictObject({
  spec: nullishField(z.string()),
  spec_version: nullishField(z.string()),
  data: nullishField(rawCardDataSchema),
  name: nullishField(z.string()),
  description: nullishField(z.string()),
  personality: nullishField(z.string()),
  scenario: nullishField(z.string()),
  first_mes: nullishField(z.string()),
  mes_example: nullishField(z.string()),
  chat: nullishField(z.string()),
  create_date: nullishField(z.string()),
  char_name: nullishField(z.string()),
  char_persona: nullishField(z.string()),
  char_greeting: nullishField(z.string()),
});

/** Raw card JSON object. 원본 카드 JSON 객체. */
export type RawCardObject = z.infer<typeof rawCardSchema>;

/** Asset id dictionary keyed by card asset index. 카드 에셋 인덱스별 에셋 id 사전. */
export type ImportAssetDict = { [key: string]: string };

/** Card data normalized from any import source. 모든 가져오기 출처에서 정규화된 카드 데이터. */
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
  extensions?: CardExtensions;
  assets?: V3Asset[];
  nickname?: string;
  source?: string[];
  group_only_greetings?: string[];
  creation_date?: number;
  modification_date?: number;
};

/** Card normalized to the shared import shape. 공유 가져오기 형태로 정규화된 카드. */
export type NormalizedCard = {
  spec: "chara_card_v2" | "chara_card_v3";
  data: NormalizedCardData;
};

/** File argument of the shared import process. 공유 가져오기 프로세스의 파일 인자. */
export type ImportProcessFile = {
  name: string;
  data: Uint8Array | File | ReadableStream<Uint8Array>;
  lightningRealmImport?: boolean;
  returnCharacter?: boolean;
};

/** Options of the normalized card import. 정규화된 카드 가져오기 옵션. */
export type CardImportOptions = {
  img?: Uint8Array;
  mode?: "hub" | "normal";
  assetDict?: ImportAssetDict;
  overrideLorebook?: loreBook[] | null;
  returnValue?: boolean;
};

/** Public extra options of `importCharacterCardSpec`. `importCharacterCardSpec`의 공개 추가 옵션. */
export type CardSpecPublicOptions = {
  assetDict?: ImportAssetDict;
  overrideLorebook?: loreBook[] | null;
  returnValue?: boolean;
};
