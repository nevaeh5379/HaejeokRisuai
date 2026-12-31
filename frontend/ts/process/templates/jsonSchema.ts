import { z } from "zod";
import type { CharacterRuntimeFields } from "../../character/characterParseFields";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { risuChatParser } from "src/ts/parser/parser.svelte";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";

import { jsonOutputTrimmer } from "src/ts/util/util";

export type JSONSchemaParserContext = {
  chara?: CharacterRuntimeFields;
  chatTarget?: ChatExecutionTarget;
};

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

const jsonSchemaPrimitiveSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
]);
type JsonSchemaPrimitive = z.infer<typeof jsonSchemaPrimitiveSchema>;

/**
 * Concrete JSON Schema document node produced or parsed by `jsonSchema.ts`.
 * `jsonSchema.ts`가 생성하거나 파싱하는 구체 JSON 스키마 문서 노드.
 */
export interface JsonSchemaDocument {
  $schema?: string;
  type?: string | string[];
  title?: string;
  description?: string;
  properties?: { [key: string]: JsonSchemaDocument };
  required?: string[];
  additionalProperties?: boolean | JsonSchemaDocument;
  items?: JsonSchemaDocument;
  enum?: JsonSchemaPrimitive[];
  const?: JsonSchemaPrimitive;
  anyOf?: JsonSchemaDocument[];
  oneOf?: JsonSchemaDocument[];
  allOf?: JsonSchemaDocument[];
  format?: string;
  nullable?: boolean;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minProperties?: number;
  maxProperties?: number;
  default?: JsonSchemaPrimitive;
}

const jsonSchemaDocumentSchema: z.ZodType<JsonSchemaDocument> = z.lazy(() =>
  z.strictObject({
    $schema: z.string().optional(),
    type: z.union([z.string(), z.array(z.string())]).optional(),
    title: z.string().optional(),
    description: z.string().optional(),
    properties: z.record(z.string(), jsonSchemaDocumentSchema).optional(),
    required: z.array(z.string()).optional(),
    additionalProperties: z
      .union([z.boolean(), jsonSchemaDocumentSchema])
      .optional(),
    items: jsonSchemaDocumentSchema.optional(),
    enum: z.array(jsonSchemaPrimitiveSchema).optional(),
    const: jsonSchemaPrimitiveSchema.optional(),
    anyOf: z.array(jsonSchemaDocumentSchema).optional(),
    oneOf: z.array(jsonSchemaDocumentSchema).optional(),
    allOf: z.array(jsonSchemaDocumentSchema).optional(),
    format: z.string().optional(),
    nullable: z.boolean().optional(),
    minimum: z.number().optional(),
    maximum: z.number().optional(),
    minLength: z.number().optional(),
    maxLength: z.number().optional(),
    minProperties: z.number().optional(),
    maxProperties: z.number().optional(),
    default: jsonSchemaPrimitiveSchema.optional(),
  }),
);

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
    strings.push(
      z
        .string()
        .parse(
          JSON.parse(
            text.replace(/\uE9b4a/gu, '\\"').replace(/\uE9b4b/gu, "\\'"),
          ),
        ),
    );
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
): JsonSchemaDocument {
  if (!int.startsWith("interface ") && !int.startsWith("export interface ")) {
    return jsonSchemaDocumentSchema.parse(JSON.parse(int));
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
): Promise<{ name: string; strict: boolean; schema: JsonSchemaDocument }> {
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

function stripExcludedSubSchemas(
  target: JsonSchemaDocument,
  excludeSet: ReadonlySet<string>,
): void {
  if (target.properties) {
    const nextProps: { [key: string]: JsonSchemaDocument } = {};
    for (const [propKey, propSchema] of Object.entries(target.properties)) {
      nextProps[propKey] = stripExcludedSchemaKeys(propSchema, excludeSet);
    }
    target.properties = nextProps;
  }
  if (target.items) {
    target.items = stripExcludedSchemaKeys(target.items, excludeSet);
  }
  if (
    target.additionalProperties &&
    typeof target.additionalProperties === "object"
  ) {
    target.additionalProperties = stripExcludedSchemaKeys(
      target.additionalProperties,
      excludeSet,
    );
  }
}

function stripExcludedSchemaCombinators(
  target: JsonSchemaDocument,
  excludeSet: ReadonlySet<string>,
): void {
  if (target.anyOf) {
    target.anyOf = target.anyOf.map((item) =>
      stripExcludedSchemaKeys(item, excludeSet),
    );
  }
  if (target.oneOf) {
    target.oneOf = target.oneOf.map((item) =>
      stripExcludedSchemaKeys(item, excludeSet),
    );
  }
  if (target.allOf) {
    target.allOf = target.allOf.map((item) =>
      stripExcludedSchemaKeys(item, excludeSet),
    );
  }
}

/**
 * Recursively strips excluded schema keywords from a JSON Schema document.
 * JSON 스키마 문서에서 제외 대상 키워드를 재귀적으로 제거함.
 */
function stripExcludedSchemaKeys(
  schema: JsonSchemaDocument,
  excludeSet: ReadonlySet<string>,
): JsonSchemaDocument {
  const next: JsonSchemaDocument = { ...schema };
  if (excludeSet.has("$schema")) delete next.$schema;
  if (excludeSet.has("additionalProperties")) delete next.additionalProperties;
  if (excludeSet.has("title")) delete next.title;
  if (excludeSet.has("description")) delete next.description;
  stripExcludedSubSchemas(next, excludeSet);
  stripExcludedSchemaCombinators(next, excludeSet);
  return next;
}

export async function getGeneralJSONSchema(
  schema?: string,
  excludes: string[] = [],
  context: JSONSchemaParserContext = {},
): Promise<JsonSchemaDocument> {
  const schemaText =
    schema ??
    (await readActivePresetValues(["jsonSchema"]))?.jsonSchema ??
    "";
  const parsed = convertInterfaceToSchema(schemaText, context);
  if (excludes.length === 0) return parsed;
  return stripExcludedSchemaKeys(parsed, new Set(excludes));
}

type ExtractJsonValue =
  | string
  | number
  | boolean
  | null
  | ExtractJsonValue[]
  | { [key: string]: ExtractJsonValue };

const extractJsonValueSchema: z.ZodType<ExtractJsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(extractJsonValueSchema),
    z.record(z.string(), extractJsonValueSchema),
  ]),
);

function readJsonSegment(
  value: ExtractJsonValue,
  segment: string,
): ExtractJsonValue | undefined {
  if (Array.isArray(value)) {
    const index = Number(segment);
    if (!Number.isInteger(index) || index < 0 || index >= value.length) {
      return undefined;
    }
    return value[index];
  }
  if (typeof value === "object" && value !== null && Object.hasOwn(value, segment)) {
    return value[segment];
  }
  return undefined;
}

function traverseJsonSegments(
  parsed: ExtractJsonValue,
  format: string,
): string {
  const segments = format.split(".");
  let current: ExtractJsonValue | undefined = parsed;
  for (const segment of segments) {
    if (current === undefined || current === null) return "";
    current = readJsonSegment(current, segment);
  }
  if (current === undefined || current === null) return "";
  return typeof current === "object" ? JSON.stringify(current) : String(current);
}

export function extractJSON(
  data: string,
  format: string,
  context: JSONSchemaParserContext = {},
): string {
  try {
    const parsedFormat = risuChatParser(format, {
      chara: context.chara,
      chatTarget: context.chatTarget,
    });
    const trimmed = data.trim();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return data;
    const parsed = extractJsonValueSchema.safeParse(
      JSON.parse(jsonOutputTrimmer(trimmed)),
    );
    if (!parsed.success) return data;
    return traverseJsonSegments(parsed.data, parsedFormat);
  } catch {
    return data;
  }
}
