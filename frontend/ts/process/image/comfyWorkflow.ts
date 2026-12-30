export type { ObjectInfo } from "../../../../shared/comfyui-workflow";
import type { ObjectInfo } from "../../../../shared/comfyui-workflow";
import { z } from "zod";

const topLevelWorkflowEnvelopeSchema = z.strictObject({
  nodes: z.unknown().optional(),
  prompt: z.unknown().optional(),
});

const workflowTitleMetaSchema = z.strictObject({
  title: z.string().optional(),
});

const workflowNodeSchema = z.strictObject({
  class_type: z.string(),
  inputs: z.unknown(),
  _meta: workflowTitleMetaSchema.optional(),
});

const apiWorkflowSchema = z.record(z.string(), workflowNodeSchema);

type WorkflowNode = z.infer<typeof workflowNodeSchema>;

function keepNodeTitle(api: Record<string, WorkflowNode>): ApiWorkflow {
  let result: Record<string, WorkflowNode> | null = null;
  for (const [id, node] of Object.entries(api)) {
    const meta = node._meta;
    if (
      !meta ||
      !Object.keys(meta).some((key) => key !== "title")
    ) {
      continue;
    }
    const trimmedMeta = Object.hasOwn(meta, "title")
      ? { title: meta.title }
      : {};
    if (!result) result = { ...api };
    result[id] = { ...node, _meta: trimmedMeta };
  }
  return result ?? api;
}

export type ApiWorkflow = z.infer<typeof apiWorkflowSchema>;

/** Accept API exports and the prompt envelope returned by ComfyUI. */
export function readApiWorkflow(value: unknown): ApiWorkflow | undefined {
  const topLevel = topLevelWorkflowEnvelopeSchema.safeParse(value);
  if (!topLevel.success) throw new Error("Workflow JSON must be an object.");
  if (Array.isArray(topLevel.data.nodes)) return undefined;
  const promptSource = topLevelWorkflowEnvelopeSchema.safeParse(
    topLevel.data.prompt,
  );
  const prompt = promptSource.success ? promptSource.data : topLevel.data;
  const workflow = apiWorkflowSchema.safeParse(prompt);
  if (
    !workflow.success ||
    Object.keys(workflow.data).length === 0
  ) {
    throw new Error(
      "Invalid workflow JSON. Import a workflow or Export (API) JSON from ComfyUI.",
    );
  }

  return keepNodeTitle(workflow.data);
}

export async function convertComfyWorkflow(
  value: unknown,
  info: ObjectInfo,
): Promise<ApiWorkflow> {
  const api = readApiWorkflow(value);
  if (api) return api;
  const { workflowToPrompt } =
    await import("../../../../shared/comfyui-workflow");
  return keepNodeTitle(await workflowToPrompt(value, info));
}