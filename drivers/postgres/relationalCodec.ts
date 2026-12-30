// Re-exports the legacy relational codec surface implemented in `relationalCodec*.ts`.
// `relationalCodec*.ts`에 구현된 레거시 관계 코덱의 공개 인터페이스를 재내보낸다.

import { z } from "zod";
import type {
  CharacterFields,
  CharacterUpdate,
} from "../../shared/protocol/domain/character.ts";
import type {
  CharacterRelationName,
  CharacterSplit,
} from "../common/relationalRows.ts";
import {
  projectRuntimeFields,
  withProperty,
} from "../common/fieldProjection.ts";
import { characterFieldsBase } from "../common/projectionBases.ts";
import {
  CHARACTER_KEYS,
  characterDefault,
} from "../../shared/protocol/domain/character.ts";
import { decodeJsonValue, encodeJsonValue } from "./jsonCodec.ts";
import {
  CHARACTER_BIGINT_COLUMNS,
  characterColumn,
  characterColumnByName,
  characterRelation,
  characterRelationByName,
  isCharacterAttributeKey,
  isCharacterAttributeKeyByName,
  type CharacterRelation,
} from "./relationalCodecFields.ts";
import { rebuildCharacter, splitCharacter } from "./relationalCodecCharacter.ts";
import { splitChat } from "./relationalCodecChat.ts";
import { rebuildMessage, splitMessage } from "./relationalCodecMessage.ts";
import {
  decodeSetting,
  encodeSetting,
} from "./relationalCodecSettings.ts";
import { positionOf } from "./relationalCodecCore.ts";

export {
  CHAT_SCALARS,
  CHARACTER_FIELD_COLUMNS,
  CHAT_FIELD_STORAGE,
  CHARACTER_RELATIONS,
  characterColumn,
  characterRelation,
  isCharacterAttributeKey,
} from "./relationalCodecFields.ts";
export type {
  ChatRelationKey,
  ChatFieldLocation,
  ChatFieldStorage,
  CharacterRelation,
} from "./relationalCodecFields.ts";
export { containsNul } from "./relationalCodecCore.ts";
export { splitLore, rebuildLore } from "./relationalCodecLore.ts";
export {
  decodeSetting,
  encodeSetting,
  rebuildCharacter,
  rebuildMessage,
  splitCharacter,
  splitChat,
  splitMessage,
};
export { CHARACTER_KEYS, characterDefault };

export const characterReadRowSchema = z.strictObject({
  id: z.string(),
  kind: z.string(),
  __revision: z.union([z.string(), z.number()]),
  __attributes: z.unknown().optional(),
});

export type CharacterReadRow = z.infer<typeof characterReadRowSchema>;

type AttributeRecord = object;

function parseJsonLoose(raw: string): unknown {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed;
  } catch {
    return null;
  }
}

/** Reads an own property of a runtime row by name. 런타임 행의 고유 속성을 이름으로 읽는다. */
function readOwnValue(source: object, key: string): unknown {
  for (const [entryKey, value] of Object.entries(source)) {
    if (entryKey === key) return value;
  }
  return undefined;
}

function readAttributeRecord(raw: unknown): AttributeRecord {
  const value = typeof raw === "string" ? parseJsonLoose(raw) : raw;
  if (value === null || value === undefined) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Character attributes must be an object");
  }
  return value;
}

function relationRowsFrom(raw: unknown): object[] {
  const value = typeof raw === "string" ? parseJsonLoose(raw) : raw;
  if (!Array.isArray(value)) return [];
  const rows: object[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const item: unknown = value[i];
    if (item !== null && typeof item === "object") rows.push(item);
  }
  return rows;
}

function defaultFieldValue(key: keyof CharacterFields): unknown {
  return characterDefault(key);
}

function decodeColumnOrRelation(
  row: CharacterReadRow,
  key: keyof CharacterFields,
): unknown {
  const column = characterColumn(key);
  if (column) {
    const value = readOwnValue(row, column);
    if (value != null) {
      return CHARACTER_BIGINT_COLUMNS.has(column) ? Number(value) : value;
    }
  }
  const relation = characterRelation(key);
  if (!relation) return undefined;
  const rows = [...relationRowsFrom(readOwnValue(row, String(key)))];
  if (!rows.length) return undefined;
  rows.sort((a, b) => positionOf(a) - positionOf(b));
  const rebuilt = rebuildCharacter(row, { [relation.related]: rows });
  return readOwnValue(rebuilt, String(key));
}

function decodeCharacterField(
  row: CharacterReadRow,
  attributes: AttributeRecord,
  key: keyof CharacterFields,
): unknown {
  let value = defaultFieldValue(key);
  const projected = decodeColumnOrRelation(row, key);
  if (projected !== undefined) value = projected;
  if (isCharacterAttributeKey(key) && Object.hasOwn(attributes, key)) {
    value = decodeJsonValue(
      Object.getOwnPropertyDescriptor(attributes, key)?.value,
    );
  }
  if (key === "viewScreen" && value !== "emotion" && value !== "imggen") {
    value = "none";
  }
  if (key === "chaId") value = row.id;
  if (key === "type") value = "character";
  return value;
}

/** Decodes only the projection requested by the caller. 호출자가 요청한 투영 필드만 디코딩한다. */
export function decodeCharacterReadRow<K extends keyof CharacterFields>(
  row: CharacterReadRow,
  keys: readonly K[],
): Pick<CharacterFields, K> {
  const attributes = readAttributeRecord(row.__attributes);
  let full: object = {};
  for (const key of keys) {
    const value = decodeCharacterField(row, attributes, key);
    if (value !== undefined) full = withProperty(full, String(key), value);
  }
  return projectRuntimeFields(characterFieldsBase(), full, keys);
}

type EncodedCharacterColumns = object;

export interface EncodedCharacterPatch {
  columns: EncodedCharacterColumns;
  relations: Array<
    CharacterRelation & {
      key: string;
      rows: CharacterSplit[CharacterRelationName];
    }
  >;
  attributeKeys: string[];
  attributes: Array<{
    character_id: string;
    key: string;
    value: unknown;
  }>;
}

/**
 * Encodes a character patch using the legacy relational mapping; NUL-containing
 * values are rejected before encoding so only true attribute fields reach `character.attributes`.
 * 레거시 관계 매핑으로 캐릭터 패치를 인코딩한다. NUL 포함 값은 인코딩 전에 거부되므로
 * 실제 속성 필드만 `character.attributes`에 도달한다.
 * @deprecated Retained for legacy PostgresStorage; use typed table writes in NPostgresStorage.
 */
export function encodeCharacterPatch(
  id: string,
  patch: CharacterUpdate,
): EncodedCharacterPatch {
  const result: EncodedCharacterPatch = {
    columns: {},
    relations: [],
    attributeKeys: [],
    attributes: [],
  };
  for (const [key, rawValue] of Object.entries(patch)) {
    if (key === "chaId" || key === "type") continue;
    const value: unknown = rawValue;
    if (value === undefined) continue;
    const column = characterColumnByName(key);
    const relation = characterRelationByName(key);
    if (column) {
      result.columns = withProperty(
        result.columns,
        column,
        encodeJsonValue(value) ?? null,
      );
    }

    if (relation) {
      const split = splitCharacter({ id, position: 0, data: { [key]: value } });
      result.relations.push({
        ...relation,
        key,
        rows: split[relation.related],
      });
    }
    if (isCharacterAttributeKeyByName(key)) {
      result.attributeKeys.push(key);
      result.attributes.push({
        character_id: id,
        key,
        value: encodeJsonValue(value),
      });
    }
  }
  return result;
}
