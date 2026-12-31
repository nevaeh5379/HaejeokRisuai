import type { GlobalFetchArgs, globalFetch } from "../../core/globalApi.svelte";
import type { ObjectInfo } from "./comfyWorkflow";
import { z } from "zod";

export const COMFY_WORKFLOW_REQUEST_TIMEOUT_MS = 30_000;

export const COMFY_WORKFLOW_LIST_PATH =
  "/userdata?dir=workflows&recurse=true&split=false&full_info=true";

const SKIPPED_NODE_TYPES = ["PrimitiveNode", "Reroute", "Note", "MarkdownNote"];


const workflowNodeRefSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  type: z.string().optional(),
  mode: z.number().optional(),
});
type WorkflowNodeRef = z.infer<typeof workflowNodeRefSchema>;

type WorkflowGraphObject = {
  id?: string;
  nodes?: WorkflowNodeRef[];
  definitions?: {
    subgraphs?: WorkflowGraphObject[];
  };
};

const workflowGraphSchema: z.ZodType<WorkflowGraphObject> = z.object({
  id: z.string().optional(),
  nodes: z.array(workflowNodeRefSchema).optional(),
  definitions: z
    .object({
      get subgraphs() {
        return z.array(workflowGraphSchema).optional();
      },
    })
    .optional(),
});

type ComfyInputDefaultValue =
  | string
  | number
  | boolean
  | null
  | ComfyInputDefaultValue[]
  | { [key: string]: ComfyInputDefaultValue };

const comfyInputDefaultSchema: z.ZodType<ComfyInputDefaultValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(comfyInputDefaultSchema),
    z.record(z.string(), comfyInputDefaultSchema),
  ]),
);

const inputSpecSchema = z.tuple([
  z.union([z.string(), z.array(z.string())]),
  z
    .object({
      forceInput: z.boolean().optional(),
      default: comfyInputDefaultSchema.optional(),
      control_after_generate: z.union([z.boolean(), z.string()]).optional(),
    })
    .optional(),
]);

const objectInfoEntrySchema = z.object({
  input: z.object({
    required: z.record(z.string(), inputSpecSchema).optional(),
    optional: z.record(z.string(), inputSpecSchema).optional(),
  }),
  input_order: z
    .object({
      required: z.array(z.string()).optional(),
      optional: z.array(z.string()).optional(),
    })
    .optional(),
});

const objectInfoResponseSchema = z.record(z.string(), objectInfoEntrySchema);

const workflowListEntrySchema = z.union([
  z.string(),
  z.array(z.string()).min(1),
  z.object({ path: z.string() }),
]);

function responseShape(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return `array(${value.length})`;
  if (typeof value === "object") {
    return `object keys: ${Object.keys(value).slice(0, 8).join(", ") || "(empty)"}`;
  }
  return typeof value;
}

function indexDefinitions(
  graph: WorkflowGraphObject,
  seen: Set<WorkflowGraphObject>,
  definitions: Map<string, WorkflowGraphObject>,
) {
  if (seen.has(graph)) return;
  seen.add(graph);
  const defs = graph.definitions?.subgraphs;
  if (!defs) return;
  for (const def of defs) {
    if (def.id !== undefined) definitions.set(def.id, def);
    indexDefinitions(def, seen, definitions);
  }
}

function isSkippedNode(node: WorkflowNodeRef): boolean {
  if (node.mode === 2 || node.mode === 4) return true;
  return node.type !== undefined && SKIPPED_NODE_TYPES.includes(node.type);
}

function collect(
  graph: WorkflowGraphObject,
  seen: Set<WorkflowGraphObject>,
  required: Map<string, string>,
  definitions: Map<string, WorkflowGraphObject>,
) {
  if (seen.has(graph) || !graph.nodes) return;
  seen.add(graph);
  for (const node of graph.nodes) {
    if (node.type === undefined || isSkippedNode(node)) continue;
    const subgraph = definitions.get(node.type);
    if (subgraph) collect(subgraph, seen, required, definitions);
    else required.set(node.type, String(node.id));
  }
}

interface ObjectInfoLoadContext {
  getJson: (path: string) => Promise<unknown>;
  createUrl: (path: string) => string;
}

async function loadNodeDefinition(
  context: ObjectInfoLoadContext,
  path: string,
  type: string,
  id: string,
): Promise<ObjectInfo[string]> {
  const single = await context.getJson(path);
  const parsed = objectInfoResponseSchema.safeParse(single);
  const entry = parsed.success ? parsed.data[type] : undefined;
  if (!entry) {
    throw new Error(
      `Node ${id} (${type}) has no valid definition in ComfyUI.\n${context.createUrl(path)}\nReceived ${responseShape(single)}`,
    );
  }
  return entry;
}

/** Load only the node types used by this workflow, with bounded concurrency. */
export async function fetchComfyWorkflowObjectInfo(
  workflow: unknown,
  getJson: (path: string) => Promise<unknown>,
  createUrl: (path: string) => string,
  onProgress?: (completed: number, total: number) => void,
): Promise<ObjectInfo> {
  const required = new Map<string, string>();
  const definitions = new Map<string, WorkflowGraphObject>();
  const parsedWorkflow = workflowGraphSchema.safeParse(workflow);
  if (parsedWorkflow.success) {
    const seen = new Set<WorkflowGraphObject>();
    indexDefinitions(parsedWorkflow.data, seen, definitions);
    seen.clear();
    collect(parsedWorkflow.data, seen, required, definitions);
  }
  const info: ObjectInfo = {};
  const context: ObjectInfoLoadContext = { getJson, createUrl };
  const pending = required.entries();
  let completed = 0;
  let failed = false;
  const isFailed = () => failed;
  onProgress?.(0, required.size);
  async function worker() {
    while (!isFailed()) {
      const next = pending.next();
      if (next.done) return;
      const [type, id] = next.value;
      const path = `/object_info/${encodeURIComponent(type)}`;
      try {
        const entry = await loadNodeDefinition(context, path, type, id);
        if (isFailed()) return;
        info[type] = entry;
        onProgress?.(++completed, required.size);
      } catch (cause) {
        failed = true;
        throw new Error(
          `Could not load node ${id} (${type}) from ComfyUI.\n${context.createUrl(path)}\n${cause instanceof Error ? cause.message : String(cause)}`,
          { cause },
        );
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, required.size) }, worker));
  return info;
}

/** Decode one ComfyUI userdata list entry into its relative path. */
function resolveListEntryPath(entry: unknown): string | null {
  const parsed = workflowListEntrySchema.safeParse(entry);
  if (!parsed.success) return null;
  if (typeof parsed.data === "string") return parsed.data;
  if (Array.isArray(parsed.data)) {
    // ComfyUI split mode returns [relativePath, ...relativePath.split('/')].
    const parts = parsed.data.slice(1).join("/");
    return parsed.data[0] === parts
      ? parsed.data[0]
      : parsed.data.join("/");
  }
  return parsed.data.path;
}

/** Decode the three list formats provided by ComfyUI's userdata API. */
export function parseComfyWorkflowList(value: unknown, url: string): string[] {
  const invalid = (entry?: unknown, index?: number): never => {
    const received = Array.isArray(value)
      ? `array; entry ${index ?? 0}: ${responseShape(index === undefined ? value[0] : entry)}`
      : responseShape(value);
    throw new Error(
      `Invalid ComfyUI workflow list. Received ${received}.\n${url}`,
    );
  };
  if (!Array.isArray(value)) return invalid();
  const files: string[] = [];
  for (const [index, entry] of value.entries()) {
    const entryPath = resolveListEntryPath(entry);
    if (entryPath === null) return invalid(entry, index);

    const path = entryPath.replace(/\\/g, "/");
    if (/\.json$/i.test(path)) files.push(path);
  }
  return [...new Set(files)].sort();
}

/** Bound the complete operation, even when a native transport ignores abort. */
export async function withComfyWorkflowTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMessage: string,
  timeoutMs = COMFY_WORKFLOW_REQUEST_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(timeoutMessage));
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([operation(controller.signal), deadline]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/** Use the finite JSON transport, not the native SSE/event stream transport. */
export async function fetchComfyWorkflowJson(
  url: string,
  fetchJson: (
    url: string,
    options: GlobalFetchArgs,
  ) => ReturnType<typeof globalFetch>,
  timeoutMessage: string,
): Promise<unknown> {
  return withComfyWorkflowTimeout(async (signal) => {
    const response = await fetchJson(url, {
      method: "GET",
      abortSignal: signal,
      requestTimeoutMs: COMFY_WORKFLOW_REQUEST_TIMEOUT_MS,
    });
    if (signal.aborted) throw new Error(timeoutMessage);
    if (!response.ok) {
      const detail =
        typeof response.data === "string" ? response.data.slice(0, 1000) : "";
      throw new Error(
        `ComfyUI HTTP ${response.status}: ${url}${detail ? `\n${detail}` : ""}`,
      );
    }
    // globalFetch keeps non-JSON responses as strings; surface parse errors here.
    if (typeof response.data === "string") {
      try {
        const parsed: unknown = JSON.parse(response.data);
        return parsed;
      } catch {
        throw new Error(`ComfyUI returned invalid JSON: ${url}`);
      }
    }

    return response.data;
  }, `${timeoutMessage}\n${url}`);
}