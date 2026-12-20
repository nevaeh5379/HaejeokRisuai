// Field-location schema constants shared by the relational codec family.
// Every mapping here is a compile-time constant, never SQL supplied by a caller.

import type {
  CharacterFields,
  CharacterUpdate,
} from "../../shared/protocol/domain/character.ts";
import type { loreBook } from "../../shared/protocol/domain/database.ts";
import type { ChatFields } from "../../shared/protocol/domain/chat.ts";
import type {
  CharactersTable,
  CharacterTables,
} from "../../shared/protocol/tables/character.ts";
import type { ChatsTable } from "../../shared/protocol/tables/chat.ts";
import type { CharacterRelationName } from "../common/relationalRows.ts";

/** Field mappings are schema constants, never SQL supplied by a caller. */
export const CHARACTER_FIELD_COLUMNS = {
  name: "name",
  image: "image",
  firstMessage: "first_message",
  desc: "description",
  notes: "notes",
  creatorNotes: "creator_notes",
  systemPrompt: "system_prompt",
  postHistoryInstructions: "post_history_instructions",
  personality: "personality",
  scenario: "scenario",
  exampleMessage: "example_message",
  creator: "creator",
  characterVersion: "character_version",
  nickname: "nickname",
  viewScreen: "view_screen",
  firstMsgIndex: "first_message_index",
  utilityBot: "utility_bot",
  private: "is_private",
  realmId: "realm_id",
  license: "license",
  defaultVariables: "default_variables",
  additionalText: "additional_text",
  translatorNote: "translator_note",
  backgroundHTML: "background_html",
  backgroundCSS: "background_css",
  creation_date: "creation_time",
  modification_date: "modification_time",
  lastInteraction: "last_interaction_time",
  trashTime: "trash_time",
} as const satisfies Partial<
  Record<keyof CharacterFields, keyof CharactersTable>
>;

/** Character columns that arrive as bigint and must be read back as numbers. */
export const CHARACTER_BIGINT_COLUMNS: ReadonlySet<string> = new Set([
  "creation_time",
  "modification_time",
  "last_interaction_time",
  "trash_time",
]);

/** Scalar character columns copied into a shallow character projection.
 *  `chatPage` is a storage column, not a `CharacterFields` key, so this map
 *  is typed through its column index instead of a `satisfies` constraint. */
const SHALLOW_CHARACTER_SCALARS = {
  name: "name",
  image: "image",
  creatorNotes: "creator_notes",
  creator: "creator",
  characterVersion: "character_version",
  nickname: "nickname",
  viewScreen: "view_screen",
  chatPage: "chat_page",
  firstMsgIndex: "first_message_index",
  utilityBot: "utility_bot",
  private: "is_private",
  realmId: "realm_id",
  license: "license",
  creation_date: "creation_time",
  modification_date: "modification_time",
  lastInteraction: "last_interaction_time",
  trashTime: "trash_time",
} as const;

export { SHALLOW_CHARACTER_SCALARS };

/** Column index over every character field, for cast-free keyed lookup. */
const CHARACTER_COLUMN_INDEX: { [key: string]: keyof CharactersTable } =
  CHARACTER_FIELD_COLUMNS;
const SHALLOW_COLUMN_INDEX: { [key: string]: keyof CharactersTable } =
  SHALLOW_CHARACTER_SCALARS;

/** The legacy splitter's scalar map: exported columns plus `chat_page`. */
const CHARACTER_SCALARS_INDEX: { [key: string]: keyof CharactersTable } = {
  ...CHARACTER_COLUMN_INDEX,
  chatPage: "chat_page",
};

export { CHARACTER_SCALARS_INDEX };

export function characterScalars(shallow: boolean): {
  [key: string]: keyof CharactersTable;
} {
  return shallow ? SHALLOW_COLUMN_INDEX : CHARACTER_SCALARS_INDEX;
}

/** Chat scalar field mappings, used by the legacy chat splitter. */
export const CHAT_SCALARS = {
  name: "name",
  note: "note",
  sdData: "sd_data",
  supaMemoryData: "supa_memory_data",
  lastMemory: "last_memory",
  isStreaming: "is_streaming",
  activeStreamingDisplayOptimizationMode: "streaming_optimization_mode",
  bindedPersona: "bound_persona_id",
  fmIndex: "first_message_index",
  folderId: "folder_id",
  lastDate: "last_message_time",
} as const satisfies Partial<Record<keyof ChatFields, keyof ChatsTable>>;

/** Chat relations stored in their own table instead of a `chat.chats` column. */
export type ChatRelationKey =
  | "lore"
  | "suggestions"
  | "modules"
  | "scriptState"
  | "bookmarks"
  | "memory";

/** Where one persisted chat field is stored. */
export type ChatFieldLocation =
  | { readonly kind: "column"; readonly column: keyof ChatsTable }
  | { readonly kind: "relation"; readonly relation: ChatRelationKey }
  | { readonly kind: "branch" }
  | { readonly kind: "attribute" };

/** Storage location of a chat field plus the value a read returns when absent. */
export type ChatFieldStorage = ChatFieldLocation & {
  readonly fallback?: () => unknown;
};

/**
 * Storage location of every persisted chat field, declared once.
 * `satisfies Record<keyof ChatFields, …>` keeps the table exhaustive: adding a
 * field to `ChatFields` without classifying it here fails the type check, so a
 * reader never has to infer where a field lives at call time.
 */
export const CHAT_FIELD_STORAGE = {
  id: { kind: "column", column: "id" },
  characterId: { kind: "column", column: "character_id" },
  position: { kind: "column", column: "position" },
  lastDate: { kind: "column", column: "last_message_time" },
  note: { kind: "column", column: "note", fallback: () => "" },
  name: { kind: "column", column: "name", fallback: () => "" },
  localLore: { kind: "relation", relation: "lore", fallback: () => [] },
  sdData: { kind: "column", column: "sd_data" },
  supaMemoryData: { kind: "column", column: "supa_memory_data" },
  hypaV2Data: { kind: "relation", relation: "memory" },
  lastMemory: { kind: "column", column: "last_memory" },
  suggestMessages: { kind: "relation", relation: "suggestions" },
  isStreaming: { kind: "column", column: "is_streaming" },
  activeStreamingDisplayOptimizationMode: {
    kind: "column",
    column: "streaming_optimization_mode",
  },
  scriptstate: { kind: "relation", relation: "scriptState" },
  modules: { kind: "relation", relation: "modules" },
  bindedPersona: { kind: "column", column: "bound_persona_id" },
  fmIndex: { kind: "column", column: "first_message_index" },
  hypaV3Data: { kind: "relation", relation: "memory" },
  folderId: { kind: "column", column: "folder_id" },
  bookmarks: { kind: "relation", relation: "bookmarks" },
  activeBranchId: { kind: "branch" },
  globalAuthorNoteId: { kind: "attribute" },
  useLocallySetGlobalVariables: { kind: "attribute" },
  GLGlobalVariables: { kind: "attribute" },
  onboardingDone: { kind: "attribute" },
  btwSessions: { kind: "attribute" },
  activeBtwSessionId: { kind: "attribute" },
} as const satisfies Record<keyof ChatFields, ChatFieldStorage>;

export interface CharacterRelation {
  table: keyof CharacterTables;
  /** The property returned by splitCharacter/rebuildCharacter. */
  related: CharacterRelationName;
  discriminator?: readonly [column: string, value: string];
}

export const CHARACTER_RELATIONS = {
  bias: { table: "character.biases", related: "biases" },
  tags: { table: "character.tags", related: "tags" },
  alternateGreetings: {
    table: "character.greetings",
    related: "greetings",
    discriminator: ["greeting_type", "alternate"],
  },
  group_only_greetings: {
    table: "character.greetings",
    related: "greetings",
    discriminator: ["greeting_type", "group-only"],
  },
  emotionImages: { table: "character.emotions", related: "emotions" },
  modules: { table: "character.modules", related: "modules" },
  customscript: {
    table: "character.scripts",
    related: "scripts",
    discriminator: ["script_kind", "custom"],
  },
  triggerscript: {
    table: "character.scripts",
    related: "scripts",
    discriminator: ["script_kind", "trigger"],
  },
  sdData: { table: "character.sd_data", related: "sdData" },
  additionalAssets: {
    table: "character.assets",
    related: "assets",
    discriminator: ["asset_source", "additional"],
  },
  ccAssets: {
    table: "character.assets",
    related: "assets",
    discriminator: ["asset_source", "character-card"],
  },
  globalLore: { table: "character.lore_entries", related: "lore" },
} as const satisfies Partial<Record<keyof CharacterFields, CharacterRelation>>;

const CHARACTER_RELATION_INDEX: { [key: string]: CharacterRelation } =
  CHARACTER_RELATIONS;

export function characterColumn(
  key: keyof CharacterFields,
): string | undefined {
  return characterColumnByName(key);
}

/** Cast-free keyed lookup over the schema constants (runtime keys). */
export function characterColumnByName(key: string): string | undefined {
  return Object.hasOwn(CHARACTER_COLUMN_INDEX, key)
    ? CHARACTER_COLUMN_INDEX[key]
    : undefined;
}

export function characterRelation(
  key: keyof CharacterFields,
): CharacterRelation | undefined {
  return characterRelationByName(key);
}

/** Cast-free keyed lookup over the schema constants (runtime keys). */
export function characterRelationByName(
  key: string,
): CharacterRelation | undefined {
  return Object.hasOwn(CHARACTER_RELATION_INDEX, key)
    ? CHARACTER_RELATION_INDEX[key]
    : undefined;
}

/**
 * A true attribute field is one stored in `character.attributes`: it is
 * neither a column in `CHARACTER_FIELD_COLUMNS` nor a relation in
 * `CHARACTER_RELATIONS`, and it is not `chaId` or `type`, which are derived
 * from the row itself.
 * Example usage: if (isCharacterAttributeKey(key)) storeAsAttribute(key);
 *
 * 참 속성 필드란 `character.attributes`에 저장되는 필드를 말합니다.
 * `CHARACTER_FIELD_COLUMNS`의 열도 `CHARACTER_RELATIONS`의 관계도 아니며,
 * 행 자체에서 파생되는 `chaId`나 `type`도 아닙니다.
 * 사용 예: if (isCharacterAttributeKey(key)) storeAsAttribute(key);
 */
export function isCharacterAttributeKey(key: keyof CharacterFields): boolean {
  return isCharacterAttributeKeyByName(key);
}

/** Runtime-keyed variant of {@link isCharacterAttributeKey}. */
export function isCharacterAttributeKeyByName(key: string): boolean {
  return (
    key !== "chaId" &&
    key !== "type" &&
    !Object.hasOwn(CHARACTER_COLUMN_INDEX, key) &&
    !Object.hasOwn(CHARACTER_RELATION_INDEX, key)
  );
}

/** Input row of the legacy character splitter. */
export interface CharacterSplitInput {
  id: string;
  position: number;
  data: unknown;
}

/** Input row of the legacy chat splitter. */
export interface ChatSplitInput {
  id: string;
  characterId: string;
  position: number;
  data: unknown;
}

/** Input row of the legacy message splitter. */
export interface MessageSplitInput {
  id: string;
  chatId: string;
  position: number;
  data: unknown;
}

/** Re-exported for the codec's public surface; see the character domain. */
export type { CharacterUpdate };
export type { loreBook };