import { z } from "zod";
import {
  hypaV2DataSchema,
  hypaV3DataSchema,
  loreCacheSchema,
  openAIChatSchema,
} from "./domainSchemas.ts";

/**
 * Legacy-compatible numeric input accepted by relational splitters/rebuilders before coercion.
 * 관계형 분해기/재조립기가 강제 변환 전에 허용하는 레거시 호환 숫자 입력.
 */
export const coercibleNumberSchema = z
  .union([z.number(), z.nan(), z.string()])
  .nullish();

/**
 * Legacy-compatible boolean input accepted by relational splitters/rebuilders before coercion.
 * 관계형 분해기/재조립기가 강제 변환 전에 허용하는 레거시 호환 불리언 입력.
 */
export const coercibleBooleanSchema = z
  .union([z.boolean(), z.number(), z.string()])
  .nullish();

/**
 * Nullable/optional text input accepted by relational splitters/rebuilders.
 * 관계형 분해기/재조립기가 허용하는 널 가능/선택 문자열 입력.
 */
export const nullableTextSchema = z.string().nullish();

/**
 * Lorebook `extentions` object shape.
 * 로어북 `extentions` 객체 형태.
 */
export const loreExtentionsSchema = z.strictObject({
  risu_case_sensitive: coercibleBooleanSchema,
});

/**
 * Concrete schema for a lorebook entry passed into `splitLore`.
 * `splitLore`에 전달되는 로어북 항목의 구체 스키마.
 */
export const rawLoreEntrySchema = z.strictObject({
  id: nullableTextSchema,
  key: nullableTextSchema,
  secondkey: nullableTextSchema,
  insertorder: coercibleNumberSchema,
  comment: nullableTextSchema,
  content: nullableTextSchema,
  mode: nullableTextSchema,
  alwaysActive: coercibleBooleanSchema,
  selective: coercibleBooleanSchema,
  extentions: loreExtentionsSchema.nullish(),
  activationPercent: coercibleNumberSchema,
  useRegex: coercibleBooleanSchema,
  bookVersion: coercibleNumberSchema,
  folder: nullableTextSchema,
  loreCache: loreCacheSchema.nullish(),
});
export type RawLoreEntry = z.infer<typeof rawLoreEntrySchema>;

/**
 * Concrete schema for a persisted lorebook SQL row passed into `rebuildLore`.
 * `rebuildLore`에 전달되는 저장된 로어북 SQL 행의 구체 스키마.
 */
export const storedLoreRowSchema = z.strictObject({
  position: coercibleNumberSchema,
  character_id: nullableTextSchema,
  chat_id: nullableTextSchema,
  primary_key: nullableTextSchema,
  secondary_key: nullableTextSchema,
  insert_order: coercibleNumberSchema,
  comment: nullableTextSchema,
  content: nullableTextSchema,
  mode: nullableTextSchema,
  always_active: coercibleBooleanSchema,
  selective: coercibleBooleanSchema,
  case_sensitive: coercibleBooleanSchema,
  activation_percent: coercibleNumberSchema,
  use_regex: coercibleBooleanSchema,
  book_version: coercibleNumberSchema,
  lore_id: nullableTextSchema,
  folder: nullableTextSchema,
  cache_payload: loreCacheSchema.nullish(),
});
export type StoredLoreRow = z.infer<typeof storedLoreRowSchema>;

/**
 * Concrete schema for message generation stage timing.
 * 메시지 생성 단계별 소요 시간의 구체 스키마.
 */
export const rawStageTimingSchema = z.strictObject({
  stage1: coercibleNumberSchema,
  stage2: coercibleNumberSchema,
  stage3: coercibleNumberSchema,
  stage4: coercibleNumberSchema,
});

/**
 * Concrete schema for message `generationInfo` passed into `splitMessage`.
 * `splitMessage`에 전달되는 메시지 `generationInfo`의 구체 스키마.
 */
export const rawGenerationInfoSchema = z.strictObject({
  model: nullableTextSchema,
  generationId: nullableTextSchema,
  inputTokens: coercibleNumberSchema,
  outputTokens: coercibleNumberSchema,
  maxContext: coercibleNumberSchema,
  stageTiming: rawStageTimingSchema.nullish(),
});

/**
 * Concrete schema for message `promptInfo` passed into `splitMessage`.
 * `splitMessage`에 전달되는 메시지 `promptInfo`의 구체 스키마.
 */
export const rawPromptInfoSchema = z.strictObject({
  promptName: nullableTextSchema,
  promptToggles: z
    .array(z.strictObject({ key: z.string(), value: z.string() }))
    .nullish(),
  promptText: z.array(openAIChatSchema).nullish(),
});

/**
 * Concrete schema for a message object passed into `splitMessage`.
 * `splitMessage`에 전달되는 메시지 객체의 구체 스키마.
 */
export const rawMessageSourceSchema = z.strictObject({
  role: nullableTextSchema,
  data: nullableTextSchema,
  saying: nullableTextSchema,
  time: coercibleNumberSchema,
  name: nullableTextSchema,
  otherUser: coercibleBooleanSchema,
  disabled: z.union([z.boolean(), z.string()]).nullish(),
  isComment: coercibleBooleanSchema,
  generationInfo: rawGenerationInfoSchema.nullish(),
  promptInfo: rawPromptInfoSchema.nullish(),
});
export type RawMessageSource = z.infer<typeof rawMessageSourceSchema>;

/**
 * Concrete schema for a chat bookmark entry.
 * 채팅 북마크 항목의 구체 스키마.
 */
export const rawBookmarkSchema = z.strictObject({
  messageId: z.string(),
  name: nullableTextSchema,
});

/**
 * Concrete schema for a chat object passed into `splitChat`.
 * `splitChat`에 전달되는 채팅 객체의 구체 스키마.
 */
export const rawChatSourceSchema = z.strictObject({
  name: nullableTextSchema,
  note: nullableTextSchema,
  sdData: nullableTextSchema,
  supaMemoryData: nullableTextSchema,
  lastMemory: nullableTextSchema,
  isStreaming: coercibleBooleanSchema,
  activeStreamingDisplayOptimizationMode: nullableTextSchema,
  bindedPersona: nullableTextSchema,
  fmIndex: coercibleNumberSchema,
  folderId: nullableTextSchema,
  lastDate: coercibleNumberSchema,
  scriptstate: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .nullish(),
  bookmarks: z.array(z.union([z.string(), rawBookmarkSchema])).nullish(),
  bookmarkNames: z.record(z.string(), z.string()).nullish(),
  hypaV2Data: hypaV2DataSchema.nullish(),
  hypaV3Data: hypaV3DataSchema.nullish(),
  localLore: z.array(rawLoreEntrySchema).nullish(),
});
export type RawChatSource = z.infer<typeof rawChatSourceSchema>;

/**
 * Concrete schema for a character chat folder entry.
 * 캐릭터 채팅 폴더 항목의 구체 스키마.
 */
export const rawChatFolderSchema = z.strictObject({
  id: nullableTextSchema,
  name: nullableTextSchema,
  color: nullableTextSchema,
  folded: coercibleBooleanSchema,
});

/**
 * Concrete schema for a character custom script entry.
 * 캐릭터 커스텀 스크립트 항목의 구체 스키마.
 */
export const rawScriptSchema = z.strictObject({
  comment: nullableTextSchema,
  in: nullableTextSchema,
  out: nullableTextSchema,
  type: nullableTextSchema,
  flag: nullableTextSchema,
  ableFlag: coercibleBooleanSchema,
});

/**
 * Concrete schema for a character card asset entry.
 * 캐릭터 카드 에셋 항목의 구체 스키마.
 */
export const rawCardAssetSchema = z.strictObject({
  type: nullableTextSchema,
  uri: nullableTextSchema,
  name: nullableTextSchema,
  ext: nullableTextSchema,
});

/**
 * Concrete schema for a character/group object passed into `splitCharacter`.
 * `splitCharacter`에 전달되는 캐릭터/그룹 객체의 구체 스키마.
 */
export const rawCharacterSourceSchema = z.strictObject({
  type: nullableTextSchema,
  name: nullableTextSchema,
  firstMessage: nullableTextSchema,
  chatPage: coercibleNumberSchema,
  image: nullableTextSchema,
  desc: nullableTextSchema,
  notes: nullableTextSchema,
  creatorNotes: nullableTextSchema,
  systemPrompt: nullableTextSchema,
  postHistoryInstructions: nullableTextSchema,
  personality: nullableTextSchema,
  scenario: nullableTextSchema,
  exampleMessage: nullableTextSchema,
  creator: nullableTextSchema,
  characterVersion: nullableTextSchema,
  nickname: nullableTextSchema,
  viewScreen: nullableTextSchema,
  firstMsgIndex: coercibleNumberSchema,
  utilityBot: coercibleBooleanSchema,
  private: coercibleBooleanSchema,
  realmId: nullableTextSchema,
  license: nullableTextSchema,
  defaultVariables: nullableTextSchema,
  additionalText: nullableTextSchema,
  translatorNote: nullableTextSchema,
  backgroundHTML: nullableTextSchema,
  backgroundCSS: nullableTextSchema,
  creation_date: coercibleNumberSchema,
  modification_date: coercibleNumberSchema,
  lastInteraction: coercibleNumberSchema,
  trashTime: coercibleNumberSchema,
  globalLore: z.array(rawLoreEntrySchema).nullish(),
});
export type RawCharacterSource = z.infer<typeof rawCharacterSourceSchema>;
