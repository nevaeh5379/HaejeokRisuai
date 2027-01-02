import { z } from "zod";
import { scalarValueSchema, type ScalarValue } from "./primitives.ts";

/**
 * Primitive scalar value permitted in JSON Schema `enum`, `const`, and `default` fields.
 * JSON 스키마의 `enum`, `const`, `default` 필드에 허용되는 원시 스칼라 값.
 */
export const jsonSchemaPrimitiveSchema = scalarValueSchema;

/**
 * TypeScript type for JSON Schema primitive values.
 * JSON 스키마 원시 값의 TypeScript 타입.
 */
export type JsonSchemaPrimitive = ScalarValue;

/**
 * Concrete JSON Schema document node shared across provider execution,
 * structured output templates, MCP tools, and schema simplification.
 * 제공자 실행, 구조화 출력 템플릿, MCP 도구, 스키마 단순화 전반에서 공유하는
 * 구체 JSON 스키마 문서 노드.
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

function buildJsonSchemaShape(self: z.ZodType<JsonSchemaDocument>) {
  return {
    $schema: z.string().optional(),
    type: z.union([z.string(), z.array(z.string())]).optional(),
    title: z.string().optional(),
    description: z.string().optional(),
    properties: z.record(z.string(), self).optional(),
    required: z.array(z.string()).optional(),
    additionalProperties: z.union([z.boolean(), self]).optional(),
    items: self.optional(),
    enum: z.array(jsonSchemaPrimitiveSchema).optional(),
    const: jsonSchemaPrimitiveSchema.optional(),
    anyOf: z.array(self).optional(),
    oneOf: z.array(self).optional(),
    allOf: z.array(self).optional(),
    format: z.string().optional(),
    nullable: z.boolean().optional(),
    minimum: z.number().optional(),
    maximum: z.number().optional(),
    minLength: z.number().optional(),
    maxLength: z.number().optional(),
    minProperties: z.number().optional(),
    maxProperties: z.number().optional(),
    default: jsonSchemaPrimitiveSchema.optional(),
  };
}

/**
 * Strict Zod schema for internal JSON Schema documents (rejects unknown keys).
 * 내부 JSON 스키마 문서를 위한 엄격한 Zod 스키마(알 수 없는 키 거부).
 */
export const jsonSchemaDocumentSchema: z.ZodType<JsonSchemaDocument> = z.lazy(
  () => z.strictObject(buildJsonSchemaShape(jsonSchemaDocumentSchema)),
);

/**
 * External-tolerant Zod schema for provider/MCP JSON Schema nodes (ignores extra vendor keys).
 * 제공자/MCP JSON 스키마 노드를 위한 외부 허용 Zod 스키마(추가 벤더 키 무시).
 */
export const jsonSchemaNodeSchema: z.ZodType<JsonSchemaDocument> = z.lazy(() =>
  z.object(buildJsonSchemaShape(jsonSchemaNodeSchema)),
);
