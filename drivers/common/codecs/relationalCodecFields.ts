// Field-location schema constants shared by the relational codec family.
// 관계 코덱이 공유하는 필드 위치 스키마 상수.

import type {
  CharacterFields,
  CharacterUpdate,
} from "../../../shared/protocol/domain/character.ts";
import type { loreBook } from "../../../shared/protocol/domain/database.ts";
import type { ChatFields } from "../../../shared/protocol/domain/chat.ts";
import type {
  GroupChatFields,
  GroupChatUpdate,
} from "../../../shared/protocol/domain/groupChat.ts";
import type { MessageFields } from "../../../shared/protocol/domain/message.ts";
import type {
  CharacterCreate,
  ChatCreate,
  GroupCreate,
} from "../../../shared/protocol/domain/storageWrites.ts";
import type {
  CharactersTable,
  CharacterTables,
} from "../../../shared/protocol/tables/character.ts";
import type { ChatsTable } from "../../../shared/protocol/tables/chat.ts";
import type {
  CharacterCoreRow,
  CharacterRelationName,
} from "../relationalRows.ts";

/** Field mappings are compile-time schema constants. 컴파일 타임 스키마 상수 필드 매핑. */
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

/** Character columns read back as numbers instead of bigint strings. bigint 문자열 대신 숫자로 읽는 캐릭터 컬럼. */
export const CHARACTER_BIGINT_COLUMNS: ReadonlySet<string> = new Set([
  "creation_time",
  "modification_time",
  "last_interaction_time",
  "trash_time",
]);

/** Scalar character columns copied into a shallow character projection (`chatPage` is storage-only). 얕은 캐릭터 투영에 복사하는 스칼라 컬럼(`chatPage`는 저장소 전용). */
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

/** Column index over every character field. 모든 캐릭터 필드의 컬럼 인덱스. */
const CHARACTER_COLUMN_INDEX: { [key: string]: keyof CharacterCoreRow } =
  CHARACTER_FIELD_COLUMNS;
const SHALLOW_COLUMN_INDEX: { [key: string]: keyof CharacterCoreRow } =
  SHALLOW_CHARACTER_SCALARS;

/** Scalar map for the legacy splitter: exported columns plus `chat_page`. 레거시 스플리터의 스칼라 맵(내보낸 컬럼과 `chat_page`). */
const CHARACTER_SCALARS_INDEX: { [key: string]: keyof CharacterCoreRow } = {
  ...CHARACTER_COLUMN_INDEX,
  chatPage: "chat_page",
};

export { CHARACTER_SCALARS_INDEX };

/**
 * Returns the scalar field-to-column map used by the character splitter.
 * 캐릭터 스플리터가 사용하는 스칼라 필드-컬럼 맵을 반환한다.
 *
 * @param shallow - Whether to return the shallow projection map. 얕은 투영 맵을 반환할지 여부.
 * @returns Field-to-column mapping. 필드-컬럼 매핑.
 */
export function characterScalars(shallow: boolean): {
  [key: string]: keyof CharacterCoreRow;
} {
  return shallow ? SHALLOW_COLUMN_INDEX : CHARACTER_SCALARS_INDEX;
}

/** Group scalar field mappings for the legacy character splitter. 레거시 캐릭터 스플리터의 그룹 스칼라 필드 매핑. */
export const GROUP_FIELD_COLUMNS = {
  name: "name",
  image: "image",
  firstMessage: "first_message",
  creatorNotes: "creator_notes",
  nickname: "nickname",
  viewScreen: "view_screen",
  firstMsgIndex: "first_message_index",
  defaultVariables: "default_variables",
  backgroundHTML: "background_html",
  backgroundCSS: "background_css",
  lastInteraction: "last_interaction_time",
  trashTime: "trash_time",
} as const satisfies Partial<
  Record<keyof GroupChatFields, keyof CharactersTable>
>;

/** Group columns read back as numbers instead of bigint strings. bigint 문자열 대신 숫자로 읽는 그룹 컬럼. */
export const GROUP_BIGINT_COLUMNS: ReadonlySet<string> = new Set([
  "last_interaction_time",
  "trash_time",
]);

const GROUP_COLUMN_INDEX: { [key: string]: keyof CharactersTable } =
  GROUP_FIELD_COLUMNS;

/** Group member array fields stored in `character.group_members`. `character.group_members`에 저장되는 그룹 멤버 배열 필드. */
export const GROUP_MEMBER_KEYS = new Set<keyof GroupChatFields>([
  "characters",
  "characterTalks",
  "characterActive",
]);

/** Shared character relations reused by group chats. 그룹 채팅이 재사용하는 공용 캐릭터 관계. */
export const GROUP_RELATION_KEYS = [
  "alternateGreetings",
  "emotionImages",
  "customscript",
  "globalLore",
] as const satisfies readonly (keyof GroupChatFields)[];

/** Chat scalar field mappings for the legacy chat splitter. 레거시 채팅 스플리터의 스칼라 필드 매핑. */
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

/** Chat relations stored in separate tables instead of `chat.chats`. `chat.chats` 대신 별도 테이블에 저장되는 채팅 관계. */
export type ChatRelationKey =
  | "lore"
  | "suggestions"
  | "modules"
  | "scriptState"
  | "bookmarks"
  | "memory";

/** Storage location of a persisted chat field. 영속 채팅 필드의 저장 위치. */
export type ChatFieldLocation =
  | { readonly kind: "column"; readonly column: keyof ChatsTable }
  | { readonly kind: "relation"; readonly relation: ChatRelationKey }
  | { readonly kind: "branch" }
  | { readonly kind: "attribute" };

/** Storage location of a chat field and its default value when absent. 채팅 필드의 저장 위치와 없을 때 반환할 기본값. */
export type ChatFieldStorage = ChatFieldLocation & {
  readonly fallback?: () => object | string | number | boolean | null;
};

/**
 * Exhaustive storage location map for every persisted chat field.
 * 모든 영속 채팅 필드의 저장 위치 맵.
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
  /** Property returned by `splitCharacter`/`rebuildCharacter`. `splitCharacter`/`rebuildCharacter`가 반환하는 속성. */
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
): keyof CharactersTable | undefined {
  return characterColumnByName(key);
}

/** Looks up a character column name by runtime field key. 런타임 필드 키로 캐릭터 컬럼 이름을 조회한다. */
export function characterColumnByName(
  key: string,
): keyof CharactersTable | undefined {
  return Object.hasOwn(CHARACTER_COLUMN_INDEX, key)
    ? CHARACTER_COLUMN_INDEX[key]
    : undefined;
}

export function characterRelation(
  key: keyof CharacterFields,
): CharacterRelation | undefined {
  return characterRelationByName(key);
}

/** Looks up a character relation spec by runtime field key. 런타임 필드 키로 캐릭터 관계 스펙을 조회한다. */
export function characterRelationByName(
  key: string,
): CharacterRelation | undefined {
  return Object.hasOwn(CHARACTER_RELATION_INDEX, key)
    ? CHARACTER_RELATION_INDEX[key]
    : undefined;
}

/**
 * Returns `true` for fields stored in `character.attributes` (not a column in
 * `CHARACTER_FIELD_COLUMNS`, not a relation in `CHARACTER_RELATIONS`, and not
 * derived `chaId`/`type`).
 * `character.attributes`에 저장되는 속성 필드(`CHARACTER_FIELD_COLUMNS` 컬럼,
 * `CHARACTER_RELATIONS` 관계, 파생 필드 `chaId`/`type`이 아닌 필드)면 `true`를 반환한다.
 */
export function isCharacterAttributeKey(key: keyof CharacterFields): boolean {
  return isCharacterAttributeKeyByName(key);
}

/** Runtime-keyed variant of {@link isCharacterAttributeKey}. {@link isCharacterAttributeKey}의 런타임 키 버전. */
export function isCharacterAttributeKeyByName(key: string): boolean {
  return (
    key !== "chaId" &&
    key !== "type" &&
    !Object.hasOwn(CHARACTER_COLUMN_INDEX, key) &&
    !Object.hasOwn(CHARACTER_RELATION_INDEX, key)
  );
}

/** Returns the group column for a group chat field, or `undefined` when not a column. 런타임 그룹 필드 키에 대응하는 컬럼 이름을 조회한다. */
export function groupColumnOf(
  key: keyof GroupChatFields,
): keyof CharactersTable | undefined {
  return groupColumnByName(key);
}

/** Runtime-keyed variant of {@link groupColumnOf}. {@link groupColumnOf}의 런타임 키 버전. */
export function groupColumnByName(
  key: string,
): keyof CharactersTable | undefined {
  return Object.hasOwn(GROUP_COLUMN_INDEX, key)
    ? GROUP_COLUMN_INDEX[key]
    : undefined;
}

/**
 * Returns `true` for group chat fields stored in `character.attributes`.
 * `character.attributes`에 저장되는 그룹 채팅 속성 필드이면 `true`를 반환한다.
 */
export function isGroupAttributeKey(key: keyof GroupChatFields): boolean {
  return (
    key !== "chaId" &&
    key !== "type" &&
    groupColumnOf(key) === undefined &&
    !GROUP_MEMBER_KEYS.has(key) &&
    !(Object.hasOwn(CHARACTER_RELATIONS, key))
  );
}

/** Shared character/group fields with the union of both value kinds. 두 값 종류의 유니온을 가진 공용 캐릭터·그룹 필드. */
type SharedCharacterGroupFields = {
  [K in keyof CharacterFields & keyof GroupChatFields]?:
    | CharacterFields[K]
    | GroupChatFields[K];
};

/** Combined character document accepted by the legacy splitter. 레거시 스플리터가 받는 결합 캐릭터 문서. */
export type CharacterSplitData =
  Omit<Partial<CharacterFields>, keyof GroupChatFields> &
    Omit<Partial<GroupChatFields>, keyof CharacterFields> &
    SharedCharacterGroupFields &
    Pick<CharacterCreate, "chatFolders"> &
    Pick<GroupCreate, "chatFolders"> & {
      chatPage?: number;
    };

/** Input row of the legacy character splitter. 레거시 캐릭터 스플리터 입력 행. */
export interface CharacterSplitInput {
  id: string;
  position: number;
  data: CharacterSplitData;
}

/** Input row of the legacy chat splitter. 레거시 채팅 스플리터 입력 행. */
export interface ChatSplitInput {
  id: string;
  characterId: string;
  position: number;
  data: ChatCreate | Partial<ChatFields>;
}

/** Input row of the legacy message splitter. 레거시 메시지 스플리터 입력 행. */
export interface MessageSplitInput {
  id: string;
  chatId: string;
  position: number;
  data: Partial<MessageFields>;
}

/** Re-exported from the character domain. 캐릭터 도메인에서 재내보낸다. */
export type { CharacterUpdate };
export type { GroupChatUpdate };
export type { loreBook };
