import { z } from "zod";
import {
  customScriptSchema as sharedCustomScriptSchema,
  loreCacheSchema,
  moduleRequestRuleSchema as sharedModuleRequestRuleSchema,
} from "@risuai/protocol/domain/moduleSchema.ts";
import {
  charBookExtensionsSchema as sharedCharBookExtensionsSchema,
  onboardingOptionSchema as sharedOnboardingOptionSchema,
  onboardingQuestionSchema as sharedOnboardingQuestionSchema,
  onboardingSchema as sharedOnboardingSchema,
} from "@risuai/protocol/domain/restoreRecord.ts";
import { triggerscriptSchema } from "./importTriggerSchema";
import type { loreBook } from "@risuai/protocol/domain/database.ts";

/** Zod schema for one module request rule. 모듈 요청 규칙 하나의 Zod 스키마. */
const moduleRequestRuleSchema = z.object(sharedModuleRequestRuleSchema.shape);

/** Zod schema for character book extension fields. 캐릭터북 확장 필드의 Zod 스키마. */
export const charBookExtensionsSchema = z.object({
  ...sharedCharBookExtensionsSchema.shape,
  risu_loreCache: z.object(loreCacheSchema.shape).optional(),
});

/** Zod schema for one custom script. 커스텀 스크립트 하나의 Zod 스키마. */
const customScriptSchema = z.object(sharedCustomScriptSchema.shape);

/** Zod schema for the new generation settings. 새로운 생성 설정의 Zod 스키마. */
const newGenDataSchema = z.object({
  prompt: z.string(),
  negative: z.string(),
  instructions: z.string(),
  emotionInstructions: z.string(),
});

/** Zod schema for one onboarding option payload. 온보딩 선택지 페이로드 하나의 Zod 스키마. */
const onboardingOptionSchema = z.object({
  label: sharedOnboardingOptionSchema.shape.label.nullish(),
  value: sharedOnboardingOptionSchema.shape.value.nullish(),
});

/** Zod schema for one onboarding question payload. 온보딩 질문 페이로드 하나의 Zod 스키마. */
const onboardingQuestionSchema = z.object({
  id: sharedOnboardingQuestionSchema.shape.id.nullish(),
  title: sharedOnboardingQuestionSchema.shape.title.nullish(),
  description: sharedOnboardingQuestionSchema.shape.description
    .unwrap()
    .nullish(),
  type: sharedOnboardingQuestionSchema.shape.type.nullish(),
  varName: sharedOnboardingQuestionSchema.shape.varName.nullish(),
  required: sharedOnboardingQuestionSchema.shape.required.unwrap().nullish(),
  options: z.array(onboardingOptionSchema).nullish(),
  placeholder: sharedOnboardingQuestionSchema.shape.placeholder
    .unwrap()
    .nullish(),
});

/** Typed onboarding question payload parsed at the card import boundary. 카드 가져오기 경계에서 파싱된 온보딩 질문 페이로드 타입. */
export type OnboardingQuestionPayload = z.infer<typeof onboardingQuestionSchema>;

/** Zod schema for an onboarding payload. 온보딩 페이로드의 Zod 스키마. */
const onboardingPayloadSchema = z.object({
  enabled: sharedOnboardingSchema.shape.enabled.nullish(),
  mode: sharedOnboardingSchema.shape.mode.nullish(),
  title: sharedOnboardingSchema.shape.title.unwrap().nullish(),
  description: sharedOnboardingSchema.shape.description.unwrap().nullish(),
  questions: z.array(onboardingQuestionSchema).nullish(),
  html: sharedOnboardingSchema.shape.html.unwrap().nullish(),
  floatingButton: sharedOnboardingSchema.shape.floatingButton
    .unwrap()
    .nullish(),
});

/** Typed onboarding payload parsed at the card import boundary. 카드 가져오기 경계에서 파싱된 온보딩 페이로드 타입. */
export type OnboardingPayload = z.infer<typeof onboardingPayloadSchema>;

/** Zod schema for the `risuai` card extension object. `risuai` 카드 확장 객체의 Zod 스키마. */
export const risuaiExtensionsSchema = z.object({
  emotions: z.array(z.tuple([z.string(), z.string()])).nullish(),
  bias: z.array(z.tuple([z.string(), z.number()])).nullish(),
  viewScreen: z.enum(["emotion", "none", "imggen"]).nullish(),
  customScripts: z.array(customScriptSchema).nullish(),
  utilityBot: z.boolean().nullish(),
  sdData: z.array(z.tuple([z.string(), z.string()])).nullish(),
  additionalAssets: z.array(z.array(z.string()).min(2)).nullish(),
  backgroundHTML: z.string().nullish(),
  license: z.string().nullish(),
  triggerscript: z.array(triggerscriptSchema).nullish(),
  private: z.boolean().nullish(),
  additionalText: z.string().nullish(),
  virtualscript: z.string().nullish(),
  largePortrait: z.boolean().nullish(),
  lorePlus: z.boolean().nullish(),
  inlayViewScreen: z.boolean().nullish(),
  newGenData: newGenDataSchema.nullish(),
  vits: z.record(z.string(), z.string()).nullish(),
  lowLevelAccess: z.boolean().nullish(),
  source: z.array(z.string()).nullish(),
  defaultVariables: z.string().nullish(),
  prebuiltAssetCommand: z.union([z.boolean(), z.string()]).nullish(),
  prebuiltAssetExclude: z.array(z.string()).nullish(),
  prebuiltAssetStyle: z.string().nullish(),
  toggles: z.string().nullish(),
  moduleNamespace: z.string().nullish(),
  hideChatIcon: z.boolean().nullish(),
  onboarding: onboardingPayloadSchema.nullish(),
});

/** Typed `risuai` card extension object. 타입화된 `risuai` 카드 확장 객체. */
export type RisuaiExtensions = z.infer<typeof risuaiExtensionsSchema>;

/** Zod schema for card extensions including `risuai`. `risuai`를 포함한 카드 확장의 Zod 스키마. */
export const cardExtensionsSchema = z.object({
  moduleSubModel: z.string().optional(),
  moduleSubModelRequestRules: z.array(moduleRequestRuleSchema).optional(),
  moduleNoneImage: z.boolean().optional(),
  pngExif: z.record(z.string(), z.string()).optional(),
  risuRealmImportId: z.string().optional(),
  risuai: risuaiExtensionsSchema.nullish(),
});

/** Zod schema for one character book entry. 캐릭터북 엔트리 하나의 Zod 스키마. */
export const charBookEntrySchema = z.object({
  keys: z.array(z.string()),
  content: z.string(),
  extensions: charBookExtensionsSchema,
  enabled: z.boolean(),
  insertion_order: z.number(),
  name: z.string().nullish(),
  priority: z.number().nullish(),
  id: z.number().nullish(),
  comment: z.string().nullish(),
  selective: z.boolean().nullish(),
  secondary_keys: z.array(z.string()).nullish(),
  constant: z.boolean().nullish(),
  position: z.enum(["before_char", "after_char"]).nullish(),
  case_sensitive: z.boolean().nullish(),
  use_regex: z.boolean().nullish(),
  mode: z.string().nullish(),
  folder: z.string().nullish(),
});

/** Character book entry inferred from schema. 스키마에서 추론된 캐릭터북 엔트리. */
export type charBookEntry = z.infer<typeof charBookEntrySchema>;

/** Zod schema for a character book. 캐릭터북의 Zod 스키마. */
export const characterBookSchema = z.object({
  name: z.string().nullish(),
  description: z.string().nullish(),
  scan_depth: z.number().nullish(),
  token_budget: z.number().nullish(),
  recursive_scanning: z.boolean().nullish(),
  extensions: charBookExtensionsSchema,
  entries: z.array(charBookEntrySchema),
});

/** Character book inferred from schema. 스키마에서 추론된 캐릭터북. */
export type CharacterBook = z.infer<typeof characterBookSchema>;

/** Zod schema for a v3 asset entry. v3 에셋 엔트리의 Zod 스키마. */
export const v3AssetSchema = z.object({
  type: z.string().nullish(),
  uri: z.string(),
  name: z.string().nullish(),
  ext: z.string().nullish(),
});

/** Parsed v3 asset entry. 파싱된 v3 에셋 엔트리. */
export type V3Asset = z.infer<typeof v3AssetSchema>;

/** Zod schema for shared v2/v3 card data fields. v2/v3 공통 카드 데이터 필드의 Zod 스키마. */
const cardDataV2Schema = z.object({
  name: z.string(),
  description: z.string(),
  personality: z.string(),
  scenario: z.string(),
  first_mes: z.string(),
  mes_example: z.string(),
  creator_notes: z.string(),
  system_prompt: z.string(),
  post_history_instructions: z.string(),
  alternate_greetings: z.array(z.string()),
  tags: z.array(z.string()),
  creator: z.string(),
  character_version: z.string(),
  character_book: characterBookSchema.nullish(),
  extensions: cardExtensionsSchema,
});

/** Zod schema for v3 card data fields. v3 카드 데이터 필드의 Zod 스키마. */
const cardDataV3Schema = cardDataV2Schema.extend({
  assets: z.array(v3AssetSchema).nullish(),
  nickname: z.string().nullish(),
  creator_notes_multilingual: z.record(z.string(), z.string()).nullish(),
  source: z.array(z.string()).nullish(),
  group_only_greetings: z.array(z.string()).nullish(),
  creation_date: z.number().nullish(),
  modification_date: z.number().nullish(),
});

/** Zod schema for a v2 character card object. v2 캐릭터 카드 객체의 Zod 스키마. */
export const charaCardV2Schema = z.object({
  spec: z.literal("chara_card_v2"),
  spec_version: z.string().nullish(),
  data: cardDataV2Schema,
});

/** Parsed v2 character card. 파싱된 v2 캐릭터 카드. */
export type CharaCardV2 = z.infer<typeof charaCardV2Schema>;

/** Zod schema for a v3 character card object. v3 캐릭터 카드 객체의 Zod 스키마. */
export const charaCardV3Schema = z.object({
  spec: z.literal("chara_card_v3"),
  spec_version: z.string().nullish(),
  data: cardDataV3Schema,
});

/** Parsed v3 character card. 파싱된 v3 캐릭터 카드. */
export type CharaCardV3 = z.infer<typeof charaCardV3Schema>;

/** Zod schema for a v2 or v3 spec character card object. v2 또는 v3 스펙 캐릭터 카드 객체의 Zod 스키마. */
export const specCardSchema = z.union([charaCardV3Schema, charaCardV2Schema]);

/** Parsed v2 or v3 spec character card. 파싱된 v2 또는 v3 스펙 캐릭터 카드. */
export type SpecCard = z.infer<typeof specCardSchema>;

/** Zod schema for an off-spec legacy character card object. 오프 스펙 레거시 캐릭터 카드 객체의 Zod 스키마. */
export const legacyCardSchema = z.object({
  spec: z
    .string()
    .refine(
      (value) => value !== "chara_card_v2" && value !== "chara_card_v3",
      "Spec cards must match v2 or v3 schema",
    )
    .nullish(),
  name: z.string().nullish(),
  description: z.string().nullish(),
  personality: z.string().nullish(),
  scenario: z.string().nullish(),
  first_mes: z.string().nullish(),
  mes_example: z.string().nullish(),
  char_name: z.string().nullish(),
  char_persona: z.string().nullish(),
  char_greeting: z.string().nullish(),
});

/** Parsed off-spec legacy character card. 파싱된 오프 스펙 레거시 캐릭터 카드. */
export type LegacyCard = z.infer<typeof legacyCardSchema>;

/** Zod schema for any supported character card object (v3, v2, or legacy). 지원하는 모든 캐릭터 카드 객체(v3, v2, 레거시)의 Zod 스키마. */
export const importedCardSchema = z.union([
  charaCardV3Schema,
  charaCardV2Schema,
  legacyCardSchema,
]);

/** Parsed character card union (v3, v2, or legacy). 파싱된 캐릭터 카드 유니온(v3, v2 또는 레거시). */
export type ImportedCard = z.infer<typeof importedCardSchema>;

/** Zod schema for the RCC card metadata chunk. RCC 카드 메타데이터 청크의 Zod 스키마. */
export const rccCardMetaDataSchema = z.object({
  usePassword: z.boolean().nullish(),
});

/** Parsed RCC card metadata. 파싱된 RCC 카드 메타데이터. */
export type RccCardMetaData = z.infer<typeof rccCardMetaDataSchema>;

/** Asset id dictionary keyed by card asset index. 카드 에셋 인덱스별 에셋 id 사전. */
export type ImportAssetDict = { [key: string]: string };

/** File argument of the shared import process. 공유 가져오기 프로세스의 파일 인자. */
export type ImportProcessFile = {
  name: string;
  data: Uint8Array | File | ReadableStream<Uint8Array>;
  lightningRealmImport?: boolean;
  returnCharacter?: boolean;
};

/** Options of the spec card import. 스펙 카드 가져오기 옵션. */
export type CardImportOptions = {
  img?: Uint8Array;
  mode?: "hub" | "normal";
  assetDict?: ImportAssetDict;
  overrideLorebook?: loreBook[] | null;
  returnValue?: boolean;
};
