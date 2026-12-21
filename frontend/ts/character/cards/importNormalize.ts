import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";
import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
import type { CharacterCardV3 } from "@risuai/ccardlib";
import type { CharacterCardV2Risu } from "./types";
import type {
  NormalizedCard,
  NormalizedCardData,
  V3Asset,
} from "./importTypes";
import {
  jsonNumber,
  jsonStringArray,
  jsonText,
  toCharacterBook,
  toCharacterVersion,
  toJsonObject,
  toRisuaiExtensions,
  toV3Assets,
} from "./importParse";

/** Raw import source of a card. 카드의 원본 가져오기 출처입니다. */
export type CardInput =
  | { kind: "json"; json: JsonValue }
  | { kind: "v2"; card: CharacterCardV2Risu }
  | { kind: "v3"; card: CharacterCardV3 };

/**
 * Normalizes any supported card input into the shared import shape.
 * 지원하는 모든 카드 입력을 공유 가져오기 형태로 정규화합니다.
 *
 * @param input - Raw card input. 원본 카드 입력입니다.
 * @returns Normalized card, null for off-spec JSON. 정규화된 카드이며 오프 스펙 JSON이면 null입니다.
 */
export function normalizeCardInput(input: CardInput): NormalizedCard | null {
  if (input.kind === "json") return normalizeJsonCard(input.json);
  if (input.kind === "v2") return normalizeTypedV2Card(input.card);
  return normalizeTypedV3Card(input.card);
}

/**
 * Normalizes raw JSON text into a spec card.
 * 원본 JSON 텍스트를 스펙 카드로 정규화합니다.
 *
 * @param json - Parsed JSON value. 파싱된 JSON 값입니다.
 * @returns Normalized card, null for off-spec JSON. 정규화된 카드이며 오프 스펙 JSON이면 null입니다.
 */
function normalizeJsonCard(json: JsonValue): NormalizedCard | null {
  const obj = toJsonObject(json);
  if (!obj) return null;
  const spec = obj.spec;
  if (spec === "chara_card_v2") {
    return { spec, data: extractJsonCardData(obj.data) };
  }
  if (spec === "chara_card_v3") {
    return { spec, data: extractJsonCardData(obj.data) };
  }
  return null;
}

/**
 * Removes the risuai and depth_prompt keys from a cloned extensions object.
 * 클론된 확장 객체에서 risuai와 depth_prompt 키를 제거합니다.
 *
 * @param extensions - Cloned extensions object. 클론된 확장 객체입니다.
 * @returns Cleaned extensions, undefined when absent. 정리된 확장 객체이며 없으면 undefined입니다.
 */
function cleanExtensions(
  extensions: JsonObject | undefined,
): JsonObject | undefined {
  if (!extensions) return undefined;
  delete extensions["risuai"];
  delete extensions["depth_prompt"];
  return extensions;
}

/**
 * Extracts the normalized data object from raw JSON card data.
 * 원본 JSON 카드 데이터에서 정규화된 데이터 객체를 추출합니다.
 *
 * @param value - Raw card data value. 원본 카드 데이터 값입니다.
 * @returns Normalized card data. 정규화된 카드 데이터입니다.
 */
function extractJsonCardData(value: JsonValue | undefined): NormalizedCardData {
  const data = toJsonObject(value);
  const extensions = toJsonObject(data?.extensions);
  return {
    name: jsonText(data, "name"),
    description: jsonText(data, "description"),
    personality: jsonText(data, "personality"),
    scenario: jsonText(data, "scenario"),
    first_mes: jsonText(data, "first_mes"),
    mes_example: jsonText(data, "mes_example"),
    creator_notes: jsonText(data, "creator_notes"),
    system_prompt: jsonText(data, "system_prompt"),
    post_history_instructions: jsonText(data, "post_history_instructions"),
    alternate_greetings: jsonStringArray(data, "alternate_greetings"),
    tags: jsonStringArray(data, "tags"),
    creator: jsonText(data, "creator"),
    character_version: toCharacterVersion(data?.character_version),
    character_book: toCharacterBook(data?.character_book),
    risuai: toRisuaiExtensions(extensions?.risuai),
    extensions: cleanExtensions(extensions),
    assets: toV3Assets(data?.assets),
    nickname: jsonText(data, "nickname"),
    source: jsonStringArray(data, "source"),
    group_only_greetings: jsonStringArray(data, "group_only_greetings"),
    creation_date: jsonNumber(data, "creation_date"),
    modification_date: jsonNumber(data, "modification_date"),
  };
}

/**
 * Re-parses a typed card extensions object into a JSON object.
 * 타입된 카드 확장 객체를 JSON 객체로 다시 파싱합니다.
 *
 * @param extensions - Typed extensions object. 타입된 확장 객체입니다.
 * @returns JSON object view, undefined when absent. JSON 객체 뷰이며 없으면 undefined입니다.
 */
function typedExtensionsToObject(
  extensions: object | undefined,
): JsonObject | undefined {
  if (!extensions) return undefined;
  return parseJsonObject(extensions) ?? undefined;
}

/**
 * Converts one typed v3 asset entry.
 * 타입된 v3 에셋 엔트리 하나를 변환합니다.
 *
 * @param asset - Typed asset entry. 타입된 에셋 엔트리입니다.
 * @returns Normalized asset. 정규화된 에셋입니다.
 */
function toTypedV3Asset(asset: {
  type: string;
  uri: string;
  name: string;
  ext: string;
}): V3Asset {
  return { type: asset.type, uri: asset.uri, name: asset.name, ext: asset.ext };
}

/**
 * Normalizes a typed v2 card into the shared import shape.
 * 타입된 v2 카드를 공유 가져오기 형태로 정규화합니다.
 *
 * @param card - Typed v2 card. 타입된 v2 카드입니다.
 * @returns Normalized card. 정규화된 카드입니다.
 */
function normalizeTypedV2Card(card: CharacterCardV2Risu): NormalizedCard {
  const extensions = typedExtensionsToObject(card.data.extensions);
  const data = card.data;
  return {
    spec: "chara_card_v2",
    data: {
      name: data.name,
      description: data.description,
      personality: data.personality,
      scenario: data.scenario,
      first_mes: data.first_mes,
      mes_example: data.mes_example,
      creator_notes: data.creator_notes,
      system_prompt: data.system_prompt,
      post_history_instructions: data.post_history_instructions,
      alternate_greetings: data.alternate_greetings,
      tags: data.tags,
      creator: data.creator,
      character_version: data.character_version,
      character_book: data.character_book,
      risuai: extensions ? toRisuaiExtensions(extensions.risuai) : undefined,
      extensions: cleanExtensions(extensions),
    },
  };
}

/**
 * Normalizes a typed v3 card into the shared import shape.
 * 타입된 v3 카드를 공유 가져오기 형태로 정규화합니다.
 *
 * @param card - Typed v3 card. 타입된 v3 카드입니다.
 * @returns Normalized card. 정규화된 카드입니다.
 */
function normalizeTypedV3Card(card: CharacterCardV3): NormalizedCard {
  const extensions = typedExtensionsToObject(card.data.extensions);
  const data = card.data;
  const assets = data.assets;
  return {
    spec: "chara_card_v3",
    data: {
      name: data.name,
      description: data.description,
      personality: data.personality,
      scenario: data.scenario,
      first_mes: data.first_mes,
      mes_example: data.mes_example,
      creator_notes: data.creator_notes,
      system_prompt: data.system_prompt,
      post_history_instructions: data.post_history_instructions,
      alternate_greetings: data.alternate_greetings,
      tags: data.tags,
      creator: data.creator,
      character_version: data.character_version,
      character_book: data.character_book,
      risuai: extensions ? toRisuaiExtensions(extensions.risuai) : undefined,
      extensions: cleanExtensions(extensions),
      assets: assets ? assets.map(toTypedV3Asset) : undefined,
      nickname: data.nickname,
      source: data.source,
      group_only_greetings: data.group_only_greetings,
      creation_date: data.creation_date,
      modification_date: data.modification_date,
    },
  };
}

