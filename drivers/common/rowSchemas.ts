import { z } from "zod";
import {
  characterUpdateObjectSchema,
  chatUpdateObjectSchema,
  contextTokenBreakdownSchema,
  groupChatUpdateObjectSchema,
  messageSchema,
} from "../../shared/protocol/domain/restoreRecord.ts";
import { decodeJsonValue } from "../postgres/jsonCodec.ts";
import {
  chatMemoryPayloadSchema,
  loreCacheSchema,
  openAIChatSchema,
  storedBotPresetDataSchema,
  triggerScriptPayloadSchema,
} from "./domainSchemas.ts";

const numberOrText = z.union([z.number(), z.string()]);
const nullableText = z.string().nullable();
const nullableNumber = z.number().nullable();
const nullableNumeric = z
  .union([
    z.number(),
    z
      .string()
      .regex(/^-?\d+(?:\.\d+)?$/)
      .transform(Number),
  ])
  .nullable();
const nullableBoolean = z.boolean().nullable();
/** Schema of a `system.settings` scalar row. */
export const settingScalarRowSchema = z.strictObject({
  key: z.string(),
  text_val: nullableText,
  num_val: nullableNumber,
  bool_val: nullableBoolean,
});

const settingValueBaseShape = {
  setting_key: z.string(),
  node_id: z.number(),
  parent_node_id: nullableNumber,
  member_key: nullableText,
  encoded_member_key: nullableText,
  position: nullableNumber,
};
const settingValueEmptyColumns = {
  text_value: z.null(),
  encoded_text_value: z.null(),
  number_value: z.null(),
  boolean_value: z.null(),
};

/** Schema of a `system.setting_values` flattened setting row. */
export const settingValueRowSchema = z.discriminatedUnion("value_type", [
  z.strictObject({
    ...settingValueBaseShape,
    value_type: z.literal("null"),
    ...settingValueEmptyColumns,
  }),
  z.strictObject({
    ...settingValueBaseShape,
    value_type: z.literal("text"),
    ...settingValueEmptyColumns,
    text_value: z.string(),
  }),
  z.strictObject({
    ...settingValueBaseShape,
    value_type: z.literal("encoded-text"),
    ...settingValueEmptyColumns,
    encoded_text_value: z.string(),
  }),
  z.strictObject({
    ...settingValueBaseShape,
    value_type: z.literal("number"),
    ...settingValueEmptyColumns,
    number_value: z.number(),
  }),
  z.strictObject({
    ...settingValueBaseShape,
    value_type: z.literal("boolean"),
    ...settingValueEmptyColumns,
    boolean_value: z.boolean(),
  }),
  z.strictObject({
    ...settingValueBaseShape,
    value_type: z.literal("array"),
    ...settingValueEmptyColumns,
  }),
  z.strictObject({
    ...settingValueBaseShape,
    value_type: z.literal("object"),
    ...settingValueEmptyColumns,
  }),
]);

/** Schema of a `system.module_records` listing row. */
export const moduleRecordRowSchema = z.strictObject({
  module_id: z.string(),
  position: numberOrText,
});

/** Schema of a `system.plugin_records` row. */
export const pluginRecordRowSchema = z.strictObject({
  plugin_id: z.string(),
  position: numberOrText,
  name: z.string(),
  display_name: nullableText,
  api_version: nullableText,
  plugin_version: nullableText,
  update_url: nullableText,
  enabled: nullableBoolean,
});

/** Schema of a `system.plugin_scripts` row. */
export const pluginScriptRowSchema = z.strictObject({
  plugin_id: z.string(),
  script: z.string(),
});

/** Schema of a `system.bot_presets` row carrying its payload. */
export const botPresetDataRowSchema = z.strictObject({
  preset_id: z.string(),
  position: numberOrText,
  name: nullableText,
  image: nullableText,
  api_type: nullableText,
  ai_model: nullableText,
  data: storedBotPresetDataSchema,
  content_hash: nullableText,
});

/** Schema of a `character.characters` core row. */
export const characterCoreRowSchema = z.strictObject({
  id: z.string(),
  position: z.number(),
  kind: z.enum(["character", "group"]),
  name: z.string(),
  first_message: z.string(),
  chat_page: z.number(),
  image: nullableText.optional(),
  description: nullableText.optional(),
  notes: nullableText.optional(),
  creator_notes: nullableText.optional(),
  system_prompt: nullableText.optional(),
  post_history_instructions: nullableText.optional(),
  personality: nullableText.optional(),
  scenario: nullableText.optional(),
  example_message: nullableText.optional(),
  creator: nullableText.optional(),
  character_version: nullableText.optional(),
  nickname: nullableText.optional(),
  view_screen: nullableText.optional(),
  first_message_index: nullableNumeric.optional(),
  utility_bot: nullableBoolean.optional(),
  is_private: nullableBoolean.optional(),
  realm_id: nullableText.optional(),
  license: nullableText.optional(),
  default_variables: nullableText.optional(),
  additional_text: nullableText.optional(),
  translator_note: nullableText.optional(),
  background_html: nullableText.optional(),
  background_css: nullableText.optional(),
  creation_time: nullableNumeric.optional(),
  modification_time: nullableNumeric.optional(),
  last_interaction_time: nullableNumeric.optional(),
  trash_time: nullableNumeric.optional(),
});

/**
 * Wraps a domain schema so legacy NUL-escaped JSON wrapper values are decoded before validation.
 * 레거시 NUL 이스케이프 JSON 래퍼 값을 검증 전에 디코딩하도록 도메인 스키마를 감싼다.
 */
function decodedValue<T extends z.ZodType>(schema: T) {
  return z.preprocess((value) => decodeJsonValue(value), schema);
}

/**
 * Builds one key-discriminated attribute value row schema.
 * 키로 판별되는 속성 값 행 스키마 하나를 생성한다.
 */
function attributeValueRow<const TKey extends string, TValue extends z.ZodType>(
  key: TKey,
  valueSchema: TValue,
) {
  return z.strictObject({
    key: z.literal(key),
    value: decodedValue(valueSchema),
  });
}

const characterOwnerShape = { character_id: z.string() };
const chatOwnerShape = { chat_id: z.string() };
const messageOwnerShape = { chat_id: z.string(), message_id: z.string() };

/**
 * Builds one owner-prefixed key-discriminated attribute row schema.
 * 소유자 컬럼이 앞에 붙은 키 판별 속성 행 스키마 하나를 생성한다.
 */
function ownedAttributeRow<
  TOwner extends z.ZodRawShape,
  const TKey extends string,
  TValue extends z.ZodType,
>(owner: TOwner, key: TKey, valueSchema: TValue) {
  return z.strictObject({
    ...owner,
    key: z.literal(key),
    value: decodedValue(valueSchema),
  });
}

/** Schema of a character/group attribute value row (no owner column). 소유자 컬럼이 없는 캐릭터·그룹 속성 값 행 스키마. */
export const characterAttributeValueRowSchema = z.discriminatedUnion("key", [
attributeValueRow("illustration", characterUpdateObjectSchema.shape.illustration.unwrap()), attributeValueRow("newGenData", characterUpdateObjectSchema.shape.newGenData.unwrap()), attributeValueRow("removedQuotes", characterUpdateObjectSchema.shape.removedQuotes.unwrap()), attributeValueRow("loreSettings", characterUpdateObjectSchema.shape.loreSettings.unwrap()), attributeValueRow("loreExt", characterUpdateObjectSchema.shape.loreExt.unwrap()), attributeValueRow("additionalData", characterUpdateObjectSchema.shape.additionalData.unwrap()), attributeValueRow("ttsMode", characterUpdateObjectSchema.shape.ttsMode.unwrap()), attributeValueRow("ttsSpeech", characterUpdateObjectSchema.shape.ttsSpeech.unwrap()), attributeValueRow("voicevoxConfig", characterUpdateObjectSchema.shape.voicevoxConfig.unwrap()), attributeValueRow("naittsConfig", characterUpdateObjectSchema.shape.naittsConfig.unwrap()), attributeValueRow("gptSoVitsConfig", characterUpdateObjectSchema.shape.gptSoVitsConfig.unwrap()), attributeValueRow("fishSpeechConfig", characterUpdateObjectSchema.shape.fishSpeechConfig.unwrap()), attributeValueRow("supaMemory", characterUpdateObjectSchema.shape.supaMemory.unwrap()), attributeValueRow("additionalAssetFolders", characterUpdateObjectSchema.shape.additionalAssetFolders.unwrap()), attributeValueRow("additionalAssetFolderAssignments", characterUpdateObjectSchema.shape.additionalAssetFolderAssignments.unwrap()), attributeValueRow("ttsReadOnlyQuoted", characterUpdateObjectSchema.shape.ttsReadOnlyQuoted.unwrap()), attributeValueRow("replaceGlobalNote", characterUpdateObjectSchema.shape.replaceGlobalNote.unwrap()), attributeValueRow("reloadKeys", characterUpdateObjectSchema.shape.reloadKeys.unwrap()), attributeValueRow("oaiVoice", characterUpdateObjectSchema.shape.oaiVoice.unwrap()), attributeValueRow("oaiTTSConfig", characterUpdateObjectSchema.shape.oaiTTSConfig.unwrap()), attributeValueRow("virtualscript", characterUpdateObjectSchema.shape.virtualscript.unwrap()), attributeValueRow("scriptstate", characterUpdateObjectSchema.shape.scriptstate.unwrap()), attributeValueRow("depth_prompt", characterUpdateObjectSchema.shape.depth_prompt.unwrap()), attributeValueRow("extentions", characterUpdateObjectSchema.shape.extentions.unwrap()), attributeValueRow("largePortrait", characterUpdateObjectSchema.shape.largePortrait.unwrap()), attributeValueRow("lorePlus", characterUpdateObjectSchema.shape.lorePlus.unwrap()), attributeValueRow("inlayViewScreen", characterUpdateObjectSchema.shape.inlayViewScreen.unwrap()), attributeValueRow("hfTTS", characterUpdateObjectSchema.shape.hfTTS.unwrap()), attributeValueRow("vits", characterUpdateObjectSchema.shape.vits.unwrap()), attributeValueRow("imported", characterUpdateObjectSchema.shape.imported.unwrap()), attributeValueRow("source", characterUpdateObjectSchema.shape.source.unwrap()), attributeValueRow("onboarding", characterUpdateObjectSchema.shape.onboarding.unwrap()), attributeValueRow("lowLevelAccess", characterUpdateObjectSchema.shape.lowLevelAccess.unwrap()), attributeValueRow("hideChatIcon", characterUpdateObjectSchema.shape.hideChatIcon.unwrap()), attributeValueRow("doNotChangeSeperateModels", characterUpdateObjectSchema.shape.doNotChangeSeperateModels.unwrap()), attributeValueRow("escapeOutput", characterUpdateObjectSchema.shape.escapeOutput.unwrap()), attributeValueRow("prebuiltAssetCommand", characterUpdateObjectSchema.shape.prebuiltAssetCommand.unwrap()), attributeValueRow("prebuiltAssetStyle", characterUpdateObjectSchema.shape.prebuiltAssetStyle.unwrap()), attributeValueRow("prebuiltAssetExclude", characterUpdateObjectSchema.shape.prebuiltAssetExclude.unwrap()), attributeValueRow("moduleNamespace", characterUpdateObjectSchema.shape.moduleNamespace.unwrap()), attributeValueRow("coldstorage", characterUpdateObjectSchema.shape.coldstorage.unwrap()), attributeValueRow("coldStoragedChats", characterUpdateObjectSchema.shape.coldStoragedChats.unwrap()), attributeValueRow("customModuleToggle", characterUpdateObjectSchema.shape.customModuleToggle.unwrap()), attributeValueRow("autoMode", groupChatUpdateObjectSchema.shape.autoMode.unwrap()), attributeValueRow("useCharacterLore", groupChatUpdateObjectSchema.shape.useCharacterLore.unwrap()), attributeValueRow("suggestMessages", groupChatUpdateObjectSchema.shape.suggestMessages.unwrap()), attributeValueRow("orderByOrder", groupChatUpdateObjectSchema.shape.orderByOrder.unwrap()), attributeValueRow("oneAtTime", groupChatUpdateObjectSchema.shape.oneAtTime.unwrap())
]);

/** Schema of a `character.attributes` row. */
export const characterAttributeRowSchema = z.discriminatedUnion("key", [
ownedAttributeRow(characterOwnerShape, "illustration", characterUpdateObjectSchema.shape.illustration.unwrap()), ownedAttributeRow(characterOwnerShape, "newGenData", characterUpdateObjectSchema.shape.newGenData.unwrap()), ownedAttributeRow(characterOwnerShape, "removedQuotes", characterUpdateObjectSchema.shape.removedQuotes.unwrap()), ownedAttributeRow(characterOwnerShape, "loreSettings", characterUpdateObjectSchema.shape.loreSettings.unwrap()), ownedAttributeRow(characterOwnerShape, "loreExt", characterUpdateObjectSchema.shape.loreExt.unwrap()), ownedAttributeRow(characterOwnerShape, "additionalData", characterUpdateObjectSchema.shape.additionalData.unwrap()), ownedAttributeRow(characterOwnerShape, "ttsMode", characterUpdateObjectSchema.shape.ttsMode.unwrap()), ownedAttributeRow(characterOwnerShape, "ttsSpeech", characterUpdateObjectSchema.shape.ttsSpeech.unwrap()), ownedAttributeRow(characterOwnerShape, "voicevoxConfig", characterUpdateObjectSchema.shape.voicevoxConfig.unwrap()), ownedAttributeRow(characterOwnerShape, "naittsConfig", characterUpdateObjectSchema.shape.naittsConfig.unwrap()), ownedAttributeRow(characterOwnerShape, "gptSoVitsConfig", characterUpdateObjectSchema.shape.gptSoVitsConfig.unwrap()), ownedAttributeRow(characterOwnerShape, "fishSpeechConfig", characterUpdateObjectSchema.shape.fishSpeechConfig.unwrap()), ownedAttributeRow(characterOwnerShape, "supaMemory", characterUpdateObjectSchema.shape.supaMemory.unwrap()), ownedAttributeRow(characterOwnerShape, "additionalAssetFolders", characterUpdateObjectSchema.shape.additionalAssetFolders.unwrap()), ownedAttributeRow(characterOwnerShape, "additionalAssetFolderAssignments", characterUpdateObjectSchema.shape.additionalAssetFolderAssignments.unwrap()), ownedAttributeRow(characterOwnerShape, "ttsReadOnlyQuoted", characterUpdateObjectSchema.shape.ttsReadOnlyQuoted.unwrap()), ownedAttributeRow(characterOwnerShape, "replaceGlobalNote", characterUpdateObjectSchema.shape.replaceGlobalNote.unwrap()), ownedAttributeRow(characterOwnerShape, "reloadKeys", characterUpdateObjectSchema.shape.reloadKeys.unwrap()), ownedAttributeRow(characterOwnerShape, "oaiVoice", characterUpdateObjectSchema.shape.oaiVoice.unwrap()), ownedAttributeRow(characterOwnerShape, "oaiTTSConfig", characterUpdateObjectSchema.shape.oaiTTSConfig.unwrap()), ownedAttributeRow(characterOwnerShape, "virtualscript", characterUpdateObjectSchema.shape.virtualscript.unwrap()), ownedAttributeRow(characterOwnerShape, "scriptstate", characterUpdateObjectSchema.shape.scriptstate.unwrap()), ownedAttributeRow(characterOwnerShape, "depth_prompt", characterUpdateObjectSchema.shape.depth_prompt.unwrap()), ownedAttributeRow(characterOwnerShape, "extentions", characterUpdateObjectSchema.shape.extentions.unwrap()), ownedAttributeRow(characterOwnerShape, "largePortrait", characterUpdateObjectSchema.shape.largePortrait.unwrap()), ownedAttributeRow(characterOwnerShape, "lorePlus", characterUpdateObjectSchema.shape.lorePlus.unwrap()), ownedAttributeRow(characterOwnerShape, "inlayViewScreen", characterUpdateObjectSchema.shape.inlayViewScreen.unwrap()), ownedAttributeRow(characterOwnerShape, "hfTTS", characterUpdateObjectSchema.shape.hfTTS.unwrap()), ownedAttributeRow(characterOwnerShape, "vits", characterUpdateObjectSchema.shape.vits.unwrap()), ownedAttributeRow(characterOwnerShape, "imported", characterUpdateObjectSchema.shape.imported.unwrap()), ownedAttributeRow(characterOwnerShape, "source", characterUpdateObjectSchema.shape.source.unwrap()), ownedAttributeRow(characterOwnerShape, "onboarding", characterUpdateObjectSchema.shape.onboarding.unwrap()), ownedAttributeRow(characterOwnerShape, "lowLevelAccess", characterUpdateObjectSchema.shape.lowLevelAccess.unwrap()), ownedAttributeRow(characterOwnerShape, "hideChatIcon", characterUpdateObjectSchema.shape.hideChatIcon.unwrap()), ownedAttributeRow(characterOwnerShape, "doNotChangeSeperateModels", characterUpdateObjectSchema.shape.doNotChangeSeperateModels.unwrap()), ownedAttributeRow(characterOwnerShape, "escapeOutput", characterUpdateObjectSchema.shape.escapeOutput.unwrap()), ownedAttributeRow(characterOwnerShape, "prebuiltAssetCommand", characterUpdateObjectSchema.shape.prebuiltAssetCommand.unwrap()), ownedAttributeRow(characterOwnerShape, "prebuiltAssetStyle", characterUpdateObjectSchema.shape.prebuiltAssetStyle.unwrap()), ownedAttributeRow(characterOwnerShape, "prebuiltAssetExclude", characterUpdateObjectSchema.shape.prebuiltAssetExclude.unwrap()), ownedAttributeRow(characterOwnerShape, "moduleNamespace", characterUpdateObjectSchema.shape.moduleNamespace.unwrap()), ownedAttributeRow(characterOwnerShape, "coldstorage", characterUpdateObjectSchema.shape.coldstorage.unwrap()), ownedAttributeRow(characterOwnerShape, "coldStoragedChats", characterUpdateObjectSchema.shape.coldStoragedChats.unwrap()), ownedAttributeRow(characterOwnerShape, "customModuleToggle", characterUpdateObjectSchema.shape.customModuleToggle.unwrap()), ownedAttributeRow(characterOwnerShape, "autoMode", groupChatUpdateObjectSchema.shape.autoMode.unwrap()), ownedAttributeRow(characterOwnerShape, "useCharacterLore", groupChatUpdateObjectSchema.shape.useCharacterLore.unwrap()), ownedAttributeRow(characterOwnerShape, "suggestMessages", groupChatUpdateObjectSchema.shape.suggestMessages.unwrap()), ownedAttributeRow(characterOwnerShape, "orderByOrder", groupChatUpdateObjectSchema.shape.orderByOrder.unwrap()), ownedAttributeRow(characterOwnerShape, "oneAtTime", groupChatUpdateObjectSchema.shape.oneAtTime.unwrap())
]);

/** Schema of a chat attribute value row (no owner column). 소유자 컬럼이 없는 채팅 속성 값 행 스키마. */
export const chatAttributeValueRowSchema = z.discriminatedUnion("key", [
attributeValueRow("globalAuthorNoteId", chatUpdateObjectSchema.shape.globalAuthorNoteId.unwrap()), attributeValueRow("useLocallySetGlobalVariables", chatUpdateObjectSchema.shape.useLocallySetGlobalVariables.unwrap()), attributeValueRow("GLGlobalVariables", chatUpdateObjectSchema.shape.GLGlobalVariables.unwrap()), attributeValueRow("onboardingDone", chatUpdateObjectSchema.shape.onboardingDone.unwrap()), attributeValueRow("btwSessions", chatUpdateObjectSchema.shape.btwSessions.unwrap()), attributeValueRow("activeBtwSessionId", chatUpdateObjectSchema.shape.activeBtwSessionId.unwrap())
]);

/** Schema of a `chat.attributes` row. */
export const chatAttributeRowSchema = z.discriminatedUnion("key", [
ownedAttributeRow(chatOwnerShape, "globalAuthorNoteId", chatUpdateObjectSchema.shape.globalAuthorNoteId.unwrap()), ownedAttributeRow(chatOwnerShape, "useLocallySetGlobalVariables", chatUpdateObjectSchema.shape.useLocallySetGlobalVariables.unwrap()), ownedAttributeRow(chatOwnerShape, "GLGlobalVariables", chatUpdateObjectSchema.shape.GLGlobalVariables.unwrap()), ownedAttributeRow(chatOwnerShape, "onboardingDone", chatUpdateObjectSchema.shape.onboardingDone.unwrap()), ownedAttributeRow(chatOwnerShape, "btwSessions", chatUpdateObjectSchema.shape.btwSessions.unwrap()), ownedAttributeRow(chatOwnerShape, "activeBtwSessionId", chatUpdateObjectSchema.shape.activeBtwSessionId.unwrap())
]);

/** Schema of a `chat.message_attributes` value row. `chat.message_attributes` 값 행 스키마. */
export const messageAttributeValueRowSchema = z.discriminatedUnion("key", [
  z.strictObject({
    key: z.literal("illustrations"),
    value: decodedValue(messageSchema.shape.illustrations),
  }),
  z.strictObject({
    key: z.literal("generationInfo.contextBreakdown"),
    value: decodedValue(contextTokenBreakdownSchema),
  }),
]);

/** Schema of a `chat.message_attributes` row. */
export const messageAttributeRowSchema = z.discriminatedUnion("key", [
  z.strictObject({
    ...messageOwnerShape,
    key: z.literal("illustrations"),
    value: decodedValue(messageSchema.shape.illustrations),
  }),
  z.strictObject({
    ...messageOwnerShape,
    key: z.literal("generationInfo.contextBreakdown"),
    value: decodedValue(contextTokenBreakdownSchema),
  }),
]);

/** Schema of a `character.tags` row. */
export const characterTagRowSchema = z.strictObject({
  character_id: z.string(),
  position: z.number(),
  tag: z.string(),
});

/** Schema of a `character.greetings` row. */
export const characterGreetingRowSchema = z.strictObject({
  character_id: z.string(),
  greeting_type: z.enum(["alternate", "group-only"]),
  position: z.number(),
  content: z.string(),
});

/** Schema of a `character.biases` row. */
export const characterBiasRowSchema = z.strictObject({
  character_id: z.string(),
  position: z.number(),
  phrase: z.string(),
  bias: z.number(),
});

/** Schema of a `character.emotions` row. */
export const characterEmotionRowSchema = z.strictObject({
  character_id: z.string(),
  position: z.number(),
  emotion: z.string(),
  asset: z.string(),
});

/** Schema of a `character.modules` row. */
export const characterModuleRowSchema = z.strictObject({
  character_id: z.string(),
  position: z.number(),
  module_id: z.string(),
});

/** Schema of a `character.group_members` row. */
export const characterGroupMemberRowSchema = z.strictObject({
  group_id: z.string(),
  position: z.number(),
  character_id: z.string(),
  talk_weight: nullableNumber,
  active: nullableBoolean,
});

/** Schema of a `character.chat_folders` row. */
export const characterChatFolderRowSchema = z.strictObject({
  character_id: z.string(),
  position: z.number(),
  folder_id: z.string(),
  name: nullableText,
  color: nullableText,
  folded: z.boolean(),
});

/** Schema of a `character.scripts` row. */
export const characterScriptRowSchema = z.strictObject({
  character_id: z.string(),
  script_kind: z.enum(["custom", "trigger"]),
  position: z.number(),
  comment: nullableText,
  input_text: nullableText,
  output_text: nullableText,
  script_type: nullableText,
  flag: nullableText,
  able_flag: nullableBoolean,
  trigger_payload: triggerScriptPayloadSchema.nullable(),
});

/** Schema of a `character.sd_data` row. */
export const characterSdRowSchema = z.strictObject({
  character_id: z.string(),
  position: z.number(),
  key: z.string(),
  value: z.string(),
});

/** Schema of a `character.assets` row. */
export const characterAssetRowSchema = z.strictObject({
  character_id: z.string(),
  position: z.number(),
  asset_source: z.enum(["additional", "character-card"]),
  asset_type: nullableText,
  uri: nullableText,
  name: nullableText,
  extension: nullableText,
  extra_value: nullableText,
});

const loreEntryShape = {
  position: z.number(),
  lore_id: nullableText,
  primary_key: z.string(),
  secondary_key: z.string(),
  insert_order: z.number(),
  comment: z.string(),
  content: z.string(),
  mode: z.enum(["multiple", "constant", "normal", "child", "folder"]),
  always_active: z.boolean(),
  selective: z.boolean(),
  case_sensitive: nullableBoolean,
  activation_percent: nullableNumber,
  use_regex: nullableBoolean,
  book_version: nullableNumber,
  folder: nullableText,
  cache_payload: loreCacheSchema.nullable(),
};

/** Schema of a `character.lore_entries` row. */
export const characterLoreRowSchema = z.strictObject({
  ...loreEntryShape,
  character_id: z.string(),
});

/** Schema of a `chat.lore_entries` row. */
export const chatLoreRowSchema = z.strictObject({
  ...loreEntryShape,
  chat_id: z.string(),
});

/** Schema of a `chat.chats` core row. */
export const chatCoreRowSchema = z.strictObject({
  id: z.string(),
  character_id: z.string(),
  position: z.number(),
  name: z.string(),
  note: z.string(),
  sd_data: nullableText.optional(),
  supa_memory_data: nullableText.optional(),
  last_memory: nullableText.optional(),
  is_streaming: nullableBoolean.optional(),
  streaming_optimization_mode: nullableText.optional(),
  bound_persona_id: nullableText.optional(),
  first_message_index: nullableNumeric.optional(),
  folder_id: nullableText.optional(),
  last_message_time: nullableNumeric.optional(),
});

/** Schema of a `chat.messages` core row. */
export const messageCoreRowSchema = z.strictObject({
  chat_id: z.string(),
  id: z.string(),
  position: z.number(),
  role: z.enum(["user", "char"]),
  content_text: nullableText,
  content_binary: z.instanceof(Uint8Array).nullable(),
  saying_character_id: nullableText,
  sent_time: nullableNumeric,
  sender_name: nullableText,
  other_user: nullableBoolean,
  disabled_scope: nullableText,
  is_comment: nullableBoolean,
});


/** Schema of a `chat.suggestions` row. */
export const chatSuggestionRowSchema = z.strictObject({
  chat_id: z.string(),
  position: z.number(),
  content: z.string(),
});

/** Schema of a `chat.modules` row. */
export const chatModuleRowSchema = z.strictObject({
  chat_id: z.string(),
  position: z.number(),
  module_id: z.string(),
});

/** Schema of a `chat.script_state` row. */
export const chatScriptStateRowSchema = z.strictObject({
  chat_id: z.string(),
  key: z.string(),
  value_type: z.enum(["text", "number", "boolean", "null"]),
  text_value: nullableText,
  number_value: nullableNumber,
  boolean_value: nullableBoolean,
});

/** Schema of a `chat.bookmarks` row. */
export const chatBookmarkRowSchema = z.strictObject({
  chat_id: z.string(),
  position: z.number(),
  message_id: z.string(),
  name: nullableText,
});

/** Schema of a `chat.memory` row. */
export const chatMemoryRowSchema = z.strictObject({
  chat_id: z.string(),
  memory_type: z.string(),
  payload: chatMemoryPayloadSchema,
});


/** Schema of a `chat.message_generation` row. */
export const messageGenerationRowSchema = z.strictObject({
  chat_id: z.string(),
  message_id: z.string(),
  model: nullableText,
  generation_id: nullableText,
  input_tokens: nullableNumber,
  output_tokens: nullableNumber,
  max_context: nullableNumber,
  stage1_time: nullableNumber,
  stage2_time: nullableNumber,
  stage3_time: nullableNumber,
  stage4_time: nullableNumber,
});

/** Schema of a `chat.message_prompt_info` row. */
export const messagePromptInfoRowSchema = z.strictObject({
  chat_id: z.string(),
  message_id: z.string(),
  prompt_name: nullableText,
});

/** Schema of a `chat.message_prompt_toggles` row. */
export const messagePromptToggleRowSchema = z.strictObject({
  chat_id: z.string(),
  message_id: z.string(),
  position: z.number(),
  toggle_key: z.string(),
  toggle_value: nullableText,
});

/** Schema of a `chat.message_prompt_items` row. */
export const messagePromptItemRowSchema = z.strictObject({
  chat_id: z.string(),
  message_id: z.string(),
  position: z.number(),
  payload: openAIChatSchema,
});

