export type { ObjectInfo } from "../../../../shared/comfyui-workflow";
import type { ObjectInfo } from "../../../../shared/comfyui-workflow";
import { z } from "zod";
import type { JsonValue } from "@risuai/protocol/json.ts";

const jsonValueSchema = z.json();

/** Accepts any non-array JSON object at the import boundary. */
const jsonObjectSchema = z.record(z.string(), jsonValueSchema);

const workflowTitleMetaSchema = z.looseObject({
  title: z.string().optional(),
});

const workflowNodeSchema = z.looseObject({
  class_type: z.string(),
  inputs: z.record(z.string(), jsonValueSchema),
  _meta: workflowTitleMetaSchema.optional(),
});

const apiWorkflowSchema = z.record(z.string(), workflowNodeSchema);

type WorkflowNode = {
  class_type: string;
  inputs: { [key: string]: JsonValue | undefined };
  _meta?: { title?: string };
};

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

export type ApiWorkflow = Record<
  string,
  {
    class_type: string;
    inputs: { [key: string]: JsonValue | undefined };
    _meta?: { title?: string };
  }
>;

/** Accept API exports and the prompt envelope returned by ComfyUI. */
export function readApiWorkflow(value: unknown): ApiWorkflow | undefined {
  const topLevel = jsonObjectSchema.safeParse(value);
  if (!topLevel.success) throw new Error("Workflow JSON must be an object.");
  if (Array.isArray(topLevel.data.nodes)) return undefined;
  const promptSource = jsonObjectSchema.safeParse(topLevel.data.prompt);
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