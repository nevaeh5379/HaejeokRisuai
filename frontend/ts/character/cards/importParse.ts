import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
import { parseJsonValue } from "@risuai/protocol/jsonValue.ts";
import type {
  charBookExtensions,
  customscript,
  triggerscript,
} from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { charBookEntry, CharacterBook, OldTavernChar } from "./types";
import type { RisuaiExtensions, V3Asset } from "./importTypes";
import { triggerscriptSchema } from "./importTriggerSchema";

/**
 * Parses JSON text, throwing on malformed input like `JSON.parse`.
 * 잘못된 입력에서 `JSON.parse`와 동일하게 예외를 던지며 JSON 텍스트를 파싱합니다.
 *
 * @param text - Raw JSON text. 원본 JSON 텍스트입니다.
 * @returns Parsed JSON value (possibly `null`). 파싱된 JSON 값(`null`일 수 있음)입니다.
 */
export function parseJsonText(text: string): JsonValue {
  const value: unknown = JSON.parse(text);
  return parseJsonValue(value);
}

/**
 * Narrows a JSON value to a plain object, undefined otherwise.
 * JSON 값을 일반 객체로 좁히며 그 외에는 undefined를 반환합니다.
 *
 * @param value - Candidate JSON value. 후보 JSON 값입니다.
 * @returns The object view, or undefined. 객체 뷰 또는 undefined입니다.
 */
export function toJsonObject(
  value: JsonValue | undefined,
): JsonObject | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return value;
}

/**
 * Reads a string field, undefined when missing or not a string.
 * 문자열 필드를 읽으며 없거나 문자열이 아니면 undefined를 반환합니다.
 *
 * @param value - Source object. 소스 객체입니다.
 * @param key - Field key. 필드 키입니다.
 * @returns Field value or undefined. 필드 값 또는 undefined입니다.
 */
export function jsonText(
  value: JsonObject | undefined,
  key: string,
): string | undefined {
  const item = value?.[key];
  return typeof item === "string" ? item : undefined;
}

/**
 * Reads a boolean field, undefined when missing or not a boolean.
 * 불리언 필드를 읽으며 없거나 불리언이 아니면 undefined를 반환합니다.
 *
 * @param value - Source object. 소스 객체입니다.
 * @param key - Field key. 필드 키입니다.
 * @returns Field value or undefined. 필드 값 또는 undefined입니다.
 */
export function jsonBoolean(
  value: JsonObject | undefined,
  key: string,
): boolean | undefined {
  const item = value?.[key];
  return typeof item === "boolean" ? item : undefined;
}

/**
 * Reads a finite number field, undefined otherwise.
 * 유한한 숫자 필드를 읽으며 그 외에는 undefined를 반환합니다.
 *
 * @param value - Source object. 소스 객체입니다.
 * @param key - Field key. 필드 키입니다.
 * @returns Field value or undefined. 필드 값 또는 undefined입니다.
 */
export function jsonNumber(
  value: JsonObject | undefined,
  key: string,
): number | undefined {
  const item = value?.[key];
  if (typeof item !== "number" || !Number.isFinite(item)) return undefined;
  return item;
}

/**
 * Reads a string array field, undefined when malformed.
 * 문자열 배열 필드를 읽으며 잘못된 경우 undefined를 반환합니다.
 *
 * @param value - Source object. 소스 객체입니다.
 * @param key - Field key. 필드 키입니다.
 * @returns String array or undefined. 문자열 배열 또는 undefined입니다.
 */
export function jsonStringArray(
  value: JsonObject | undefined,
  key: string,
): string[] | undefined {
  const item = value?.[key];
  if (!Array.isArray(item)) return undefined;
  const result: string[] = [];
  for (const entry of item) {
    if (typeof entry !== "string") return undefined;
    result.push(entry);
  }
  return result;
}

/**
 * Converts a legacy numeric character version to its string form.
 * 레거시 숫자 캐릭터 버전을 문자열 형태로 변환합니다.
 *
 * @param value - Raw version value. 원본 버전 값입니다.
 * @returns String version, undefined for other values. 문자열 버전 또는 기타 값의 경우 undefined입니다.
 */
export function toCharacterVersion(
  value: JsonValue | undefined,
): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === "string") return value;
  return undefined;
}

/**
 * Reads a `[string, string]` tuple entry from a list field.
 * 목록 필드에서 `[string, string]` 튜플 엔트리를 읽습니다.
 *
 * @param entry - Raw list entry. 원본 목록 엔트리입니다.
 * @returns Tuple or undefined. 튜플 또는 undefined입니다.
 */
function toStringPairEntry(entry: JsonValue): [string, string] | undefined {
  if (!Array.isArray(entry) || entry.length < 2) return undefined;
  const first = entry[0];
  const second = entry[1];
  if (typeof first !== "string" || typeof second !== "string") {
    return undefined;
  }
  return [first, second];
}

/**
 * Reads a `[string, number]` tuple entry from a list field.
 * 목록 필드에서 `[string, number]` 튜플 엔트리를 읽습니다.
 *
 * @param entry - Raw list entry. 원본 목록 엔트리입니다.
 * @returns Tuple or undefined. 튜플 또는 undefined입니다.
 */
function toStringNumberPairEntry(
  entry: JsonValue,
): [string, number] | undefined {
  if (!Array.isArray(entry) || entry.length < 2) return undefined;
  const first = entry[0];
  const second = entry[1];
  if (typeof first !== "string" || typeof second !== "number") {
    return undefined;
  }
  if (!Number.isFinite(second)) return undefined;
  return [first, second];
}

/**
 * Reads the emotion list of a risuai extension.
 * risuai 확장의 감정 목록을 읽습니다.
 *
 * @param value - Source object. 소스 객체입니다.
 * @returns Emotion tuples or undefined. 감정 튜플 목록 또는 undefined입니다.
 */
export function jsonEmotions(
  value: JsonObject | undefined,
): [string, string][] | undefined {
  const item = value?.emotions;
  if (!Array.isArray(item)) return undefined;
  const result: [string, string][] = [];
  for (const entry of item) {
    const parsed = toStringPairEntry(entry);
    if (parsed) result.push(parsed);
  }
  return result;
}

/**
 * Reads the bias list of a risuai extension.
 * risuai 확장의 bias 목록을 읽습니다.
 *
 * @param value - Source object. 소스 객체입니다.
 * @returns Bias tuples or undefined. bias 튜플 목록 또는 undefined입니다.
 */
export function jsonBias(
  value: JsonObject | undefined,
): [string, number][] | undefined {
  const item = value?.bias;
  if (!Array.isArray(item)) return undefined;
  const result: [string, number][] = [];
  for (const entry of item) {
    const parsed = toStringNumberPairEntry(entry);
    if (parsed) result.push(parsed);
  }
  return result;
}

/**
 * Reads the sdData list of a risuai extension.
 * risuai 확장의 sdData 목록을 읽습니다.
 *
 * @param value - Source object. 소스 객체입니다.
 * @returns sdData tuples or undefined. sdData 튜플 목록 또는 undefined입니다.
 */
export function jsonSdData(
  value: JsonObject | undefined,
): [string, string][] | undefined {
  const item = value?.sdData;
  if (!Array.isArray(item)) return undefined;
  const result: [string, string][] = [];
  for (const entry of item) {
    const parsed = toStringPairEntry(entry);
    if (parsed) result.push(parsed);
  }
  return result;
}

/**
 * Reads one additional-asset row, requiring two string cells.
 * 추가 에셋 행 하나를 읽으며 문자열 두 개를 필수로 합니다.
 *
 * @param entry - Raw row entry. 원본 행 엔트리입니다.
 * @returns Row of strings or undefined. 문자열 행 또는 undefined입니다.
 */
function toAssetRow(entry: JsonValue): string[] | undefined {
  if (!Array.isArray(entry) || entry.length < 2) return undefined;
  const first = entry[0];
  const second = entry[1];
  if (typeof first !== "string" || typeof second !== "string") {
    return undefined;
  }
  const row = [first, second];
  const third = entry[2];
  if (typeof third === "string") row.push(third);
  return row;
}

/**
 * Reads the additionalAssets list of a risuai extension.
 * risuai 확장의 additionalAssets 목록을 읽습니다.
 *
 * @param value - Source object. 소스 객체입니다.
 * @returns Asset rows or undefined. 에셋 행 목록 또는 undefined입니다.
 */
export function jsonAdditionalAssets(
  value: JsonObject | undefined,
): string[][] | undefined {
  const item = value?.additionalAssets;
  if (!Array.isArray(item)) return undefined;
  const result: string[][] = [];
  for (const entry of item) {
    const parsed = toAssetRow(entry);
    if (parsed) result.push(parsed);
  }
  return result;
}

/**
 * Reads a string record field, skipping non-string values.
 * 문자열 레코드 필드를 읽으며 문자열이 아닌 값은 건너뜁니다.
 *
 * @param value - Source object. 소스 객체입니다.
 * @param key - Field key. 필드 키입니다.
 * @returns String record or undefined. 문자열 레코드 또는 undefined입니다.
 */
export function jsonRecord(
  value: JsonObject | undefined,
  key: string,
): { [key: string]: string } | undefined {
  const item = value?.[key];
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return undefined;
  }
  const result: { [key: string]: string } = {};
  for (const [entryKey, entryValue] of Object.entries(item)) {
    if (typeof entryValue === "string") result[entryKey] = entryValue;
  }
  return result;
}

/**
 * Reads the viewScreen enum of a risuai extension.
 * risuai 확장의 viewScreen 열거형을 읽습니다.
 *
 * @param value - Source object. 소스 객체입니다.
 * @returns View screen mode or undefined. 뷰 스크린 모드 또는 undefined입니다.
 */
export function jsonViewScreen(
  value: JsonObject | undefined,
): "emotion" | "none" | "imggen" | undefined {
  const item = value?.viewScreen;
  if (item === "emotion" || item === "none" || item === "imggen") {
    return item;
  }
  return undefined;
}

/**
 * Reads the newGenData object of a risuai extension.
 * risuai 확장의 newGenData 객체를 읽습니다.
 *
 * @param value - Source object. 소스 객체입니다.
 * @returns newGenData object or undefined. newGenData 객체 또는 undefined입니다.
 */
export function jsonNewGenData(
  value: JsonObject | undefined,
): character["newGenData"] | undefined {
  const obj = toJsonObject(value?.newGenData);
  if (!obj) return undefined;
  const prompt = jsonText(obj, "prompt");
  const negative = jsonText(obj, "negative");
  const instructions = jsonText(obj, "instructions");
  const emotionInstructions = jsonText(obj, "emotionInstructions");
  if (
    prompt === undefined ||
    negative === undefined ||
    instructions === undefined ||
    emotionInstructions === undefined
  ) {
    return undefined;
  }
  return { prompt, negative, instructions, emotionInstructions };
}

/**
 * Reads the customScripts list of a risuai extension.
 * risuai 확장의 customScripts 목록을 읽습니다.
 *
 * @param value - Source object. 소스 객체입니다.
 * @returns Custom scripts or undefined. 커스텀 스크립트 목록 또는 undefined입니다.
 */
export function jsonCustomScripts(
  value: JsonObject | undefined,
): customscript[] | undefined {
  const item = value?.customScripts;
  if (!Array.isArray(item)) return undefined;
  const result: customscript[] = [];
  for (const entry of item) {
    const obj = toJsonObject(entry);
    if (!obj) continue;
    const comment = jsonText(obj, "comment");
    const input = jsonText(obj, "in");
    const output = jsonText(obj, "out");
    const type = jsonText(obj, "type");
    if (
      comment === undefined ||
      input === undefined ||
      output === undefined ||
      type === undefined
    ) {
      continue;
    }
    result.push({
      comment,
      in: input,
      out: output,
      type,
      flag: jsonText(obj, "flag"),
      ableFlag: jsonBoolean(obj, "ableFlag"),
    });
  }
  return result;
}

/**
 * Reads the triggerscript list of a risuai extension via the schema.
 * 스키마를 통해 risuai 확장의 triggerscript 목록을 읽습니다.
 *
 * @param value - Source object. 소스 객체입니다.
 * @returns Trigger scripts or undefined. 트리거 스크립트 목록 또는 undefined입니다.
 */
export function jsonTriggerscripts(
  value: JsonObject | undefined,
): triggerscript[] | undefined {
  const item = value?.triggerscript;
  if (!Array.isArray(item)) return undefined;
  const result: triggerscript[] = [];
  for (const entry of item) {
    const parsed = triggerscriptSchema.safeParse(entry);
    if (parsed.success) result.push(parsed.data);
  }
  return result;
}

/**
 * Builds the charBookExtensions view of a raw extensions object.
 * 원본 확장 객체의 charBookExtensions 뷰를 생성합니다.
 *
 * @param value - Raw extensions value. 원본 확장 값입니다.
 * @returns Extensions record. 확장 레코드입니다.
 */
function toCharBookExtensions(value: JsonValue | undefined): charBookExtensions {
  const result: charBookExtensions = {};
  const obj = toJsonObject(value);
  if (!obj) return result;
  for (const [key, item] of Object.entries(obj)) {
    result[key] = item;
  }
  return result;
}

/**
 * Narrows a position string to the charbook position union.
 * position 문자열을 캐릭터북 position 유니온으로 좁힙니다.
 *
 * @param value - Raw position text. 원본 position 텍스트입니다.
 * @returns Position value or undefined. position 값 또는 undefined입니다.
 */
function toCharBookPosition(
  value: string | undefined,
): charBookEntry["position"] {
  if (value === "before_char" || value === "after_char") return value;
  return undefined;
}

/**
 * Narrows one raw charbook entry, undefined when required fields are missing.
 * 필수 필드가 없으면 undefined를 반환하며 원본 캐릭터북 엔트리 하나를 좁힙니다.
 *
 * @param value - Raw entry. 원본 엔트리입니다.
 * @returns Charbook entry or undefined. 캐릭터북 엔트리 또는 undefined입니다.
 */
function toCharBookEntry(value: JsonValue): charBookEntry | undefined {
  const obj = toJsonObject(value);
  if (!obj) return undefined;
  const keys = jsonStringArray(obj, "keys");
  const content = jsonText(obj, "content");
  const enabled = jsonBoolean(obj, "enabled");
  const insertionOrder = jsonNumber(obj, "insertion_order");
  if (
    keys === undefined ||
    content === undefined ||
    enabled === undefined ||
    insertionOrder === undefined
  ) {
    return undefined;
  }
  return {
    keys,
    content,
    extensions: toCharBookExtensions(obj.extensions),
    enabled,
    insertion_order: insertionOrder,
    name: jsonText(obj, "name"),
    priority: jsonNumber(obj, "priority"),
    id: jsonNumber(obj, "id"),
    comment: jsonText(obj, "comment"),
    selective: jsonBoolean(obj, "selective"),
    secondary_keys: jsonStringArray(obj, "secondary_keys"),
    constant: jsonBoolean(obj, "constant"),
    position: toCharBookPosition(jsonText(obj, "position")),
    case_sensitive: jsonBoolean(obj, "case_sensitive"),
    use_regex: jsonBoolean(obj, "use_regex"),
    mode: jsonText(obj, "mode"),
    folder: jsonText(obj, "folder"),
  };
}

/**
 * Narrows a raw character book, undefined when the entries list is missing.
 * entries 목록이 없으면 undefined를 반환하며 원본 캐릭터북을 좁힙니다.
 *
 * @param value - Raw character book. 원본 캐릭터북입니다.
 * @returns Character book or undefined. 캐릭터북 또는 undefined입니다.
 */
export function toCharacterBook(
  value: JsonValue | undefined,
): CharacterBook | undefined {
  const obj = toJsonObject(value);
  if (!obj) return undefined;
  const entriesValue = obj.entries;
  if (!Array.isArray(entriesValue)) return undefined;
  const entries: charBookEntry[] = [];
  for (const entry of entriesValue) {
    const parsed = toCharBookEntry(entry);
    if (parsed) entries.push(parsed);
  }
  return {
    name: jsonText(obj, "name"),
    description: jsonText(obj, "description"),
    scan_depth: jsonNumber(obj, "scan_depth"),
    token_budget: jsonNumber(obj, "token_budget"),
    recursive_scanning: jsonBoolean(obj, "recursive_scanning"),
    extensions: toCharBookExtensions(obj.extensions),
    entries,
  };
}

/**
 * Narrows raw v3 assets, requiring a uri string per entry.
 * 각 엔트리별로 uri 문자열을 필수로 하며 원본 v3 에셋을 좁힙니다.
 *
 * @param value - Raw assets value. 원본 에셋 값입니다.
 * @returns Asset list or undefined. 에셋 목록 또는 undefined입니다.
 */
export function toV3Assets(value: JsonValue | undefined): V3Asset[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: V3Asset[] = [];
  for (const entry of value) {
    const obj = toJsonObject(entry);
    if (!obj) continue;
    const uri = jsonText(obj, "uri");
    if (uri === undefined) continue;
    result.push({
      type: jsonText(obj, "type"),
      uri,
      name: jsonText(obj, "name"),
      ext: jsonText(obj, "ext"),
    });
  }
  return result;
}

/**
 * Narrows the risuai extension object into its typed view.
 * risuai 확장 객체를 타입 표현으로 좁힙니다.
 *
 * @param value - Raw risuai value. 원본 risuai 값입니다.
 * @returns Typed risuai view or undefined. 타입 표현 risuai 뷰 또는 undefined입니다.
 */
export function toRisuaiExtensions(
  value: JsonValue | undefined,
): RisuaiExtensions | undefined {
  const obj = toJsonObject(value);
  if (!obj) return undefined;
  return {
    emotions: jsonEmotions(obj),
    bias: jsonBias(obj),
    viewScreen: jsonViewScreen(obj),
    customScripts: jsonCustomScripts(obj),
    utilityBot: jsonBoolean(obj, "utilityBot"),
    sdData: jsonSdData(obj),
    additionalAssets: jsonAdditionalAssets(obj),
    backgroundHTML: jsonText(obj, "backgroundHTML"),
    license: jsonText(obj, "license"),
    triggerscript: jsonTriggerscripts(obj),
    private: jsonBoolean(obj, "private"),
    additionalText: jsonText(obj, "additionalText"),
    largePortrait: jsonBoolean(obj, "largePortrait"),
    lorePlus: jsonBoolean(obj, "lorePlus"),
    inlayViewScreen: jsonBoolean(obj, "inlayViewScreen"),
    newGenData: jsonNewGenData(obj),
    vits: jsonRecord(obj, "vits"),
    lowLevelAccess: jsonBoolean(obj, "lowLevelAccess"),
    source: jsonStringArray(obj, "source"),
    defaultVariables: jsonText(obj, "defaultVariables"),
    prebuiltAssetCommand: jsonBoolean(obj, "prebuiltAssetCommand"),
    prebuiltAssetExclude: jsonStringArray(obj, "prebuiltAssetExclude"),
    prebuiltAssetStyle: jsonText(obj, "prebuiltAssetStyle"),
    toggles: jsonText(obj, "toggles"),
    moduleNamespace: jsonText(obj, "moduleNamespace"),
    hideChatIcon: jsonBoolean(obj, "hideChatIcon"),
    onboarding: obj.onboarding,
  };
}

/**
 * Builds the legacy off-spec card view with empty-string defaults.
 * 빈 문자열 기본값으로 레거시 오프 스펙 카드 뷰를 생성합니다.
 *
 * @param value - Raw JSON value. 원본 JSON 값입니다.
 * @returns Legacy card view. 레거시 카드 뷰입니다.
 */
export function toLegacyCard(value: JsonValue | undefined): OldTavernChar {
  const obj = toJsonObject(value);
  return {
    avatar: "none",
    chat: jsonText(obj, "chat") ?? "",
    create_date: jsonText(obj, "create_date") ?? "",
    description: jsonText(obj, "description") ?? "",
    first_mes: jsonText(obj, "first_mes") ?? "",
    mes_example: jsonText(obj, "mes_example") ?? "",
    name: jsonText(obj, "name") ?? "",
    personality: jsonText(obj, "personality") ?? "",
    scenario: jsonText(obj, "scenario") ?? "",
    talkativeness: "0.5",
  };
}

/**
 * Checks the legacy card gate fields of a raw JSON value.
 * 원본 JSON 값의 레거시 카드 게이트 필드를 확인합니다.
 *
 * @param value - Raw JSON value. 원본 JSON 값입니다.
 * @returns True when legacy gate fields are present. 레거시 게이트 필드가 있으면 true입니다.
 */
export function hasLegacyCardFields(value: JsonValue | undefined): boolean {
  const obj = toJsonObject(value);
  if (!obj) return false;
  return Boolean(
    (obj.char_name || obj.name) &&
      (obj.char_persona || obj.description) &&
      (obj.char_greeting || obj.first_mes),
  );
}