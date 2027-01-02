import type { Selectable } from "kysely";
import { readBigIntNumber } from "../sqlDialect.ts";
import type { GroupChatFields } from "../../../shared/protocol/domain/groupChat.ts";
import type {
  CharactersTable,
  GroupMembersTable,
} from "../../../shared/protocol/tables/character.ts";
import type { CharacterAttributeRow } from "../relationalRows.ts";
import { GROUP_MEMBER_KEYS } from "./relationalCodecFields.ts";

/** Selected `character.characters` row projected by a group read. 그룹 읽기에서 투영할 `character.characters` 행. */
export type GroupReadRow = Partial<Selectable<CharactersTable>>;

function normalizeViewScreen(
  raw: string | null | undefined,
): GroupChatFields["viewScreen"] {
  if (
    raw === "single" ||
    raw === "multiple" ||
    raw === "none" ||
    raw === "emp"
  ) {
    return raw;
  }
  return "none";
}

/**
 * Applies a group member projection field onto `values`.
 * 그룹 멤버 투영 필드를 `values`에 적용한다.
 */
export function applyGroupMemberField(
  values: GroupChatFields,
  key: keyof GroupChatFields,
  members: readonly Selectable<GroupMembersTable>[],
): GroupChatFields {
  if (!GROUP_MEMBER_KEYS.has(key)) return values;
  switch (key) {
    case "characters":
      return { ...values, characters: members.map((m) => m.character_id) };
    case "characterTalks":
      return {
        ...values,
        characterTalks: members.map((m) =>
          m.talk_weight === null ? 0 : m.talk_weight,
        ),
      };
    case "characterActive":
      return {
        ...values,
        characterActive: members.map((m) => m.active ?? true),
      };
    default:
      return values;
  }
}

function applyGroupIdentityColumn(
  values: GroupChatFields,
  key: keyof GroupChatFields,
  row: GroupReadRow,
): GroupChatFields {
  switch (key) {
    case "chaId":
      return row.id === undefined ? values : { ...values, chaId: row.id };
    case "type":
      return { ...values, type: "group" };
    case "name":
      return { ...values, name: row.name ?? "" };
    case "image":
      return row.image == null ? values : { ...values, image: row.image };
    default:
      return values;
  }
}

function applyGroupCopyColumn(
  values: GroupChatFields,
  key: keyof GroupChatFields,
  row: GroupReadRow,
): GroupChatFields {
  switch (key) {
    case "firstMessage":
      return { ...values, firstMessage: row.first_message ?? "" };
    case "creatorNotes":
      return row.creator_notes == null
        ? values
        : { ...values, creatorNotes: row.creator_notes };
    case "nickname":
      return row.nickname == null
        ? values
        : { ...values, nickname: row.nickname };
    default:
      return values;
  }
}

function applyGroupDisplayColumn(
  values: GroupChatFields,
  key: keyof GroupChatFields,
  row: GroupReadRow,
): GroupChatFields {
  switch (key) {
    case "viewScreen":
      return { ...values, viewScreen: normalizeViewScreen(row.view_screen) };
    case "firstMsgIndex":
      return row.first_message_index == null
        ? values
        : { ...values, firstMsgIndex: row.first_message_index };
    case "defaultVariables":
      return row.default_variables == null
        ? values
        : { ...values, defaultVariables: row.default_variables };
    default:
      return values;
  }
}

function applyGroupStyleAndTimeColumn(
  values: GroupChatFields,
  key: keyof GroupChatFields,
  row: GroupReadRow,
): GroupChatFields {
  switch (key) {
    case "backgroundHTML":
      return row.background_html == null
        ? values
        : { ...values, backgroundHTML: row.background_html };
    case "backgroundCSS":
      return row.background_css == null
        ? values
        : { ...values, backgroundCSS: row.background_css };
    case "lastInteraction":
      return row.last_interaction_time == null
        ? values
        : { ...values, lastInteraction: readBigIntNumber(row.last_interaction_time) };
    case "trashTime":
      return row.trash_time == null
        ? values
        : { ...values, trashTime: readBigIntNumber(row.trash_time) };
    default:
      return values;
  }
}

const GROUP_IDENTITY_KEYS = new Set<keyof GroupChatFields>([
  "chaId",
  "type",
  "name",
  "image",
]);
const GROUP_COPY_KEYS = new Set<keyof GroupChatFields>([
  "firstMessage",
  "creatorNotes",
  "nickname",
]);
const GROUP_DISPLAY_KEYS = new Set<keyof GroupChatFields>([
  "viewScreen",
  "firstMsgIndex",
  "defaultVariables",
]);

/**
 * Applies a dedicated `character.characters` column field onto `values`.
 * `character.characters` 전용 컬럼 필드를 `values`에 적용한다.
 */
export function applyGroupColumnField(
  values: GroupChatFields,
  key: keyof GroupChatFields,
  row: GroupReadRow,
): GroupChatFields {
  if (GROUP_IDENTITY_KEYS.has(key)) {
    return applyGroupIdentityColumn(values, key, row);
  }
  if (GROUP_COPY_KEYS.has(key)) {
    return applyGroupCopyColumn(values, key, row);
  }
  if (GROUP_DISPLAY_KEYS.has(key)) {
    return applyGroupDisplayColumn(values, key, row);
  }
  return applyGroupStyleAndTimeColumn(values, key, row);
}

function applyGroupFlagAttribute(
  values: GroupChatFields,
  attribute: CharacterAttributeRow,
): GroupChatFields {
  switch (attribute.key) {
    case "autoMode":
      return { ...values, autoMode: attribute.value };
    case "useCharacterLore":
      return { ...values, useCharacterLore: attribute.value };
    case "removedQuotes":
      return { ...values, removedQuotes: attribute.value };
    case "supaMemory":
      return { ...values, supaMemory: attribute.value };
    case "orderByOrder":
      return { ...values, orderByOrder: attribute.value };
    case "oneAtTime":
      return { ...values, oneAtTime: attribute.value };
    case "lorePlus":
      return { ...values, lorePlus: attribute.value };
    case "lowLevelAccess":
      return { ...values, lowLevelAccess: attribute.value };
    case "hideChatIcon":
      return { ...values, hideChatIcon: attribute.value };
    default:
      return values;
  }
}

function applyGroupValueAttribute(
  values: GroupChatFields,
  attribute: CharacterAttributeRow,
): GroupChatFields {
  switch (attribute.key) {
    case "loreSettings":
      return { ...values, loreSettings: attribute.value };
    case "ttsMode":
      return { ...values, ttsMode: attribute.value };
    case "suggestMessages":
      return { ...values, suggestMessages: attribute.value };
    case "reloadKeys":
      return { ...values, reloadKeys: attribute.value };
    case "virtualscript":
      return { ...values, virtualscript: attribute.value };
    default:
      return values;
  }
}

/**
 * Applies a validated `character.attributes` row onto `values`.
 * 검증된 `character.attributes` 행을 `values`에 적용한다.
 */
export function applyGroupAttributeField(
  values: GroupChatFields,
  attribute: CharacterAttributeRow,
): GroupChatFields {
  switch (attribute.key) {
    case "loreSettings":
    case "ttsMode":
    case "suggestMessages":
    case "reloadKeys":
    case "virtualscript":
      return applyGroupValueAttribute(values, attribute);
    default:
      return applyGroupFlagAttribute(values, attribute);
  }
}
