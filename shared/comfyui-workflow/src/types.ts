import { z } from "zod";

export const nodeIdSchema = z.union([z.string(), z.number()]);
export type NodeId = z.infer<typeof nodeIdSchema>;

export const slotTypeSchema = z.union([z.string(), z.number()]);
export type SlotType = z.infer<typeof slotTypeSchema>;

export const comfyWidgetValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
]);
export type ComfyWidgetValue = z.infer<typeof comfyWidgetValueSchema>;

export const comfyWidgetLeafSchema = z.union([
  comfyWidgetValueSchema,
  z.array(comfyWidgetValueSchema),
  z.array(z.array(comfyWidgetValueSchema)),
]);
export type ComfyWidgetLeaf = z.infer<typeof comfyWidgetLeafSchema>;

export const comfyWidgetEntrySchema = z.union([
  comfyWidgetLeafSchema,
  z.record(z.string(), comfyWidgetLeafSchema),
]);
export type ComfyWidgetEntry = z.infer<typeof comfyWidgetEntrySchema>;

export const namedWidgetValuesSchema = z.record(
  z.string(),
  comfyWidgetValueSchema,
);
export type NamedWidgetValues = z.infer<typeof namedWidgetValuesSchema>;

export const proxyWidgetTargetSchema = z.tuple([nodeIdSchema, z.string()]);
export type ProxyWidgetTarget = z.infer<typeof proxyWidgetTargetSchema>;

/**
 * Serialized API prompt input value, including widget wrappers and node links.
 * 위젯 래퍼와 노드 링크를 포함하는 직렬화된 API 프롬프트 입력 값.
 */
export type ComfyPromptLink = readonly [string, number];
export type ComfyPromptWidgetValue =
  | ComfyWidgetValue
  | undefined
  | { readonly __value__: ComfyWidgetEntry | undefined }
  | {
      readonly __type__: "CURVE";
      readonly __value__: ComfyWidgetEntry | undefined;
    };
export type ComfyPromptInputValue =
  | ComfyPromptWidgetValue
  | ComfyPromptLink;
export type ComfyPromptInputValues = Record<
  string,
  ComfyPromptInputValue
>;

/**
 * Persisted node properties. Only fields read by this package are declared;
 * arbitrary ComfyUI/plugin properties are ignored during Zod validation.
 * 이 패키지에서 읽는 필드만 선언하며, 임의의 ComfyUI/플러그인 속성은 Zod 검증 시 무시됨.
 */
export const serializedNodePropertiesSchema = z.object({
  proxyWidgets: z.array(proxyWidgetTargetSchema).optional(),
  cnr_id: z.string().optional(),
  aux_id: z.string().optional(),
  ver: z.string().optional(),
});
export type SerializedNodeProperties = z.infer<
  typeof serializedNodePropertiesSchema
>;

export type ComfyInputDefaultValue = ComfyWidgetEntry;

export type InputSpec = [
  string | string[],
  {
    forceInput?: boolean;
    default?: ComfyInputDefaultValue;
    control_after_generate?: boolean | string;
  }?,
];
export type ObjectInfo = Record<
  string,
  | {
      input: {
        required?: Record<string, InputSpec | undefined>;
        optional?: Record<string, InputSpec | undefined>;
      };
      input_order?: { required?: string[]; optional?: string[] };
    }
  | undefined
>;

export const slotSchema = z.object({
  name: z.string(),
  type: slotTypeSchema.optional(),
  link: nodeIdSchema.nullable().optional(),
  widget: z.object({ name: z.string() }).optional(),
  widgetId: z.string().optional(),
  label: z.string().optional(),
  localized_name: z.string().optional(),
});
export type Slot = z.infer<typeof slotSchema>;

export const serializedNodeSchema = z.object({
  id: nodeIdSchema,
  type: z.string(),
  title: z.string().optional(),
  mode: z.number().optional(),
  order: z.number().optional(),
  properties: serializedNodePropertiesSchema.optional(),
  inputs: z.array(slotSchema).optional(),
  outputs: z.array(slotSchema).optional(),
  widgets_values: z
    .union([
      z.array(comfyWidgetEntrySchema),
      z.record(z.string(), comfyWidgetEntrySchema),
    ])
    .optional(),
  widgets_values_named: namedWidgetValuesSchema.optional(),
});
export type SerializedNode = z.infer<typeof serializedNodeSchema>;

export const serializedLinkSchema = z.object({
  id: nodeIdSchema,
  origin_id: nodeIdSchema,
  origin_slot: z.number(),
  target_id: nodeIdSchema,
  target_slot: z.number(),
  type: slotTypeSchema,
});
export type SerializedLink = z.infer<typeof serializedLinkSchema>;

export const serializedLinkTupleSchema = z.tuple([
  nodeIdSchema,
  nodeIdSchema,
  z.number(),
  nodeIdSchema,
  z.number(),
  slotTypeSchema,
]);
export type SerializedLinkTuple = z.infer<typeof serializedLinkTupleSchema>;

export const serializedGroupSchema = z.object({
  id: nodeIdSchema.optional(),
  title: z.string().optional(),
  bounding: z.array(z.number()).optional(),
  color: z.string().optional(),
  font_size: z.number().optional(),
  flags: z.record(z.string(), z.boolean()).optional(),
});
export type SerializedGroup = z.infer<typeof serializedGroupSchema>;

export const serializedGraphExtraSchema = z.object({
  ds: z
    .object({
      offset: z.array(z.number()).optional(),
      scale: z.number().optional(),
    })
    .optional(),
  workflowRendererVersion: z.string().optional(),
  frontendVersion: z.string().optional(),
});
export type SerializedGraphExtra = z.infer<typeof serializedGraphExtraSchema>;

const serializedGraphBaseSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  nodes: z.array(serializedNodeSchema),
  inputs: z.array(slotSchema).optional(),
  outputs: z.array(slotSchema).optional(),
  inputNode: z.object({ id: nodeIdSchema }).optional(),
  outputNode: z.object({ id: nodeIdSchema }).optional(),
  groups: z.array(serializedGroupSchema).optional(),
  extra: serializedGraphExtraSchema.optional(),
});

export type ExportedSubgraph = z.infer<typeof serializedGraphBaseSchema> & {
  links: SerializedLink[];
  definitions?: { subgraphs?: ExportedSubgraph[] };
};

export const exportedSubgraphSchema: z.ZodType<ExportedSubgraph> =
  serializedGraphBaseSchema.extend({
    links: z.array(serializedLinkSchema),
    definitions: z
      .object({
        get subgraphs() {
          return z.array(exportedSubgraphSchema).optional();
        },
      })
      .optional(),
  });

export const serializedGraphSchema = serializedGraphBaseSchema.extend({
  // Subgraph definitions carry object-form links (see {@link ExportedSubgraph}).
  links: z.array(z.union([serializedLinkSchema, serializedLinkTupleSchema])),
  definitions: z
    .object({
      subgraphs: z.array(exportedSubgraphSchema).optional(),
    })
    .optional(),
});
export type SerializedGraph = z.infer<typeof serializedGraphSchema>;

export interface Widget {
  name: string;
  type: string;
  value: ComfyWidgetEntry | undefined;
  options: { serialize?: boolean };
  serializeValue?: (
    node: object,
    index: number,
  ) =>
    | ComfyWidgetEntry
    | undefined
    | Promise<ComfyWidgetEntry | undefined>;
}

export type SerializedWorkflow = Omit<
  SerializedGraph,
  "links" | "definitions"
> & {
  links: SerializedLinkTuple[];
  definitions?: { subgraphs?: ExportedSubgraph[] };
};

export type ComfyApiWorkflow = Record<
  string,
  {
    class_type: string;
    inputs: ComfyPromptInputValues;
    _meta?: Record<string, string>;
  }
>;
