// Shared legacy relational codec surface for every SQL driver.
// 모든 SQL 드라이버가 공유하는 레거시 관계 코덱 공개 인터페이스.

import type {
  CharacterFields,
} from "../../../shared/protocol/domain/character.ts";
import type {
  GroupChatFields,
} from "../../../shared/protocol/domain/groupChat.ts";
import type { CharactersTable } from "../../../shared/protocol/tables/character.ts";
import {
  projectRuntimeFields,
} from "../fieldProjection.ts";
import { characterFieldsBase } from "../projectionBases.ts";
import {
  CHARACTER_KEYS,
  characterDefault,
} from "../../../shared/protocol/domain/character.ts";
import type { CharacterAttributeRow } from "../relationalRows.ts";
import {
  CHARACTER_BIGINT_COLUMNS,
  CHARACTER_RELATIONS,
  characterColumn,
  characterRelation,
  isCharacterAttributeKey,
} from "./relationalCodecFields.ts";
import {
  parseCharacterRelatedRows,
  rebuildCharacter,
  splitCharacter,
} from "./relationalCodecCharacter.ts";
import { splitChat } from "./relationalCodecChat.ts";
import { rebuildMessage, splitMessage } from "./relationalCodecMessage.ts";
import {
  decodeSetting,
  encodeSetting,
} from "./relationalCodecSettings.ts";

export {
  CHAT_SCALARS,
  CHARACTER_FIELD_COLUMNS,
  CHAT_FIELD_STORAGE,
  CHARACTER_RELATIONS,
  GROUP_BIGINT_COLUMNS,
  GROUP_FIELD_COLUMNS,
  GROUP_MEMBER_KEYS,
  GROUP_RELATION_KEYS,
  characterColumn,
  characterRelation,
  isCharacterAttributeKey,
  isGroupAttributeKey,
} from "./relationalCodecFields.ts";
export type {
  CharacterAttributeKey,
  ChatAttributeKey,
  GroupAttributeKey,
} from "../relationalRows.ts";
export type {
  ChatRelationKey,
  ChatFieldLocation,
  ChatFieldStorage,
  CharacterRelation,
} from "./relationalCodecFields.ts";
export { containsNul } from "./relationalCodecCore.ts";
export { splitLore, rebuildLore } from "./relationalCodecLore.ts";
export {
  parseCharacterRelatedRows,
  decodeSetting,
  encodeSetting,
  rebuildCharacter,
  rebuildMessage,
  splitCharacter,
  splitChat,
  splitMessage,
};
export { CHARACTER_KEYS, characterDefault };

/** Scalar column value loaded for one character row. 캐릭터 행 하나에 로드된 스칼라 컬럼 값. */
type CharacterColumnValue = string | number | boolean | null | Date;

/** Selected scalar columns of one character read row. 캐릭터 읽기 행 하나의 선택 스칼라 컬럼. */
export type CharacterReadRow = Partial<
  Record<keyof CharactersTable, CharacterColumnValue>
> & {
  id: string;
  kind: string;
};

/** Related rows loaded for one character read projection. 캐릭터 읽기 투영 하나에 로드된 관련 행. */
export type CharacterReadRelations = Partial<
  Record<keyof typeof CHARACTER_RELATIONS, readonly object[]>
>;

/** Value union returned by a character field decoder. 캐릭터 필드 디코더가 반환하는 값 유니온. */
type CharacterFieldValue =
  | CharacterFields[keyof CharacterFields]
  | GroupChatFields[keyof GroupChatFields];

/** Reads one character field from its scalar column or reconstructed relation. 스칼라 컬럼 또는 재조립된 관계에서 캐릭터 필드 하나를 읽는다. */
function decodeColumnOrRelation(
  row: CharacterReadRow,
  relations: CharacterReadRelations,
  key: keyof CharacterFields,
): CharacterFieldValue | undefined {
  const column = characterColumn(key);
  if (column !== undefined) {
    const value = row[column];
    if (value !== undefined && value !== null && !(value instanceof Date)) {
      return CHARACTER_BIGINT_COLUMNS.has(column) ? Number(value) : value;
    }
  }
  const relation = characterRelation(key);
  if (!relation) return undefined;
  const rows = Object.entries(relations).find(
    ([relationKey]) => relationKey === key,
  )?.[1];
  if (!rows || rows.length === 0) return undefined;
  const related = parseCharacterRelatedRows({
    [relation.related]: [...rows],
  });
  return rebuildCharacter(row, related)[key];
}

/** Decodes one character field from its default, projection, or attribute row. 기본값·투영·속성 행에서 캐릭터 필드 하나를 디코딩한다. */
function decodeCharacterField(
  row: CharacterReadRow,
  relations: CharacterReadRelations,
  attributes: readonly CharacterAttributeRow[],
  key: keyof CharacterFields,
): CharacterFieldValue | undefined {
  let value: CharacterFieldValue | undefined = characterDefault(key);
  const projected = decodeColumnOrRelation(row, relations, key);
  if (projected !== undefined) value = projected;
  if (isCharacterAttributeKey(key)) {
    const attribute = attributes.find((item) => item.key === key);
    if (attribute) value = attribute.value;
  }
  if (key === "viewScreen" && value !== "emotion" && value !== "imggen") {
    value = "none";
  }
  if (key === "chaId") value = row.id;
  if (key === "type") value = "character";
  return value;
}

/**
 * Decodes only the projection requested by the caller.
 * 호출자가 요청한 투영 필드만 디코딩한다.
 *
 * @param row - Selected scalar character columns. 선택된 캐릭터 스칼라 컬럼.
 * @param relations - Loaded relation row collections. 로드된 관계 행 컬렉션.
 * @param attributes - Loaded concrete attribute rows. 로드된 구체 속성 행.
 * @param keys - Character field keys to decode. 디코딩할 캐릭터 필드 키.
 * @returns Projected character fields. 투영된 캐릭터 필드.
 */
export function decodeCharacterReadRow<K extends keyof CharacterFields>(
  row: CharacterReadRow,
  relations: CharacterReadRelations,
  attributes: readonly CharacterAttributeRow[],
  keys: readonly K[],
): Pick<CharacterFields, K> {
  let full: Partial<CharacterFields> = {};
  for (const key of keys) {
    const value = decodeCharacterField(row, relations, attributes, key);
    if (value !== undefined) full = { ...full, [key]: value };
  }
  return projectRuntimeFields(characterFieldsBase(), full, keys);
}
