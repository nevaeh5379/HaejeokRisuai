import { z } from "zod";
import type { ObjectInfo } from "../../../../shared/comfyui-workflow";
import type { ComfyApiWorkflow } from "../../../../shared/comfyui-workflow/src/types";
import type { GlobalFetchArgs, globalFetch } from "../../core/globalApi.svelte";

const SKIPPED_NODE_TYPES = ["PrimitiveNode", "Reroute", "Note", "MarkdownNote"];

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

export type ApiWorkflow = z.infer<typeof apiWorkflowSchema>;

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

/**
 * Checks whether a node metadata object contains keys beyond `title`.
 * 노드 메타데이터 객체에 `title` 이외의 키가 있는지 확인함.
 */
function hasExtraMetaKeys(meta: { title?: string } | undefined): boolean {
  return meta !== undefined && Object.keys(meta).some((key) => key !== "title");
}

/**
 * Strips extra keys from ComfyUI node metadata, keeping only `title`.
 * ComfyUI 노드 메타데이터에서 `title`만 남기고 나머지 키를 제거함.
 */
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

/**
 * Accepts API workflow exports and the prompt envelope returned by ComfyUI.
 * API 워크플로우 내보내기와 ComfyUI가 반환하는 prompt 봉투를 허용함.
 *
 * @param value - Raw workflow JSON value. 원시 워크플로우 JSON 값.
 * @returns Parsed API workflow, or `undefined` for UI workflow graphs. 파싱된 API 워크플로우, UI 워크플로우 그래프는 `undefined`.
 */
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

/**
 * Converts a UI or API ComfyUI workflow JSON payload into an API workflow.
 * UI 또는 API ComfyUI 워크플로우 JSON 페이로드를 API 워크플로우로 변환함.
 *
 * @param value - Raw workflow JSON value. 원시 워크플로우 JSON 값.
 * @param info - ComfyUI node object definitions. ComfyUI 노드 객체 정의.
 * @returns Converted API workflow. 변환된 API 워크플로우.
 */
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

/**
 * Summarizes the runtime shape of an untrusted ComfyUI JSON response for error reporting.
 * 오류 보고를 위해 신뢰할 수 없는 ComfyUI JSON 응답의 런타임 형태를 요약함.
 */
function responseShape(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return `array(${value.length})`;
  if (typeof value === "object") {
    return `object keys: ${Object.keys(value).slice(0, 8).join(", ") || "(empty)"}`;
  }
  return typeof value;
}

/**
 * Indexes subgraph definitions recursively within a ComfyUI workflow graph.
 * ComfyUI 워크플로우 그래프 내의 서브그래프 정의를 재귀적으로 색인함.
 */
function indexDefinitions(
  graph: WorkflowGraphObject,
  seen: Set<WorkflowGraphObject>,
  definitions: Map<string, WorkflowGraphObject>,
): void {
  if (seen.has(graph)) return;
  seen.add(graph);
  const defs = graph.definitions?.subgraphs;
  if (!defs) return;
  for (const def of defs) {
    if (def.id !== undefined) definitions.set(def.id, def);
    indexDefinitions(def, seen, definitions);
  }
}

/**
 * Reports whether a workflow node reference is bypassed, muted, or a non-executing note node.
 * 워크플로우 노드 참조가 비활성·음소거·비실행 노트 노드인지 반환함.
 */
function isSkippedNode(node: WorkflowNodeRef): boolean {
  if (node.mode === 2 || node.mode === 4) return true;
  return node.type !== undefined && SKIPPED_NODE_TYPES.includes(node.type);
}

/**
 * Collects required executable node types from a ComfyUI workflow graph.
 * ComfyUI 워크플로우 그래프에서 필요한 실행 노드 타입을 수집함.
 */
function collectNodes(
  graph: WorkflowGraphObject,
  seen: Set<WorkflowGraphObject>,
  required: Map<string, string>,
  definitions: Map<string, WorkflowGraphObject>,
): void {
  if (seen.has(graph) || !graph.nodes) return;
  seen.add(graph);
  for (const node of graph.nodes) {
    if (node.type === undefined || isSkippedNode(node)) continue;
    const subgraph = definitions.get(node.type);
    if (subgraph) collectNodes(subgraph, seen, required, definitions);
    else required.set(node.type, String(node.id));
  }
}

interface ObjectInfoLoadContext {
  getJson: (path: string) => Promise<unknown>;
  createUrl: (path: string) => string;
}

/**
 * Fetches and validates one node type's object info definition from ComfyUI.
 * ComfyUI에서 단일 노드 타입의 객체 정보 정의를 가져와 검증함.
 */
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

/**
 * Loads only the node types referenced by a workflow, with bounded concurrency.
 * 제한된 동시성으로 워크플로우가 참조하는 노드 타입만 불러옴.
 *
 * @param workflow - Raw workflow JSON payload. 원시 워크플로우 JSON 페이로드.
 * @param getJson - JSON fetch callback for ComfyUI endpoints. ComfyUI 엔드포인트용 JSON 요청 콜백.
 * @param createUrl - URL builder for diagnostics. 진단용 URL 생성기.
 * @param onProgress - Optional progress callback. 선택적 진행률 콜백.
 * @returns Map of required node definitions. 필요한 노드 정의 맵.
 */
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
    collectNodes(parsedWorkflow.data, seen, required, definitions);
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

/**
 * Decodes one ComfyUI userdata list entry into its relative path.
 * ComfyUI userdata 목록 항목 하나를 상대 경로로 디코딩함.
 */
function resolveListEntryPath(entry: unknown): string | null {
  const parsed = workflowListEntrySchema.safeParse(entry);
  if (!parsed.success) return null;
  if (typeof parsed.data === "string") return parsed.data;
  if (Array.isArray(parsed.data)) {
    const parts = parsed.data.slice(1).join("/");
    return parsed.data[0] === parts ? parsed.data[0] : parsed.data.join("/");
  }
  return parsed.data.path;
}

/**
 * Decodes the three list formats provided by ComfyUI's userdata API.
 * ComfyUI userdata API가 제공하는 세 가지 목록 형식을 디코딩함.
 *
 * @param value - Raw JSON response value. 원시 JSON 응답 값.
 * @param url - Endpoint URL for diagnostics. 진단용 엔드포인트 URL.
 * @returns Sorted list of unique `.json` workflow paths. 정렬된 고유 `.json` 워크플로우 경로 목록.
 */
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

export interface FetchComfyWorkflowJsonOptions {
  timeoutMessage: string;
  timeoutMs: number;
  withTimeout: <T>(
    operation: (signal: AbortSignal) => Promise<T>,
    message: string,
  ) => Promise<T>;
}

/**
 * Fetches a finite JSON payload from ComfyUI using the bounded request helper.
 * 제한된 요청 헬퍼를 사용해 ComfyUI에서 유한 JSON 페이로드를 가져옴.
 *
 * @param url - Target ComfyUI endpoint URL. 대상 ComfyUI 엔드포인트 URL.
 * @param fetchJson - Platform-aware fetch function. 플랫폼 인식 fetch 함수.
 * @param options - Timeout configuration and wrapper. 타임아웃 설정 및 래퍼.
 * @returns Parsed JSON payload. 파싱된 JSON 페이로드.
 */
export async function fetchComfyWorkflowJsonBoundary(
  url: string,
  fetchJson: (
    url: string,
    options: GlobalFetchArgs,
  ) => ReturnType<typeof globalFetch>,
  options: FetchComfyWorkflowJsonOptions,
): Promise<unknown> {
  const { timeoutMessage, timeoutMs, withTimeout } = options;
  return withTimeout(async (signal) => {
    const response = await fetchJson(url, {
      method: "GET",
      abortSignal: signal,
      requestTimeoutMs: timeoutMs,
    });
    if (signal.aborted) throw new Error(timeoutMessage);
    if (!response.ok) {
      const detail =
        typeof response.data === "string" ? response.data.slice(0, 1000) : "";
      throw new Error(
        `ComfyUI HTTP ${response.status}: ${url}${detail ? `\n${detail}` : ""}`,
      );
    }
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
