import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { risuChatParser } from "src/ts/parser/parser.svelte";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { groupChat } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";

import { jsonOutputTrimmer } from "src/ts/util/util";

export type JSONSchemaParserContext = {
  chara?: CharacterFields | character | groupChat;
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

export function convertInterfaceToSchema(
  int: string,
  context: JSONSchemaParserContext = {},
) {
  if (!int.startsWith("interface ") && !int.startsWith("export interface ")) {
    return JSON.parse(int);
  }

  int = risuChatParser(int, {
    chara: context.chara,
    chatTarget: context.chatTarget,
  });

  type SchemaProp = {
    type: "array" | "string" | "number" | "boolean";
    items?: SchemaProp;
    enum?: string[];
    const?: string;
  };

  const lines = int.split("\n");
  const schema = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    additionalProperties: false,
    properties: {} as { [key: string]: SchemaProp },
    required: [] as string[],
  };
  for (let i = 1; i < lines.length; i++) {
    let content = lines[i].trim();
    if (content === "{") continue;

    if (content === "}") continue;

    if (content === "") continue;

    const placeHolders: string[] = [];

    content = content
      .replace(/\\"/gu, "\uE9b4a")
      .replace(/\\'/gu, "\uE9b4b")
      .replace(/"(.+?)"/gu, function (match, p1) {
        placeHolders.push(match);
        return `\uE9b4d${placeHolders.length - 1}`;
      })
      .replace(/'(.+?)'/gu, function (match, p1) {
        placeHolders.push(`"${p1}"`);
        return `\uE9b4d${placeHolders.length - 1}`;
      })

      .split("//")[0]
      .trim() //remove comments

      .replace(/((number)|(string)|(boolean))\[\]/gu, "Array<$1>");

    if (content.endsWith(",") || content.endsWith(";")) {
      content = content.slice(0, -1);
    }

    const spData = content.replace(/ /g, "").split(":");

    if (spData.length !== 2) throw "SyntaxError Found";

    const [property, typeData] = spData;

    switch (typeData) {
      case "string":
      case "number":
      case "boolean": {
        schema.properties[property] = {
          type: typeData,
        };
        break;
      }
      case "Array<string>":
      case "Array<number>":
      case "Array<boolean>": {
        const ogType = typeData.slice(6, -1);

        schema.properties[property] = {
          type: "array",
          items: {
            type: ogType as "string" | "number" | "boolean",
          },
        };
        break;
      }
      default: {
        const types = typeData.split("|");
        const strings: string[] = [];
        for (const t of types) {
          if (!t.startsWith("\uE9b4d")) throw "Unsupported Type Detected";

          const textIndex = t.replace("\uE9b4d", "");
          const text = placeHolders[parseInt(textIndex)];
          const textParsed = JSON.parse(
            text.replace(/\uE9b4a/gu, '\\"').replace(/\uE9b4b/gu, "\\'"),
          );
          strings.push(textParsed);
        }
        if (strings.length === 1) {
          schema.properties[property] = {
            type: "string",
            const: strings[0],
          };
        } else {
          schema.properties[property] = {
            type: "string",
            enum: strings,
          };
        }
      }
    }

    schema.required.push(property);
  }
  return schema;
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

export async function getGeneralJSONSchema(
  schema?: string,
  excludes: string[] = [],
  context: JSONSchemaParserContext = {},
) {
  const excludeSet = excludes.length > 0 ? new Set(excludes) : null;

  function process(data: any) {
    if (!data || typeof data !== "object") return data;
    const keys = Object.keys(data);
    for (const key of keys) {
      if (excludeSet?.has(key)) delete data[key];
      else if (typeof data[key] === "object") data[key] = process(data[key]);
    }

    return data;
  }

  const schemaText =
    schema ??
    (await readActivePresetValues(["jsonSchema"]))?.jsonSchema ??
    "";
  const d = convertInterfaceToSchema(schemaText, context);
  return process(d);
}

export function extractJSON(
  data: unknown,
  format: string,
  context: JSONSchemaParserContext = {},
): string {
  try {
    format = risuChatParser(format, {
      chara: context.chara,
      chatTarget: context.chatTarget,
    });
    if (typeof data === "string") {
      const trimmed = data.trim();
      if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return data;
      data = JSON.parse(jsonOutputTrimmer(trimmed));
    }
    if (data === undefined || data === null) return "";
    const segments = format.split(".");
    let current: any = data;
    for (let i = 0; i < segments.length; i++) {
      if (current === undefined || current === null) return "";
      current = current[segments[i]];
    }
    return current !== undefined && current !== null ? `${current}` : "";
  } catch (error) {
    return typeof data === "string" ? data : "";
  }
}
