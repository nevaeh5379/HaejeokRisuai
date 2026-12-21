// Public surface of the legacy relational codec family. The heavy lifting
// lives in the `relationalCodec*.ts` helpers; every historical export is
// re-exported here so no caller changes.

import type {
  CharacterFields,
  CharacterUpdate,
} from "../../shared/protocol/domain/character.ts";
import type {
  JsonObject,
  JsonRecord,
  JsonValue,
} from "../../shared/protocol/json.ts";
import { parseJsonObject } from "../../shared/protocol/jsonValue.ts";
import { objectProperty } from "../../shared/protocol/objectProperty.ts";
import { asUnknownArray } from "../common/relationalRows.ts";
import { projectRuntimeFields } from "../common/fieldProjection.ts";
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
import {
  parseJsonLoose,
  positionOf,
  jsonValue,
} from "./relationalCodecCore.ts";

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

export interface CharacterReadRow {
  id: string;
  kind: string;
  __revision: string | number;
  __attributes?: JsonRecord | string | null;
  [column: string]: JsonValue | string | number | JsonRecord | Date | undefined;
}

function readAttributeRecord(
  raw: JsonRecord | string | null | undefined,
): JsonRecord {
  if (typeof raw === "string") {
    const parsed = parseJsonLoose(raw);
    return parseJsonObject(parsed) ?? {};
  }
  return raw ?? {};
}

function relationRowsFrom(
  raw: JsonValue | string | number | JsonRecord | Date | undefined,
): JsonValue[] {
  if (typeof raw === "string") {
    return asUnknownArray(parseJsonLoose(raw)) ?? [];
  }
  return asUnknownArray(raw) ?? [];
}

function defaultFieldValue(key: keyof CharacterFields): JsonValue | undefined {
  const value = characterDefault(key);
  return value === undefined ? undefined : jsonValue(value);
}

function decodeColumnOrRelation(
  row: CharacterReadRow,
  key: keyof CharacterFields,
): JsonValue | undefined {
  const column = characterColumn(key);
  if (column && row[column] != null) {
    return CHARACTER_BIGINT_COLUMNS.has(column)
      ? Number(row[column])
      : jsonValue(row[column]);
  }
  const relation = characterRelation(key);
  if (!relation) return undefined;
  const rows = relationRowsFrom(row[key]);
  if (!rows.length) return undefined;
  rows.sort((a, b) => positionOf(a) - positionOf(b));
  return rebuildCharacter(row, { [relation.related]: rows })[key];
}

function decodeCharacterField(
  row: CharacterReadRow,
  attributes: JsonRecord,
  key: keyof CharacterFields,
): JsonValue | undefined {
  let value = defaultFieldValue(key);
  const projected = decodeColumnOrRelation(row, key);
  if (projected !== undefined) value = projected;
  if (isCharacterAttributeKey(key) && Object.hasOwn(attributes, key)) {
    value = jsonValue(decodeJsonValue(attributes[key]));
  }
  if (key === "viewScreen" && value !== "emotion" && value !== "imggen") {
    value = "none";
  }
  if (key === "chaId") value = row.id;
  if (key === "type") value = "character";
  return value;
}

/** Both read paths decode only the projection requested by the caller. */
export function decodeCharacterReadRow<K extends keyof CharacterFields>(
  row: CharacterReadRow,
  keys: readonly K[],
): Pick<CharacterFields, K> {
  const attributes = readAttributeRecord(row.__attributes);
  const full: JsonObject = {};
  for (const key of keys) {
    const value = decodeCharacterField(row, attributes, key);
    if (value !== undefined) full[key] = value;
  }
  return projectRuntimeFields(characterFieldsBase(), full, keys);
}

export interface EncodedCharacterPatch {
  columns: JsonObject;
  relations: Array<
    CharacterRelation & {
      key: string;
      rows: JsonObject[];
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
 * Reuse the legacy relational mapping; only true attribute fields reach
 * `character.attributes`, because NUL-containing values are rejected before
 * the patch is encoded.
 * 레거시 관계 매핑을 재사용합니다. NUL 문자열은 패치 인코딩 전에 거부되므로
 * 참 속성 필드만 `character.attributes`에 도달합니다.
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
  for (const key of Object.keys(patch)) {
    if (key === "chaId" || key === "type") continue;
    const value = objectProperty(patch, key);
    if (value === undefined) continue;
    const column = characterColumnByName(key);
    const relation = characterRelationByName(key);
    if (column) {
      result.columns[column] = jsonColumnValue(value);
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

function jsonColumnValue(value: unknown): JsonValue {
  return jsonValue(encodeJsonValue(value));
}