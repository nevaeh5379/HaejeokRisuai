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

export function parseCharacterToolArgs(args: unknown): CharacterToolArgs {
  if (args === undefined || args === null) {
    return characterToolArgsSchema.parse({});
  }
  return characterToolArgsSchema.parse(args);
}

export function parseModuleToolArgs(args: unknown): ModuleToolArgs {
  if (args === undefined || args === null) {
    return moduleToolArgsSchema.parse({});
  }
  return moduleToolArgsSchema.parse(args);
}
