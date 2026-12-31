// Adapted from Comfy-Org/ComfyUI_frontend, revision 6b0f2bd013fa16c33932085ba519cf8967b03fa7.
// Upstream source: src/utils/executionUtil.ts
import { z } from "zod";
import type { WorkflowGraph } from "./graph";
import {
  ExecutableNodeDTO,
  type ExecutableLGraphNode,
  type ExecutionId,
} from "./executableNodeDTO";
import { LGraphEventMode } from "./globalEnums";
import {
  comfyWidgetEntrySchema,
  type ComfyApiWorkflow,
  type ComfyPromptInputValue,
  type ComfyPromptInputValues,
  type ComfyPromptWidgetValue,
  type SerializedWorkflow,
} from "./types";
import { nodePackMetadata } from "./nodePackMetadata";
import { compressWidgetInputSlots } from "./litegraphUtil";

const curveWidgetWrapperSchema = z.object({
  __type__: z.literal("CURVE"),
  __value__: comfyWidgetEntrySchema,
});
const untypedWidgetWrapperSchema = z.object({
  __value__: z.array(comfyWidgetEntrySchema),
});

/**
 * Inverse of the wrapping applied during Export (API). Curve values carry a
 * type marker and may be objects; untyped wrappers are reserved for arrays so
 * ordinary objects containing a `__value__` property pass through unchanged.
 * Export (API) 시 적용된 래핑의 역연산. 커브 값은 타입 마커를 가지며 객체일 수 있고,
 * 타입 없는 래퍼는 배열 전용이므로 `__value__` 속성을 가진 일반 객체는 그대로 통과함.
 */
export function unwrapExportedWidgetValue(value: unknown): unknown {
  const curve = curveWidgetWrapperSchema.safeParse(value);
  if (curve.success) return curve.data.__value__;
  const wrapper = untypedWidgetWrapperSchema.safeParse(value);
  if (wrapper.success) {
    return wrapper.data.__value__;
  }

  return value;
}

/** Applies virtual-node side effects (e.g. PrimitiveNode propagation) in execution order. */
function applyVirtualNodeSideEffects(graph: WorkflowGraph): void {
  for (const node of graph.computeExecutionOrder(false)) {
    const innerNodes = node.getInnerNodes(
      new Map<ExecutionId, ExecutableLGraphNode>(),
    );
    for (const innerNode of innerNodes) {
      if (innerNode.isVirtualNode) innerNode.applyToGraph?.();
    }
  }
}

/** Removes editor-only `localized_name` metadata from serialized slots. */
function stripLocalizedNames(workflow: SerializedWorkflow): void {
  for (const node of workflow.nodes) {
    for (const slot of node.inputs ?? []) delete slot.localized_name;

    for (const slot of node.outputs ?? []) delete slot.localized_name;
  }
}

/** Builds the DTO map for all executable nodes, expanding subgraph instances. */
function buildNodeDtoMap(
  graph: WorkflowGraph,
): Map<ExecutionId, ExecutableLGraphNode> {
  const nodeDtoMap = new Map<ExecutionId, ExecutableLGraphNode>();
  for (const node of graph.computeExecutionOrder(false)) {
    const dto: ExecutableLGraphNode = new ExecutableNodeDTO(
      node,
      [],
      nodeDtoMap,
    );

    nodeDtoMap.set(dto.id, dto);

    if (
      node.mode === LGraphEventMode.NEVER ||
      node.mode === LGraphEventMode.BYPASS
    ) {
      continue;
    }

    for (const innerNode of dto.getInnerNodes()) {
      nodeDtoMap.set(innerNode.id, innerNode);
    }
  }
  return nodeDtoMap;
}

/**
 * By default, Array values are reserved to represent node connections.
 * We need to wrap the array as an object to avoid the misinterpretation
 * of the array as a node connection.
 * The backend automatically unwraps the object to an array during
 * execution.
 */
function wrapWidgetValue(
  value: unknown,
  type: string,
): ComfyPromptWidgetValue {
  if (type === "curve" && value != null) {
    return { __type__: "CURVE", __value__: value };
  }
  if (Array.isArray(value)) return { __value__: value };
  if (
    value === undefined ||
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  return { __value__: value };
}

/** Stores all widget values in the API prompt. */
async function collectWidgetInputs(
  node: ExecutableLGraphNode,
  entries: Array<[string, ComfyPromptInputValue]>,
): Promise<void> {
  // Note: widget.options.serialize controls prompt inclusion (checked here).
  // widget.serialize controls workflow persistence (checked by LGraphNode).
  for (let i = 0; i < node.widgets.length; i++) {
    const widget = node.widgets[i];
    if (!widget.name || widget.options.serialize === false) continue;

    const widgetValue = widget.serializeValue
      ? await widget.serializeValue(node, i)
      : widget.value;
    entries.push([widget.name, wrapWidgetValue(widgetValue, widget.type)]);
  }
}

/** Stores all node links in the API prompt. */
function collectLinkInputs(
  node: ExecutableLGraphNode,
  entries: Array<[string, ComfyPromptInputValue]>,
): void {
  for (let i = 0; i < node.inputs.length; i++) {
    const input = node.inputs[i];
    const resolvedInput = node.resolveInput(i);
    if (!resolvedInput) continue;

    // Resolved to an actual widget value rather than a node connection
    if (resolvedInput.widgetInfo) {
      const { value } = resolvedInput.widgetInfo;
      entries.push([input.name, wrapWidgetValue(value, "")]);
      continue;
    }

    entries.push([
      input.name,
      [resolvedInput.origin_id, resolvedInput.origin_slot],
    ]);
  }
}

/** Pack identity rides along so a re-imported prompt can offer install/locate for missing types. */
function buildNodeMeta(node: ExecutableLGraphNode) {
  const cnrId = nodePackMetadata.shape.cnr_id.safeParse(
    node.properties.cnr_id,
  ).data;
  const auxId = nodePackMetadata.shape.aux_id.safeParse(
    node.properties.aux_id,
  ).data;
  const packVersion = nodePackMetadata.shape.ver.safeParse(
    node.properties.ver,
  ).data;
  return {
    title: node.title,
    // Ignored by the backend.
    ...(cnrId && { cnr_id: cnrId }),
    ...(auxId && { aux_id: auxId }),
    ...(packVersion && { ver: packVersion }),
  };
}

/** Builds the API prompt for all executable nodes, in execution order. */
async function buildApiWorkflow(
  nodeDtoMap: Map<ExecutionId, ExecutableLGraphNode>,
): Promise<ComfyApiWorkflow> {
  const output: ComfyApiWorkflow = {};
  // Process nodes in order of execution
  for (const node of nodeDtoMap.values()) {
    // Don't serialize muted nodes
    if (
      node.isVirtualNode ||
      node.mode === LGraphEventMode.NEVER ||
      node.mode === LGraphEventMode.BYPASS
    ) {
      continue;
    }

    const entries: Array<[string, ComfyPromptInputValue]> = [];
    await collectWidgetInputs(node, entries);
    collectLinkInputs(node, entries);

    output[node.id] = {
      inputs: Object.fromEntries(entries),
      // TODO(huchenlei): Filter out all nodes that cannot be mapped to a
      // comfyClass.
      class_type: node.comfyClass,
      _meta: buildNodeMeta(node),
    };
  }
  return output;
}

const comfyApiLinkSchema = z.tuple([z.string(), z.number()]);

/** Removes inputs connected to removed nodes. */
function pruneDanglingInputs(output: ComfyApiWorkflow): void {
  for (const nodeId of Object.keys(output)) {
    const node = output[nodeId];
    const kept: Array<[string, ComfyPromptInputValue]> = [];
    for (const [key, value] of Object.entries(node.inputs)) {
      const link = comfyApiLinkSchema.safeParse(value);
      if (!link.success || Object.hasOwn(output, link.data[0])) {
        kept.push([key, value]);
      }
    }
    const inputs: ComfyPromptInputValues = Object.fromEntries(kept);
    node.inputs = inputs;
  }
}

/**
 * Converts the current graph workflow for sending to the API.
 * 현재 그래프 워크플로를 API 전송용 형식으로 변환함.
 * @remarks Node widgets are updated before serialization to prepare queueing.
 * 대기열 등록 준비를 위해 직렬화 전에 노드 위젯을 갱신함.
 *
 * @param graph - The graph to convert. 변환할 그래프.
 * @param options - Conversion options (`sortNodes`: whether to sort nodes by execution order).
 * 변환 옵션(`sortNodes`: 실행 순서대로 노드 정렬 여부).
 * @returns The workflow and node links. 워크플로와 노드 링크.
 */
export const graphToPrompt = async (
  graph: WorkflowGraph,
  options: { sortNodes?: boolean } = {},
): Promise<{ workflow: SerializedWorkflow; output: ComfyApiWorkflow }> => {
  const { sortNodes = false } = options;

  applyVirtualNodeSideEffects(graph);

  const workflow = graph.serialize({ sortNodes });

  // Remove localized_name from the workflow
  stripLocalizedNames(workflow);

  compressWidgetInputSlots(workflow);

  const nodeDtoMap = buildNodeDtoMap(graph);

  const output = await buildApiWorkflow(nodeDtoMap);

  // Remove inputs connected to removed nodes
  pruneDanglingInputs(output);

  return { workflow, output };
};