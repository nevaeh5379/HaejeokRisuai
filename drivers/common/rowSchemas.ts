import { z } from "zod";
import { messageRoleSchema } from "../../shared/protocol/domain/messageCodec.ts";
import type { JsonObject } from "../../shared/protocol/json.ts";
import { jsonValueSchema } from "./domainSchemas.ts";
import { withProperty } from "./fieldProjection.ts";

/** Concrete schema of a generic SQL row object. */
export const sqlObjectRowSchema: z.ZodType<JsonObject> = z
  .object({})
  .catchall(z.union([jsonValueSchema, z.date(), z.instanceof(Uint8Array)]))
  .transform((row) => {
    let result: JsonObject = {};
    for (const [key, value] of Object.entries(row)) {
      result = withProperty(result, key, value);
    }
    return result;
  });

const numberOrText = z.union([z.number(), z.string()]);
const nullableText = z.string().nullable();
const nullableNumber = z.number().nullable();
const nullableBoolean = z.boolean().nullable();
/** Schema of a `system.settings` scalar row. */
export const settingScalarRowSchema = z.object({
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
  z.object({
    ...settingValueBaseShape,
    value_type: z.literal("null"),
    ...settingValueEmptyColumns,
  }),
  z.object({
    ...settingValueBaseShape,
    value_type: z.literal("text"),
    ...settingValueEmptyColumns,
    text_value: z.string(),
  }),
  z.object({
    ...settingValueBaseShape,
    value_type: z.literal("encoded-text"),
    ...settingValueEmptyColumns,
    encoded_text_value: z.string(),
  }),
  z.object({
    ...settingValueBaseShape,
    value_type: z.literal("number"),
    ...settingValueEmptyColumns,
    number_value: z.number(),
  }),
  z.object({
    ...settingValueBaseShape,
    value_type: z.literal("boolean"),
    ...settingValueEmptyColumns,
    boolean_value: z.boolean(),
  }),
  z.object({
    ...settingValueBaseShape,
    value_type: z.literal("array"),
    ...settingValueEmptyColumns,
  }),
  z.object({
    ...settingValueBaseShape,
    value_type: z.literal("object"),
    ...settingValueEmptyColumns,
  }),
]);

/** Schema of a `system.module_records` listing row. */
export const moduleRecordRowSchema = z.object({
  module_id: z.string(),
  position: numberOrText,
});

/** Schema of a `system.plugin_records` row. */
export const pluginRecordRowSchema = z.object({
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
export const pluginScriptRowSchema = z.object({
  plugin_id: z.string(),
  script: z.string(),
});

/** Schema of a `system.bot_presets` row carrying its payload. */
export const botPresetDataRowSchema = z.object({
  preset_id: z.string(),
  position: numberOrText,
  name: nullableText,
  image: nullableText,
  api_type: nullableText,
  ai_model: nullableText,
  data: jsonValueSchema,
  content_hash: nullableText,
});

/** Schema of a `character.characters` core row. */
export const characterCoreRowSchema = z.object({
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
  first_message_index: numberOrText.nullable().optional(),
  utility_bot: nullableBoolean.optional(),
  is_private: nullableBoolean.optional(),
  realm_id: nullableText.optional(),
  license: nullableText.optional(),
  default_variables: nullableText.optional(),
  additional_text: nullableText.optional(),
  translator_note: nullableText.optional(),
  background_html: nullableText.optional(),
  background_css: nullableText.optional(),
  creation_time: numberOrText.nullable().optional(),
  modification_time: numberOrText.nullable().optional(),
  last_interaction_time: numberOrText.nullable().optional(),
  trash_time: numberOrText.nullable().optional(),
});

/** Schema of a `character.attributes` row. */
export const characterAttributeRowSchema = z.object({
  character_id: z.string(),
  key: z.string(),
  value: jsonValueSchema,
});

/** Schema of a `character.tags` row. */
export const characterTagRowSchema = z.object({
  character_id: z.string(),
  position: z.number(),
  tag: z.string(),
});

/** Schema of a `character.greetings` row. */
export const characterGreetingRowSchema = z.object({
  character_id: z.string(),
  greeting_type: z.enum(["alternate", "group-only"]),
  position: z.number(),
  content: z.string(),
});

/** Schema of a `character.biases` row. */
export const characterBiasRowSchema = z.object({
  character_id: z.string(),
  position: z.number(),
  phrase: z.string(),
  bias: z.number(),
});

/** Schema of a `character.emotions` row. */
export const characterEmotionRowSchema = z.object({
  character_id: z.string(),
  position: z.number(),
  emotion: z.string(),
  asset: z.string(),
});

/** Schema of a `character.modules` row. */
export const characterModuleRowSchema = z.object({
  character_id: z.string(),
  position: z.number(),
  module_id: z.string(),
});

/** Schema of a `character.group_members` row. */
export const characterGroupMemberRowSchema = z.object({
  group_id: z.string(),
  position: z.number(),
  character_id: z.string(),
  talk_weight: nullableNumber,
  active: nullableBoolean,
});

/** Schema of a `character.chat_folders` row. */
export const characterChatFolderRowSchema = z.object({
  character_id: z.string(),
  position: z.number(),
  folder_id: z.string(),
  name: nullableText,
  color: nullableText,
  folded: z.boolean(),
});

/** Schema of a `character.scripts` row. */
export const characterScriptRowSchema = z.object({
  character_id: z.string(),
  script_kind: z.enum(["custom", "trigger"]),
  position: z.number(),
  comment: nullableText,
  input_text: nullableText,
  output_text: nullableText,
  script_type: nullableText,
  flag: nullableText,
  able_flag: nullableBoolean,
  trigger_payload: jsonValueSchema,
});

/** Schema of a `character.sd_data` row. */
export const characterSdRowSchema = z.object({
  character_id: z.string(),
  position: z.number(),
  key: z.string(),
  value: z.string(),
});

/** Schema of a `character.assets` row. */
export const characterAssetRowSchema = z.object({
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
  cache_payload: jsonValueSchema.nullable(),
};

/** Schema of a `character.lore_entries` row. */
export const characterLoreRowSchema = z.object({
  ...loreEntryShape,
  character_id: z.string(),
});

/** Schema of a `chat.lore_entries` row. */
export const chatLoreRowSchema = z.object({
  ...loreEntryShape,
  chat_id: z.string(),
});

/** Schema of a `chat.attributes` row. */
export const chatAttributeRowSchema = z.object({
  chat_id: z.string(),
  key: z.string(),
  value: jsonValueSchema,
});

/** Schema of a `chat.suggestions` row. */
export const chatSuggestionRowSchema = z.object({
  chat_id: z.string(),
  position: z.number(),
  content: z.string(),
});

/** Schema of a `chat.modules` row. */
export const chatModuleRowSchema = z.object({
  chat_id: z.string(),
  position: z.number(),
  module_id: z.string(),
});

/** Schema of a `chat.script_state` row. */
export const chatScriptStateRowSchema = z.object({
  chat_id: z.string(),
  key: z.string(),
  value_type: z.enum(["text", "number", "boolean", "null"]),
  text_value: nullableText,
  number_value: nullableNumber,
  boolean_value: nullableBoolean,
});

/** Schema of a `chat.bookmarks` row. */
export const chatBookmarkRowSchema = z.object({
  chat_id: z.string(),
  position: z.number(),
  message_id: z.string(),
  name: nullableText,
});

/** Schema of a `chat.memory` row. */
export const chatMemoryRowSchema = z.object({
  chat_id: z.string(),
  memory_type: z.string(),
  payload: jsonValueSchema,
});

/** Schema of a `chat.messages` row decoded from a raw snapshot table. */
export const messageRowSchema = z.object({
  chat_id: z.string(),
  id: z.string(),
  role: messageRoleSchema,
  content_binary: z.instanceof(Uint8Array).nullable().default(null),
  content_text: z.string().nullable().default(null),
  saying_character_id: z.string().nullable().default(null),
  sent_time: z.union([z.number(), z.string()]).nullable().default(null),
  sender_name: z.string().nullable().default(null),
  other_user: z.boolean().nullable().default(null),
  disabled_scope: z.enum(["false", "true", "allBefore"]).nullable().default(null),
  is_comment: z.boolean().nullable().default(null),
});

/** Schema of a `chat.message_attributes` row. */
export const messageAttributeRowSchema = z.object({
  chat_id: z.string(),
  message_id: z.string(),
  key: z.string(),
  value: jsonValueSchema,
});

/** Schema of a `chat.message_generation` row. */
export const messageGenerationRowSchema = z.object({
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
export const messagePromptInfoRowSchema = z.object({
  chat_id: z.string(),
  message_id: z.string(),
  prompt_name: nullableText,
});

/** Schema of a `chat.message_prompt_toggles` row. */
export const messagePromptToggleRowSchema = z.object({
  chat_id: z.string(),
  message_id: z.string(),
  position: z.number(),
  toggle_key: z.string(),
  toggle_value: nullableText,
});

/** Schema of a `chat.message_prompt_items` row. */
export const messagePromptItemRowSchema = z.object({
  chat_id: z.string(),
  message_id: z.string(),
  position: z.number(),
  payload: jsonValueSchema,
});

