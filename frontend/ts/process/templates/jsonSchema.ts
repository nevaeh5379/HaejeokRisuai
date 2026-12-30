import type { CharacterRuntimeFields } from "../../character/characterParseFields";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { risuChatParser } from "src/ts/parser/parser.svelte";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import type { JsonValue } from "@risuai/protocol/json.ts";
import { z } from "zod";

import { jsonOutputTrimmer } from "src/ts/util/util";

export type JSONSchemaParserContext = {
  chara?: CharacterRuntimeFields;
  chatTarget?: ChatExecutionTarget;
};

const jsonValueSchema = z.json();

async function readActivePresetValues<K extends keyof PresetFields>(
  keys: readonly [K, ...K[]],
): Promise<(Pick<PresetFields, K> & { id: string }) | null> {
  const sql = await getSqlStorage();
  const active = await sql.preset.active.get();
  if (active) {
    const fields = await active.get(...keys);
    return { ...fields, id: active.id };
  }
  const first = await sql.preset.list({ offset: 0, limit: 1 });
  if (first.length === 0) return null;
  const fields = await sql.preset.read(first[0].id, ...keys);
  return { ...fields, id: first[0].id };
}

type SchemaProp = {
  type: "array" | "string" | "number" | "boolean";
  items?: SchemaProp;
  enum?: string[];
  const?: string;
};

function normalizeInterfaceLine(content: string): {
  text: string;
  placeHolders: string[];
} {
  const placeHolders: string[] = [];

  const replaced = content
    .replace(/\\"/gu, "\uE9b4a")
    .replace(/\\'/gu, "\uE9b4b")
    .replace(/"(.+?)"/gu, function (match) {
      placeHolders.push(match);
      return `\uE9b4d${placeHolders.length - 1}`;
    })
    .replace(/'(.+?)'/gu, function (match, p1: string) {
      placeHolders.push(`"${p1}"`);
      return `\uE9b4d${placeHolders.length - 1}`;
    })
    .split("//")[0]
    .trim() //remove comments
    .replace(/((number)|(string)|(boolean))\[\]/gu, "Array<$1>");

  const trimmed =
    replaced.endsWith(",") || replaced.endsWith(";")
      ? replaced.slice(0, -1)
      : replaced;

  return { text: trimmed, placeHolders };
}

function parsePlaceholderEnums(
  typeData: string,
  placeHolders: string[],
): string[] {
  const strings: string[] = [];
  for (const t of typeData.split("|")) {
    if (!t.startsWith("\uE9b4d")) throw new Error("Unsupported Type Detected");

    const textIndex = t.replace("\uE9b4d", "");
    const text = placeHolders[parseInt(textIndex)];
    const parsedValue: unknown = JSON.parse(
      text.replace(/\uE9b4a/gu, '\\"').replace(/\uE9b4b/gu, "\\'"),
    );
    strings.push(z.string().parse(parsedValue));
  }
  return strings;
}

function buildSchemaProp(
  typeData: string,
  placeHolders: string[],
): SchemaProp {
  if (typeData === "string" || typeData === "number" || typeData === "boolean") {
    return { type: typeData };
  }
  if (typeData === "Array<string>") {
    return { type: "array", items: { type: "string" } };
  }
  if (typeData === "Array<number>") {
    return { type: "array", items: { type: "number" } };
  }
  if (typeData === "Array<boolean>") {
    return { type: "array", items: { type: "boolean" } };
  }
  const strings = parsePlaceholderEnums(typeData, placeHolders);
  if (strings.length === 1) {
    return {
      type: "string",
      const: strings[0],
    };
  }
  return {
    type: "string",
    enum: strings,
  };
}

function parseInterfaceLine(content: string): {
  property: string;
  prop: SchemaProp;
} {
  const { text, placeHolders } = normalizeInterfaceLine(content);
  const spData = text.replace(/ /g, "").split(":");

  if (spData.length !== 2) throw new Error("SyntaxError Found");

  const [property, typeData] = spData;

  return { property, prop: buildSchemaProp(typeData, placeHolders) };
}

export function convertInterfaceToSchema(
  int: string,
  context: JSONSchemaParserContext = {},
): JsonValue {
  if (!int.startsWith("interface ") && !int.startsWith("export interface ")) {
    const parsedValue: unknown = JSON.parse(int);
    return jsonValueSchema.parse(parsedValue);
  }

  const source = risuChatParser(int, {
    chara: context.chara,
    chatTarget: context.chatTarget,
  });

  const lines = source.split("\n");
  const properties: { [key: string]: SchemaProp } = {};
  const required: string[] = [];
  for (let i = 1; i < lines.length; i++) {
    const content = lines[i].trim();
    if (content === "{") continue;
    if (content === "}") continue;
    if (content === "") continue;

    const { property, prop } = parseInterfaceLine(content);
    properties[property] = prop;
    required.push(property);
  }
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    additionalProperties: false,
    properties,
    required,
  };
}

export async function getOpenAIJSONSchema(
  schema?: string,
  context: JSONSchemaParserContext = {},
) {
  const presetFields = await readActivePresetValues([
    "strictJsonSchema",
    "jsonSchema",
  ]);
  return {
    name: "format",
    strict: presetFields?.strictJsonSchema ?? true,
    schema: convertInterfaceToSchema(
      schema ?? presetFields?.jsonSchema ?? "",
      context,
    ),
  };
}

/** Removes excluded top-level keys recursively from a JSON value. */
function processExcludedJson(
  data: JsonValue,
  excludeSet: Set<string> | null,
): JsonValue {
  if (!data || typeof data !== "object") return data;
  if (Array.isArray(data)) {
    return data.map((item) => processExcludedJson(item, excludeSet));
  }
  const result: { [key: string]: JsonValue } = {};
  for (const [key, value] of Object.entries(data)) {
    if (excludeSet?.has(key)) continue;
    result[key] = processExcludedJson(value, excludeSet);
  }
  return result;
}

export async function getGeneralJSONSchema(
  schema?: string,
  excludes: string[] = [],
  context: JSONSchemaParserContext = {},
) {
  const excludeSet = excludes.length > 0 ? new Set(excludes) : null;

  const schemaText =
    schema ??
    (await readActivePresetValues(["jsonSchema"]))?.jsonSchema ??
    "";
  const d = convertInterfaceToSchema(schemaText, context);
  return processExcludedJson(d, excludeSet);
}

/**
 * Gemini orders object properties alphabetically unless `propertyOrdering` is given.
 * Preserves the written property order recursively across a JSON schema object.
 *
 * Gemini는 `propertyOrdering`이 없으면 객체 속성을 알파벳순으로 정렬함.
 * JSON 스키마 객체 전반에 걸쳐 작성된 속성 순서를 재귀적으로 유지함.
 */
export function addPropertyOrdering(schema: JsonValue): JsonValue {
  if (Array.isArray(schema)) {
    return schema.map(addPropertyOrdering);
  }
  if (schema && typeof schema === "object") {
    const result: Record<string, JsonValue> = {};
    const properties = schema.properties;
    for (const [key, value] of Object.entries(schema)) {
      if (key === "properties" && value && typeof value === "object" && !Array.isArray(value)) {
        const nextProps: Record<string, JsonValue> = {};
        for (const [propKey, propVal] of Object.entries(value)) {
          nextProps[propKey] = addPropertyOrdering(propVal);
        }
        result[key] = nextProps;
      } else if (key !== "propertyOrdering") {
        result[key] = addPropertyOrdering(value);
      } else {
        result[key] = value;
      }
    }
    if (
      properties &&
      typeof properties === "object" &&
      !Array.isArray(properties) &&
      !Array.isArray(result.propertyOrdering)
    ) {
      result.propertyOrdering = Object.keys(properties);
    }
    return result;
  }
  return schema;
}

function readJsonSegment(
  value: JsonValue,
  segment: string,
): JsonValue | undefined {
  if (Array.isArray(value)) {
    const index = Number(segment);
    if (!Number.isInteger(index) || index < 0 || index >= value.length) {
      return undefined;
    }
    return value[index];
  }
  if (typeof value === "object" && value !== null) return value[segment];
  return undefined;
}

function traverseJsonSegments(parsed: JsonValue, format: string): string {
  const segments = format.split(".");
  let current: JsonValue | undefined = parsed;
  for (const segment of segments) {
    if (current === undefined || current === null) return "";
    current = readJsonSegment(current, segment);
  }
  return current !== undefined && current !== null ? `${current}` : "";
}

function extractFromParsedSource(data: unknown, format: string): string {
  if (typeof data === "string") {
    const trimmed = data.trim();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return data;
    const parsedSource: unknown = JSON.parse(jsonOutputTrimmer(trimmed));
    const value = jsonValueSchema.parse(parsedSource);
    return traverseJsonSegments(value, format);
  }
  const parsed = jsonValueSchema.safeParse(data);
  if (!parsed.success) return "";
  if (parsed.data === null) return "";
  return traverseJsonSegments(parsed.data, format);
}

export function extractJSON(
  data: unknown,
  format: string,
  context: JSONSchemaParserContext = {},
): string {
  try {
    const parsedFormat = risuChatParser(format, {
      chara: context.chara,
      chatTarget: context.chatTarget,
    });
    return extractFromParsedSource(data, parsedFormat);
  } catch {
    return typeof data === "string" ? data : "";
  }
}
