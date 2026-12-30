import { z } from "zod";

const toolInputSchemaEnumValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
]);

export const toolInputSchemaSchema = z.strictObject({
  type: z.union([z.string(), z.array(z.string())]).optional(),
  description: z.string().optional(),
  get properties() {
    return z.record(z.string(), toolInputSchemaSchema).optional();
  },
  required: z.array(z.string()).optional(),
  get items() {
    return toolInputSchemaSchema.optional();
  },
  enum: z.array(toolInputSchemaEnumValueSchema).optional(),
  default: toolInputSchemaEnumValueSchema.optional(),
  maximum: z.number().optional(),
  minimum: z.number().optional(),
  maxLength: z.number().optional(),
  minLength: z.number().optional(),
  minProperties: z.number().optional(),
  maxProperties: z.number().optional(),
  format: z.string().optional(),
  nullable: z.boolean().optional(),
  get anyOf() {
    return z.array(toolInputSchemaSchema).optional();
  },
});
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
