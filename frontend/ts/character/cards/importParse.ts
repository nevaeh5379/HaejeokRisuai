import { z } from "zod";
import {
  nullishField,
  rawCardSchema,
  type CardExtensions,
  type RawCardExtensions,
  type RawCardObject,
  type RawCharacterBook,
  type RawCharBookEntry,
} from "./importTypes";
import type { charBookExtensions } from "@risuai/protocol/domain/database.ts";
import type {
  charBookEntry,
  CharacterBook,
  OldTavernChar,
  RccCardMetaData,
} from "./types";

/**
 * Parses card JSON text into a validated raw card object, throwing on malformed input.
 * 잘못된 입력에서 예외를 던지며 카드 JSON 텍스트를 검증된 원본 카드 객체로 파싱한다.
 *
 * @param text - Raw card JSON text. 원본 카드 JSON 텍스트.
 * @returns Validated raw card object. 검증된 원본 카드 객체.
 */
export function parseJsonText(text: string): RawCardObject {
  const value: unknown = JSON.parse(text);
  return rawCardSchema.parse(value);
}

/** Zod schema for the RCC card metadata chunk. RCC 카드 메타데이터 청크의 Zod 스키마. */
const rccCardMetaDataSchema = z.strictObject({
  usePassword: nullishField(z.boolean()),
});

/**
 * Parses the RCC card metadata JSON text.
 * RCC 카드 메타데이터 JSON 텍스트를 파싱한다.
 *
 * @param text - Metadata JSON text. 메타데이터 JSON 텍스트.
 * @returns Parsed RCC metadata. 파싱된 RCC 메타데이터.
 */
export function parseRccCardMetadata(text: string): RccCardMetaData {
  const value: unknown = JSON.parse(text);
  return rccCardMetaDataSchema.parse(value);
}

/**
 * Builds the cleaned character extension fields, removing the `risuai` payload.
 * `risuai` 페이로드를 제거한 정리된 캐릭터 확장 필드를 생성한다.
 *
 * @param raw - Raw card extensions. 원본 카드 확장.
 * @returns Cleaned extensions, undefined when absent. 정리된 확장, 없으면 undefined.
 */
export function cleanCardExtensions(
  raw: RawCardExtensions | undefined,
): CardExtensions | undefined {
  if (!raw) return undefined;
  return {
    moduleSubModel: raw.moduleSubModel,
    moduleSubModelRequestRules: raw.moduleSubModelRequestRules,
    moduleNoneImage: raw.moduleNoneImage,
    pngExif: raw.pngExif,
    risuRealmImportId: raw.risuRealmImportId,
  };
}

/**
 * Narrows one raw character book entry, undefined when required fields are missing.
 * 필수 필드가 없으면 undefined를 반환하며 원본 캐릭터북 엔트리 하나를 좁힌다.
 *
 * @param raw - Raw entry. 원본 엔트리.
 * @returns Charbook entry or undefined. 캐릭터북 엔트리 또는 undefined.
 */
function toCharBookEntry(raw: RawCharBookEntry): charBookEntry | undefined {
  if (
    raw.keys === undefined ||
    raw.content === undefined ||
    raw.enabled === undefined ||
    raw.insertion_order === undefined
  ) {
    return undefined;
  }
  const extensions: charBookExtensions = raw.extensions ?? {};
  return {
    keys: raw.keys,
    content: raw.content,
    extensions,
    enabled: raw.enabled,
    insertion_order: raw.insertion_order,
    name: raw.name,
    priority: raw.priority,
    id: raw.id,
    comment: raw.comment,
    selective: raw.selective,
    secondary_keys: raw.secondary_keys,
    constant: raw.constant,
    position: raw.position,
    case_sensitive: raw.case_sensitive,
    use_regex: raw.use_regex,
    mode: raw.mode,
    folder: raw.folder,
  };
}

/**
 * Converts a raw character book into the shared character book shape.
 * 원본 캐릭터북을 공유 캐릭터북 형태로 변환한다.
 *
 * @param value - Raw character book. 원본 캐릭터북.
 * @returns Character book or undefined when entries are missing. 엔트리가 없으면 undefined인 캐릭터북.
 */
export function toCharacterBook(
  value: RawCharacterBook | undefined,
): CharacterBook | undefined {
  if (!value || !value.entries) return undefined;
  const entries: charBookEntry[] = [];
  for (const entry of value.entries) {
    const parsed = toCharBookEntry(entry);
    if (parsed) entries.push(parsed);
  }
  return {
    name: value.name,
    description: value.description,
    scan_depth: value.scan_depth,
    token_budget: value.token_budget,
    recursive_scanning: value.recursive_scanning,
    extensions: value.extensions ?? {},
    entries,
  };
}

/**
 * Builds the legacy off-spec card view with empty-string defaults.
 * 빈 문자열 기본값으로 레거시 오프 스펙 카드 뷰를 생성한다.
 *
 * @param value - Raw card JSON object. 원본 카드 JSON 객체.
 * @returns Legacy card view. 레거시 카드 뷰.
 */
export function toLegacyCard(value: RawCardObject): OldTavernChar {
  return {
    avatar: "none",
    chat: value.chat ?? "",
    create_date: value.create_date ?? "",
    description: value.description ?? "",
    first_mes: value.first_mes ?? "",
    mes_example: value.mes_example ?? "",
    name: value.name ?? "",
    personality: value.personality ?? "",
    scenario: value.scenario ?? "",
    talkativeness: "0.5",
  };
}

/**
 * Checks the legacy card gate fields of a raw card object.
 * 원본 카드 객체의 레거시 카드 게이트 필드를 확인한다.
 *
 * @param value - Raw card JSON object. 원본 카드 JSON 객체.
 * @returns True when legacy gate fields are present. 레거시 게이트 필드가 있으면 true.
 */
export function hasLegacyCardFields(value: RawCardObject): boolean {
  return Boolean(
    (value.char_name || value.name) &&
      (value.char_persona || value.description) &&
      (value.char_greeting || value.first_mes),
  );
}
