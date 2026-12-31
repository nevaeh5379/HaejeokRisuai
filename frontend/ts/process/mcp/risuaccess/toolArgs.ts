import type { JsonRpcPayload } from "../mcpParsing.ts";
import { z } from "zod";

const stringValueSchema = z
  .union([z.string(), z.number(), z.boolean()])
  .transform(String);

const alternateGreetingsSchema = z
  .array(z.union([z.string(), z.number(), z.boolean(), z.null()]))
  .transform((items) =>
    items
      .filter((item) => item !== null)
      .map((item) => String(item)),
  );

export const characterInfoDataSchema = z.strictObject({
  name: stringValueSchema.optional(),
  greeting: stringValueSchema.optional(),
  description: stringValueSchema.optional(),
  replaceGlobalNote: stringValueSchema.optional(),
  alternateGreetings: alternateGreetingsSchema.optional(),
  backgroundEmbedding: stringValueSchema.optional(),
});
export type CharacterInfoData = z.infer<typeof characterInfoDataSchema>;

export const moduleInfoDataSchema = z.strictObject({
  enabled: z.boolean().optional(),
  name: stringValueSchema.optional(),
  description: stringValueSchema.optional(),
  lowLevelAccess: z.boolean().optional(),
  backgroundEmbedding: stringValueSchema.optional(),
  customModuleToggle: stringValueSchema.optional(),
});
export type ModuleInfoData = z.infer<typeof moduleInfoDataSchema>;

const toolArgsShape = {
  id: z.string().optional(),
  fields: z.array(z.string()).optional(),
  count: z.number().optional(),
  offset: z.number().optional(),
  names: z.array(z.string()).optional(),
  name: z.string().optional(),
  content: z.string().optional(),
  keys: z.array(z.string()).optional(),
  newName: z.string().optional(),
  alwaysActive: z.boolean().optional(),
  in: z.string().optional(),
  out: z.string().optional(),
  type: z.string().optional(),
  flag: z.string().optional(),
  ableFlag: z.boolean().optional(),
  code: z.string().optional(),
  assetName: z.string().optional(),
};

export const characterToolArgsSchema = z.strictObject({
  ...toolArgsShape,
  data: characterInfoDataSchema.optional(),
});
export type CharacterToolArgs = z.infer<typeof characterToolArgsSchema>;

export const moduleToolArgsSchema = z.strictObject({
  ...toolArgsShape,
  data: moduleInfoDataSchema.optional(),
});
export type ModuleToolArgs = z.infer<typeof moduleToolArgsSchema>;

export function parseCharacterToolArgs(
  args: JsonRpcPayload | undefined,
): CharacterToolArgs {
  if (args === undefined || args === null) {
    return characterToolArgsSchema.parse({});
  }
  return characterToolArgsSchema.parse(args);
}

export function parseModuleToolArgs(
  args: JsonRpcPayload | undefined,
): ModuleToolArgs {
  if (args === undefined || args === null) {
    return moduleToolArgsSchema.parse({});
  }
  return moduleToolArgsSchema.parse(args);
}

const lorebookOptionsSchema = z.strictObject({
  content: z.string().optional(),
  keys: z.array(z.string()).optional(),
  newName: z.string().optional(),
  alwaysActive: z.boolean().optional(),
});
export type LorebookOptions = z.infer<typeof lorebookOptionsSchema>;

const lorebookStringKeysSchema = z.array(z.string());

export type LorebookArgsInput =
  | [options: LorebookOptions]
  | [content?: string, keys?: string[], newName?: string, alwaysActive?: boolean];

/**
 * Normalizes positional or object lorebook setter arguments into typed options.
 * 위치 기반 또는 객체 형태의 로어북 설정 인자를 타입된 옵션으로 정규화함.
 */
export function normalizeLorebookArgs(
  args: LorebookArgsInput,
): LorebookOptions {
  const [first, second, third, fourth] = args;
  if (first && typeof first === "object") {
    return lorebookOptionsSchema.parse(first);
  }
  const keys = lorebookStringKeysSchema.safeParse(second);
  return lorebookOptionsSchema.parse({
    content: typeof first === "string" ? first : undefined,
    keys: keys.success ? keys.data : undefined,
    newName: typeof third === "string" ? third : undefined,
    alwaysActive: typeof fourth === "boolean" ? fourth : undefined,
  });
}

const regexScriptOptionsSchema = z.strictObject({
  newName: z.string().optional(),
  regexIn: z.string().optional(),
  regexOut: z.string().optional(),
  type: z.string().optional(),
  flag: z.string().optional(),
  ableFlag: z.boolean().optional(),
});
export type RegexScriptOptions = z.infer<typeof regexScriptOptionsSchema>;

export type RegexScriptArgsInput =
  | [options: RegexScriptOptions]
  | [
      newName?: string,
      regexIn?: string,
      regexOut?: string,
      type?: string,
      flag?: string,
      ableFlag?: boolean,
    ];

/**
 * Normalizes positional or object regex-script setter arguments into typed options.
 * 위치 기반 또는 객체 형태의 정규식 스크립트 설정 인자를 타입된 옵션으로 정규화함.
 */
export function normalizeRegexScriptArgs(
  args: RegexScriptArgsInput,
): RegexScriptOptions {
  const [first, second, third, fourth, fifth, sixth] = args;
  if (first && typeof first === "object") {
    return regexScriptOptionsSchema.parse(first);
  }
  return regexScriptOptionsSchema.parse({
    newName: typeof first === "string" ? first : undefined,
    regexIn: typeof second === "string" ? second : undefined,
    regexOut: typeof third === "string" ? third : undefined,
    type: typeof fourth === "string" ? fourth : undefined,
    flag: typeof fifth === "string" ? fifth : undefined,
    ableFlag: typeof sixth === "boolean" ? sixth : undefined,
  });
}
