import type { CharacterCardV3 } from "@risuai/ccardlib";
import type { CharacterCardV2Risu } from "./types";
import type {
  NormalizedCard,
  NormalizedCardData,
  RawCardData,
  RawCardObject,
  RawCardExtensions,
  V3Asset,
} from "./importTypes";
import { rawCardExtensionsSchema } from "./importTypes";
import { cleanCardExtensions, toCharacterBook } from "./importParse";

/** Empty card data used when a card omits its data object. 카드가 데이터 객체를 생략할 때 사용하는 빈 카드 데이터. */
const EMPTY_RAW_CARD_DATA: RawCardData = {};

/** Raw import source of a card. 카드의 원본 가져오기 출처. */
export type CardInput =
  | { kind: "json"; json: RawCardObject }
  | { kind: "v2"; card: CharacterCardV2Risu }
  | { kind: "v3"; card: CharacterCardV3 };

/**
 * Normalizes any supported card input into the shared import shape.
 * 지원하는 모든 카드 입력을 공유 가져오기 형태로 정규화한다.
 *
 * @param input - Raw card input. 원본 카드 입력.
 * @returns Normalized card, null for off-spec JSON. 정규화된 카드, 오프 스펙 JSON이면 null.
 */
export function normalizeCardInput(input: CardInput): NormalizedCard | null {
  if (input.kind === "json") return normalizeJsonCard(input.json);
  if (input.kind === "v2") return normalizeTypedV2Card(input.card);
  return normalizeTypedV3Card(input.card);
}

/**
 * Normalizes a spec card JSON object into the shared import shape.
 * 스펙 카드 JSON 객체를 공유 가져오기 형태로 정규화한다.
 *
 * @param json - Validated raw card object. 검증된 원본 카드 객체.
 * @returns Normalized card, null for off-spec JSON. 정규화된 카드, 오프 스펙 JSON이면 null.
 */
function normalizeJsonCard(json: RawCardObject): NormalizedCard | null {
  const data = json.data ?? EMPTY_RAW_CARD_DATA;
  if (json.spec === "chara_card_v2") {
    return { spec: "chara_card_v2", data: extractJsonCardData(data) };
  }
  if (json.spec === "chara_card_v3") {
    return { spec: "chara_card_v3", data: extractJsonCardData(data) };
  }
  return null;
}

/**
 * Extracts the normalized data object from raw card data.
 * 원본 카드 데이터에서 정규화된 데이터 객체를 추출한다.
 *
 * @param data - Raw card data object. 원본 카드 데이터 객체.
 * @returns Normalized card data. 정규화된 카드 데이터.
 */
function extractJsonCardData(data: RawCardData): NormalizedCardData {
  const extensions = data.extensions;
  return {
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
    character_book: toCharacterBook(data.character_book),
    risuai: extensions?.risuai,
    extensions: cleanCardExtensions(extensions),
    assets: data.assets,
    nickname: data.nickname,
    source: data.source,
    group_only_greetings: data.group_only_greetings,
    creation_date: data.creation_date,
    modification_date: data.modification_date,
  };
}

/**
 * Converts one typed v3 asset entry.
 * 타입된 v3 에셋 엔트리 하나를 변환한다.
 *
 * @param asset - Typed asset entry. 타입된 에셋 엔트리.
 * @returns Normalized asset. 정규화된 에셋.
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
 * Normalizes the typed extensions of a card through the boundary schema.
 * 경계 스키마를 통해 타입된 카드 확장을 정규화한다.
 *
 * @param value - Typed card extensions object. 타입된 카드 확장 객체.
 * @returns Parsed raw card extensions. 파싱된 원본 카드 확장.
 */
function parseTypedExtensions(value: object): RawCardExtensions {
  return rawCardExtensionsSchema.parse(value);
}

/**
 * Normalizes a typed v2 card into the shared import shape.
 * 타입된 v2 카드를 공유 가져오기 형태로 정규화한다.
 *
 * @param card - Typed v2 card. 타입된 v2 카드.
 * @returns Normalized card. 정규화된 카드.
 */
function normalizeTypedV2Card(card: CharacterCardV2Risu): NormalizedCard {
  const extensions = parseTypedExtensions(card.data.extensions);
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
      risuai: extensions.risuai,
      extensions: cleanCardExtensions(extensions),
    },
  };
}

/**
 * Normalizes a typed v3 card into the shared import shape.
 * 타입된 v3 카드를 공유 가져오기 형태로 정규화한다.
 *
 * @param card - Typed v3 card. 타입된 v3 카드.
 * @returns Normalized card. 정규화된 카드.
 */
function normalizeTypedV3Card(card: CharacterCardV3): NormalizedCard {
  const extensions = parseTypedExtensions(card.data.extensions);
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
      risuai: extensions.risuai,
      extensions: cleanCardExtensions(extensions),
      assets: assets ? assets.map(toTypedV3Asset) : undefined,
      nickname: data.nickname,
      source: data.source,
      group_only_greetings: data.group_only_greetings,
      creation_date: data.creation_date,
      modification_date: data.modification_date,
    },
  };
}
