export type { ObjectInfo } from "../../../../shared/comfyui-workflow";
import type { ObjectInfo } from "../../../../shared/comfyui-workflow";
import type { ComfyApiWorkflow } from "../../../../shared/comfyui-workflow/src/types";
import { z } from "zod";

const workflowInputPrimitiveSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
]);

type WorkflowInputValue =
  | string
  | number
  | boolean
  | null
  | WorkflowInputValue[]
  | { [key: string]: WorkflowInputValue };

const workflowInputValueSchema: z.ZodType<WorkflowInputValue> = z.lazy(() =>
  z.union([
    workflowInputPrimitiveSchema,
    z.array(workflowInputValueSchema),
    z.record(z.string(), workflowInputValueSchema),
  ]),
);

const uiWorkflowEnvelopeSchema = z.object({
  nodes: z.array(
    z.object({
      id: z.union([z.string(), z.number()]).optional(),
    }),
  ),
});

const workflowTitleMetaSchema = z.object({
  title: z.string().optional(),
});

const workflowNodeSchema = z.object({
  class_type: z.string(),
  inputs: z.record(z.string(), workflowInputValueSchema),
  _meta: workflowTitleMetaSchema.optional(),
});

const apiWorkflowSchema = z.record(z.string(), workflowNodeSchema);

const apiWorkflowEnvelopeSchema = z.object({
  prompt: apiWorkflowSchema,
});

function hasExtraMetaKeys(meta: { title?: string } | undefined): boolean {
  return meta !== undefined && Object.keys(meta).some((key) => key !== "title");
}

function keepComfyNodeTitle(api: ComfyApiWorkflow): ComfyApiWorkflow {
  let result: ComfyApiWorkflow | null = null;
  for (const [id, node] of Object.entries(api)) {
    const meta = node._meta;
    if (!meta || !hasExtraMetaKeys(meta)) continue;
    const trimmedMeta: Record<string, string> = {};
    if (typeof meta.title === "string") trimmedMeta.title = meta.title;
    if (!result) result = { ...api };
    result[id] = { ...node, _meta: trimmedMeta };
  }
  return result ?? api;
}

export type ApiWorkflow = z.infer<typeof apiWorkflowSchema>;

/** Accept API exports and the prompt envelope returned by ComfyUI. */
export function readApiWorkflow(value: unknown): ApiWorkflow | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Workflow JSON must be an object.");
  }
  if (uiWorkflowEnvelopeSchema.safeParse(value).success) return undefined;
  const envelope = apiWorkflowEnvelopeSchema.safeParse(value);
  const workflow = envelope.success
    ? { success: true as const, data: envelope.data.prompt }
    : apiWorkflowSchema.safeParse(value);
  if (!workflow.success || Object.keys(workflow.data).length === 0) {
    throw new Error(
      "Invalid workflow JSON. Import a workflow or Export (API) JSON from ComfyUI.",
    );
  }
  return workflow.data;
}

export async function convertComfyWorkflow(
  value: unknown,
  info: ObjectInfo,
): Promise<ApiWorkflow | ComfyApiWorkflow> {
  const api = readApiWorkflow(value);
  if (api) return api;
  const { workflowToPrompt } =
    await import("../../../../shared/comfyui-workflow");
  return keepComfyNodeTitle(await workflowToPrompt(value, info));
}