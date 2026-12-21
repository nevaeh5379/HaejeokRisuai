import type { GlobalFetchArgs, globalFetch } from "../../core/globalApi.svelte";
import type { ObjectInfo } from "./comfyWorkflow";
import type { JsonObject } from "@risuai/protocol/json.ts";
import { z } from "zod";

export const COMFY_WORKFLOW_REQUEST_TIMEOUT_MS = 30_000;

export const COMFY_WORKFLOW_LIST_PATH =
  "/userdata?dir=workflows&recurse=true&split=false&full_info=true";

const SKIPPED_NODE_TYPES = ["PrimitiveNode", "Reroute", "Note", "MarkdownNote"];

const jsonValueSchema = z.json();

/** Validates any non-array JSON object coming from user files or ComfyUI. */
const jsonObjectSchema = z.record(z.string(), jsonValueSchema);

const inputSpecSchema = z.tuple([
  z.union([z.string(), z.array(z.string())]),
  z
    .looseObject({
      forceInput: z.boolean().optional(),
      default: jsonValueSchema.optional(),
      control_after_generate: z.union([z.boolean(), z.string()]).optional(),
    })
    .optional(),
]);

const objectInfoEntrySchema = z.looseObject({
  input: z.looseObject({
    required: z.record(z.string(), inputSpecSchema).optional(),
    optional: z.record(z.string(), inputSpecSchema).optional(),
  }),
  input_order: z
    .looseObject({
      required: z.array(z.string()).optional(),
      optional: z.array(z.string()).optional(),
    })
    .optional(),
});

const workflowListPathSchema = z.object({ path: z.string() });

function parseJsonObject(value: unknown): JsonObject | null {
  const parsed = jsonObjectSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function parseObjectInfoEntry(value: unknown): ObjectInfo[string] | null {
  const parsed = objectInfoEntrySchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function responseShape(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return `array(${value.length})`;
  const record = parseJsonObject(value);
  if (record) {
    return `object keys: ${Object.keys(record).slice(0, 8).join(", ") || "(empty)"}`;
  }
  return typeof value;
}

function indexDefinitions(
  graph: unknown,
  seen: Set<unknown>,
  definitions: Map<string, JsonObject>,
) {
  const graphObject = parseJsonObject(graph);
  if (!graphObject || seen.has(graph)) return;
  seen.add(graph);
  const defs = parseJsonObject(graphObject.definitions)?.subgraphs;
  if (!Array.isArray(defs)) return;
  for (const def of defs) {
    const defObject = parseJsonObject(def);
    if (defObject && typeof defObject.id === "string") {
      definitions.set(defObject.id, defObject);
    }
    indexDefinitions(def, seen, definitions);
  }
}

function isSkippedNode(node: JsonObject): boolean {
  if (node.mode === 2 || node.mode === 4) return true;
  return typeof node.type === "string" && SKIPPED_NODE_TYPES.includes(node.type);
}

function collect(
  graph: unknown,
  seen: Set<unknown>,
  required: Map<string, string>,
  definitions: Map<string, JsonObject>,
) {
  const graphObject = parseJsonObject(graph);
  if (!graphObject || seen.has(graph) || !Array.isArray(graphObject.nodes)) {
    return;
  }
  seen.add(graph);
  for (const node of graphObject.nodes) {
    const nodeObject = parseJsonObject(node);
    if (!nodeObject || typeof nodeObject.type !== "string") continue;
    if (isSkippedNode(nodeObject)) continue;
    const subgraph = definitions.get(nodeObject.type);
    if (subgraph) collect(subgraph, seen, required, definitions);
    else required.set(nodeObject.type, String(nodeObject.id));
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
  const singleObject = parseJsonObject(single);
  const entry = singleObject
    ? parseObjectInfoEntry(singleObject[type])
    : null;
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
  const definitions = new Map<string, JsonObject>();
  const seen = new Set<unknown>();
  indexDefinitions(workflow, seen, definitions);
  seen.clear();
  collect(workflow, seen, required, definitions);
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
  if (typeof entry === "string") return entry;
  if (
    Array.isArray(entry) &&
    entry.length > 0 &&
    entry.every((part) => typeof part === "string")
  ) {
    // ComfyUI split mode returns [relativePath, ...relativePath.split('/')].
    const parts = entry.slice(1).join("/");
    return entry[0] === parts ? entry[0] : entry.join("/");
  }
  const parsed = workflowListPathSchema.safeParse(entry);
  if (parsed.success) return parsed.data.path;
  return null;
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