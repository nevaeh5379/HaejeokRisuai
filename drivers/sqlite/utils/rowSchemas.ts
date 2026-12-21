import { z } from "zod";

export { pluginScriptRowSchema } from "../../common/rowSchemas.ts";

export const countRowSchema = z.object({ count: z.number() });
export const totalRowSchema = z.object({ total: z.number() });
export const idStringRowSchema = z.object({ id: z.string() });
export const idNumberRowSchema = z.object({ id: z.number() });
export const keyRowSchema = z.object({ key: z.string() });
export const nameRowSchema = z.object({ name: z.string() });
export const positionRowSchema = z.object({ position: z.number() });
export const maxPosRowSchema = z.object({ maxPos: z.number().nullable() });
export const dataJsonRowSchema = z.object({ data_json: z.string() });
export const idDataJsonRowSchema = z.object({
  id: z.string(),
  data_json: z.string(),
});
export const valueJsonRowSchema = z.object({ value_json: z.string() });
export const keyValueJsonRowSchema = z.object({
  key: z.string(),
  value_json: z.string(),
});
export const revisionMetaRowSchema = z.object({
  revision: z.number(),
  initialized: z.number(),
});
export const revisionOnlyRowSchema = z.object({ revision: z.number() });
export const pluginIdRowSchema = z.object({ plugin_id: z.string() });
export const pluginMetadataRowSchema = z.object({
  plugin_id: z.string(),
  position: z.number(),
  name: z.string(),
  display_name: z.string().nullable(),
  api_version: z.string().nullable(),
  plugin_version: z.string().nullable(),
  update_url: z.string().nullable(),
  enabled: z.number(),
  data_json: z.string(),
});

export const characterKindSchema = z.enum(["character", "group"]);
export const messageRoleSchema = z.enum(["user", "char"]);
export const auditOperationSchema = z.enum(["INSERT", "UPDATE", "DELETE"]);
export const revisionScopeSchema = z.enum([
  "database",
  "cold-storage",
  "restore",
]);
export const chatBranchReasonSchema = z.enum(["root", "manual", "reroll"]);
