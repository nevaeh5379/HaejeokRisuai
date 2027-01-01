import { z } from "zod";
import { jsonSchemaNodeSchema } from "@risuai/protocol/domain/jsonSchema.ts";

export const toolInputSchemaSchema = jsonSchemaNodeSchema;
export type ToolInputSchema = z.infer<typeof toolInputSchemaSchema>;

export const toolAnnotationsSchema = z.strictObject({
  title: z.string().optional(),
  readOnlyHint: z.boolean().optional(),
  destructiveHint: z.boolean().optional(),
  idempotentHint: z.boolean().optional(),
  openWorldHint: z.boolean().optional(),
});
export type ToolAnnotations = z.infer<typeof toolAnnotationsSchema>;

const promptArgumentSchema = z.strictObject({
  name: z.string(),
  description: z.string().optional(),
  required: z.boolean().optional(),
});

export const mcpPromptSchema = z.strictObject({
  name: z.string(),
  description: z.string().optional(),
  arguments: z.array(promptArgumentSchema).optional(),
  url: z.string().optional(),
});
export type MCPPrompt = z.infer<typeof mcpPromptSchema>;

export const mcpToolSchema = z.strictObject({
  name: z.string(),
  description: z.string().default(""),
  inputSchema: toolInputSchemaSchema.default({}),
  annotations: toolAnnotationsSchema.optional(),
  mcpURL: z.string().optional(),
});
export type MCPTool = z.infer<typeof mcpToolSchema>;

const capabilitySchema = z.strictObject({
  listChanged: z.boolean().optional(),
});

export const serverCapabilitiesSchema = z.strictObject({
  logging: z.strictObject({}).optional(),
  prompts: capabilitySchema.optional(),
  resources: z
    .strictObject({
      subscribe: z.boolean().optional(),
      listChanged: z.boolean().optional(),
    })
    .optional(),
  tools: capabilitySchema.optional(),
});
export type MCPServerCapabilities = z.infer<typeof serverCapabilitiesSchema>;

export const mcpServerInfoSchema = z.strictObject({
  protocolVersion: z.string().default(""),
  capabilities: serverCapabilitiesSchema.default({}),
  serverInfo: z.strictObject({
    name: z.string(),
    version: z.string(),
  }),
  instructions: z.string().optional(),
});
export type MCPServerInfo = z.infer<typeof mcpServerInfoSchema>;

export const rpcTextContentSchema = z.strictObject({
  type: z.literal("text"),
  text: z.string(),
});
export type RPCToolCallTextContent = z.infer<typeof rpcTextContentSchema>;

export const rpcImageAudioContentSchema = z.strictObject({
  type: z.enum(["image", "audio"]),
  data: z.string(),
  mimeType: z.string(),
});
export type RPCToolCallImageAudioContent = z.infer<
  typeof rpcImageAudioContentSchema
>;

export const rpcResourceContentSchema = z.strictObject({
  type: z.literal("resource"),
  resource: z.strictObject({
    uri: z.string(),
    mimeType: z.string(),
    text: z.string(),
  }),
});
export type RPCToolCallContentResource = z.infer<
  typeof rpcResourceContentSchema
>;

export const rpcToolCallContentSchema = z.discriminatedUnion("type", [
  rpcTextContentSchema,
  rpcImageAudioContentSchema,
  rpcResourceContentSchema,
]);
export type RPCToolCallContent = z.infer<typeof rpcToolCallContentSchema>;

export const rpcToolCallResultSchema = z.strictObject({
  content: z.array(rpcToolCallContentSchema).default([]),
});
