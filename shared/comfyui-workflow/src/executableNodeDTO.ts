// Adapted from Comfy-Org/ComfyUI_frontend, revision 6b0f2bd013fa16c33932085ba519cf8967b03fa7.
// Upstream source: src/lib/litegraph/src/subgraph/ExecutableNodeDTO.ts
import { inputLinkId } from "./slotLinks";
import type { WorkflowGraph, WorkflowLink, WorkflowNode } from "./graph";
import type { NodeId, SlotType, ComfyJsonValue } from "./types";
import {
  InvalidLinkError,
  RecursionError,
  SlotIndexError,
} from "./errors";
import { widgetValueStore } from "./widgetValueStore";
import { LGraphEventMode } from "./globalEnums";
import { LiteGraph } from "./connection";

export type ExecutionId = string;

/**
 * Interface describing the data transfer objects used when compiling a graph for execution.
 */
export type ExecutableLGraphNode = Omit<
  ExecutableNodeDTO,
  "graph" | "node" | "subgraphNode"
>;

/**
 * The end result of resolving a DTO input.
 * When a widget value is returned, {@link widgetInfo} is present and {@link origin_slot} is `-1`.
 */
type ResolvedInput = {
  /** DTO for the node that the link originates from. */
  node: ExecutableLGraphNode;
  /** Full unique execution ID of the node that the link originates from. In the case of a widget value, this is the ID of the subgraph node. */
  origin_id: ExecutionId;
  /** The slot index of the output on the node that the link originates from. `-1` when widget value is set. */
  origin_slot: number;
  /** Boxed widget value (e.g. for widgets). If this box is `undefined`, then an input link is connected, and widget values from the subgraph node are ignored. */
  widgetInfo?: { value: ComfyJsonValue | undefined };
};

/** Both candidate types must be valid connection partners for the target type. */
function matchesConnection(
  candidate: SlotType,
  outputType: SlotType,
  targetType: SlotType,
): boolean {
  return (
    LiteGraph.isValidConnection(candidate, outputType) &&
    LiteGraph.isValidConnection(candidate, targetType)
  );
}

/**
 * Concrete implementation of {@link ExecutableLGraphNode}.
 * @remarks This is the class that is used to create the data transfer objects for executable nodes.
 */
export class ExecutableNodeDTO implements ExecutableLGraphNode {
  applyToGraph?(
    ...args: Parameters<NonNullable<typeof this.node.applyToGraph>>
  ): ReturnType<NonNullable<typeof this.node.applyToGraph>>;

  /** The graph that this node is a part of. */
  readonly graph: WorkflowGraph;

  inputs: { linkId: NodeId | null; name: string; type: SlotType }[];

  /** Backing field for {@link id}. */
  private _id: ExecutionId;

  /**
   * The path to the actual node through subgraph instances, represented as a list of all subgraph node IDs (instances),
   * followed by the actual original node ID within the subgraph. Each segment is separated by `:`.
   *
   * e.g. `1:2:3`:
   * - `1` is the node ID of the first subgraph node in the parent workflow
   * - `2` is the node ID of the second subgraph node in the first subgraph
   * - `3` is the node ID of the actual node in the subgraph definition
   */
  get id() {
    return this._id;
  }

  get type() {
    return this.node.type;
  }

  get title() {
    return this.node.title;
  }

  get mode() {
    return this.node.mode;
  }

  get comfyClass() {
    return this.node.comfyClass;
  }

  // fallow-ignore-next-line unused-class-member
  get properties() {
    return this.node.properties;
  }

  get isVirtualNode() {
    return this.node.isVirtualNode;
  }

  get widgets() {
    return this.node.widgets;
  }

  get subgraphId() {
    return this.subgraphNode?.subgraph?.id;
  }

  constructor(
    /** The actual node that this DTO wraps. */
    readonly node: WorkflowNode,
    /** A list of subgraph instance node IDs from the root graph to the containing instance. @see {@link id} */
    readonly subgraphNodePath: readonly NodeId[],
    /** A flattened map of all DTOs in this node network. Subgraph instances have been expanded into their inner nodes. */
    readonly nodesByExecutionId: Map<ExecutionId, ExecutableLGraphNode>,
    /** The actual subgraph instance that contains this node, otherwise undefined. */
    readonly subgraphNode?: WorkflowNode,
  ) {
    // Set the internal ID of the DTO
    this._id = [...this.subgraphNodePath, this.node.id].join(":");
    this.graph = node.graph;
    this.inputs = this.node.inputs.map((x, index) => ({
      linkId: inputLinkId(node.graph, node.id, index) ?? null,
      name: x.name,
      type: x.type ?? "*",
    }));

    // Only create a wrapper if the node has an applyToGraph method
    if (this.node.applyToGraph) {
      this.applyToGraph = (...args) => this.node.applyToGraph?.(...args);
    }
  }

  /** Returns either the DTO itself, or the DTOs of the inner nodes of the subgraph. */
  getInnerNodes(): ExecutableLGraphNode[] {
    return this.node.isSubgraphNode()
      ? this.node.getInnerNodes(this.nodesByExecutionId, this.subgraphNodePath)
      : [this];
  }

  /** Throws when the unique resolution ID was already visited, guarding against infinite recursion. */
  private guardRecursion(
    uniqueId: string,
    direction: "input" | "output",
    slot: number,
    visited: Set<string>,
  ): void {
    if (!visited.has(uniqueId)) return;
    const nodeInfo = `${this.node.id}${this.node.title ? ` (${this.node.title})` : ""}`;
    const pathInfo =
      this.subgraphNodePath.length > 0
        ? ` at path ${this.subgraphNodePath.join(":")}`
        : "";
    throw new RecursionError(
      `Circular reference detected while resolving ${direction} ${slot} of node ${nodeInfo}${pathInfo}. ` +
        `This creates an infinite loop in link resolution. UniqueID: [${uniqueId}]`,
    );
  }

  /**
   * Resolves the executable node and link IDs for a given input slot.
   * 지정한 입력 슬롯의 실행 노드 및 링크 ID를 해석함.
   * @param slot - The slot index of the input. 입력 슬롯 인덱스.
   * @param visited - Leave empty unless overriding this method.
   * A set of unique IDs used to guard against infinite recursion;
   * pass this set on all recursive calls when overriding.
   * 메서드를 재정의하지 않는 한 비워 두는 매개변수.
   * 무한 재귀를 방지하기 위한 고유 ID 집합이며, 재정의 시 모든 재귀 호출에 전달함.
   * @returns The node and the origin ID / slot index of the output. 노드와 출력의 원본 ID 및 슬롯 인덱스.
   */
  resolveInput(
    slot: number,
    visited = new Set<string>(),
    type?: SlotType,
  ): ResolvedInput | undefined {
    const uniqueId = `${this.subgraphNode?.subgraph?.id}:${this.node.id}[I]${slot}`;
    this.guardRecursion(uniqueId, "input", slot, visited);
    visited.add(uniqueId);

    const input = this.inputs.at(slot);
    if (!input) {
      throw new SlotIndexError(
        `No input found for flattened id [${this.id}] slot [${slot}]`,
      );
    }

    // Nothing connected
    if (input.linkId == null) return;

    const link = this.graph.getLink(input.linkId);
    if (!link) {
      throw new InvalidLinkError(
        `No link found in parent graph for id [${this.id}] slot [${slot}] ${input.name}`,
      );
    }

    const { subgraphNode } = this;

    // Link goes up and out of this subgraph
    if (subgraphNode && link.originIsIoNode) {
      return this.resolveInputFromIoNode(
        link,
        input.name,
        subgraphNode,
        visited,
      );
    }

    // Not part of a subgraph; use the original link
    const outputNodeDto = this.resolveOutputDtoForNode(
      link.origin_id,
      slot,
      input.name,
    );

    return outputNodeDto.resolveOutput(
      link.origin_slot,
      type ?? input.type,
      visited,
    );
  }

  /** Looks up the DTO for the node a resolved input link originates from. */
  private resolveOutputDtoForNode(
    originId: NodeId,
    slot: number,
    inputName: string,
  ): ExecutableLGraphNode {
    const outputNode = this.graph.getNodeById(originId);
    if (!outputNode) {
      throw new InvalidLinkError(
        `No input node found for id [${this.id}] slot [${slot}] ${inputName}`,
      );
    }

    const outputNodeExecutionId: ExecutionId = [
      ...this.subgraphNodePath,
      outputNode.id,
    ].join(":");
    const outputNodeDto = this.nodesByExecutionId.get(outputNodeExecutionId);
    if (!outputNodeDto) {
      throw new Error(
        `No output node DTO found for id [${outputNodeExecutionId}]`,
      );
    }

    return outputNodeDto;
  }

  /** Resolves an input whose link leaves through the enclosing subgraph IO node. */
  private resolveInputFromIoNode(
    link: WorkflowLink,
    inputName: string,
    subgraphNode: WorkflowNode,
    visited: Set<string>,
  ): ResolvedInput | undefined {
    const subgraphNodeInput = subgraphNode.inputs.at(link.origin_slot);
    if (!subgraphNodeInput) {
      throw new SlotIndexError(
        `No input found for slot [${link.origin_slot}] ${inputName}`,
      );
    }

    // Nothing connected
    const linkId =
      inputLinkId(subgraphNode.graph, subgraphNode.id, link.origin_slot) ??
      null;
    if (linkId === null) {
      const id = subgraphNodeInput.widgetId;
      if (!id) return;

      return {
        node: this,
        origin_id: this.id,
        origin_slot: -1,
        widgetInfo: { value: widgetValueStore.getWidget(id)?.value },
      };
    }

    const outerLink = subgraphNode.graph.getLink(linkId);
    if (!outerLink) {
      throw new InvalidLinkError(
        `No outer link found for slot [${link.origin_slot}] ${inputName}`,
      );
    }

    const subgraphNodeExecutionId: ExecutionId =
      this.subgraphNodePath.join(":");
    const subgraphNodeDto = this.nodesByExecutionId.get(
      subgraphNodeExecutionId,
    );
    if (!subgraphNodeDto) {
      throw new Error(
        `No subgraph node DTO found for id [${subgraphNodeExecutionId}]`,
      );
    }

    return subgraphNodeDto.resolveInput(outerLink.target_slot, visited);
  }

  /**
   * Determines whether this output is a valid endpoint for a link (non-virtual, non-bypass).
   * 이 출력이 링크의 유효한 종단점인지(가상 노드 및 바이패스 제외) 판별함.
   * @param slot - The slot index of the output. 출력 슬롯 인덱스.
   * @param type - The type of the input. 입력 타입.
   * @param visited - A set of unique IDs to guard against infinite recursion. See {@link resolveInput}.
   * 무한 재귀를 방지하기 위한 고유 ID 집합. {@link resolveInput} 참조.
   * @returns The node and the origin ID / slot index of the output. 노드와 출력의 원본 ID 및 슬롯 인덱스.
   */
  resolveOutput(
    slot: number,
    type: SlotType,
    visited: Set<string>,
  ): ResolvedInput | undefined {
    const uniqueId = `${this.subgraphNode?.subgraph?.id}:${this.node.id}[O]${slot}`;
    this.guardRecursion(uniqueId, "output", slot, visited);
    visited.add(uniqueId);

    // Muted nodes produce no output
    if (this.mode === LGraphEventMode.NEVER) return;

    // Upstreamed: Bypass nodes are bypassed using the first input with matching type
    if (this.mode === LGraphEventMode.BYPASS) {
      return this.resolveBypassOutput(slot, type, visited);
    }

    const { node } = this;
    if (node.isSubgraphNode()) {
      return this._resolveSubgraphOutput(slot, type, visited);
    }

    if (node.isVirtualNode) {
      return this.resolveVirtualNodeOutput(slot, type, visited);
    }

    return {
      node: this,
      origin_id: this.id,
      origin_slot: slot,
    };
  }

  /** Bypass nodes are bypassed using the first input with a matching type. */
  private resolveBypassOutput(
    slot: number,
    type: SlotType,
    visited: Set<string>,
  ): ResolvedInput | undefined {
    // Bypass nodes by finding first input with matching type
    const matchingIndex = this._getBypassSlotIndex(slot, type);

    // No input types match - bypass not possible
    if (matchingIndex === -1) {
      console.warn(
        `[ExecutableNodeDTO.resolveOutput] No input types match type [${type}] for id [${this.id}] slot [${slot}]`,
        this,
      );
      return;
    }

    return this.resolveInput(matchingIndex, visited);
  }

  /** Resolves the output of a cross-graph virtual node (e.g. Set/Get, Reroute). */
  private resolveVirtualNodeOutput(
    slot: number,
    type: SlotType,
    visited: Set<string>,
  ): ResolvedInput | undefined {
    // Cross-graph virtual nodes (e.g. Set/Get) resolve their source directly.
    const virtualSource = this.node.resolveVirtualOutput?.(slot);
    if (virtualSource) {
      const inputNodeDto = [...this.nodesByExecutionId.values()].find(
        (dto) =>
          dto instanceof ExecutableNodeDTO && dto.node === virtualSource.node,
      );
      if (!inputNodeDto) {
        throw new Error(
          `No DTO found for virtual source node [${virtualSource.node.id}]`,
        );
      }

      return inputNodeDto.resolveOutput(virtualSource.slot, type, visited);
    }

    const virtualLink = this.node.getInputLink(slot);
    if (virtualLink) {
      const { inputNode } = virtualLink.resolve(this.graph);
      if (!inputNode) {
        throw new InvalidLinkError(
          `Virtual node failed to resolve parent [${this.id}] slot [${slot}]`,
        );
      }

      const inputNodeExecutionId: ExecutionId = [
        ...this.subgraphNodePath,
        inputNode.id,
      ].join(":");
      const inputNodeDto = this.nodesByExecutionId.get(inputNodeExecutionId);
      if (!inputNodeDto) {
        throw new Error(`No input node DTO found for id [${inputNode.id}]`);
      }

      return inputNodeDto.resolveInput(
        virtualLink.target_slot,
        visited,
        type,
      );
    }

    // Virtual nodes without a matching input should be discarded.
    return;
  }

  /**
   * Finds the index of the input slot on this node that matches the given output {@link slot} index.
   * Used when bypassing nodes.
   * 주어진 출력 {@link slot} 인덱스에 대응하는 입력 슬롯 인덱스를 찾음. 노드를 바이패스할 때 사용함.
   * @param slot - The output slot index on this node. 이 노드의 출력 슬롯 인덱스.
   * @param type - The type of the final target input (so type list matches are accurate). 최종 대상 입력 타입(타입 목록 매칭 정확도용).
   * @returns The index of the input slot on this node, otherwise `-1`. 이 노드의 입력 슬롯 인덱스, 없으면 `-1`.
   */
  private _getBypassSlotIndex(slot: number, type: SlotType) {
    const { inputs } = this;
    const oppositeInput = inputs.at(slot);
    const oppositeType = oppositeInput?.type ?? "*";
    const outputType = this.node.outputs[slot].type ?? "*";

    // Any type short circuit - match slot ID, fallback to first slot
    if (type === "*" || type === "") return inputs.length > slot ? slot : 0;

    // Prefer input with the same slot ID
    if (
      oppositeInput &&
      matchesConnection(oppositeType, outputType, type)
    ) {
      return slot;
    }

    // Preserve legacy behaviour; use exact match first.
    const exactMatch = inputs.findIndex((input) => input.type === type);
    if (exactMatch !== -1) return exactMatch;

    // Find first matching slot - prefer exact type
    return inputs.findIndex((input) =>
      matchesConnection(input.type, outputType, type),
    );
  }

  /**
   * Resolves the link inside a subgraph node, from the subgraph IO node to the node inside the subgraph.
   * 서브그래프 IO 노드에서 서브그래프 내부 노드로 이어지는 링크를 해석함.
   * @param slot - The slot index of the output on the subgraph node. 서브그래프 노드의 출력 슬롯 인덱스.
   * @param visited - A set of unique IDs to guard against infinite recursion. See {@link resolveInput}.
   * 무한 재귀를 방지하기 위한 고유 ID 집합. {@link resolveInput} 참조.
   * @returns A DTO for the node, and the origin ID / slot index of the output. 노드 DTO와 출력의 원본 ID 및 슬롯 인덱스.
   */
  private _resolveSubgraphOutput(
    slot: number,
    type: SlotType,
    visited: Set<string>,
  ): ResolvedInput | undefined {
    const { node } = this;
    const output = node.outputs.at(slot);

    if (!output) {
      throw new SlotIndexError(
        `No output found for flattened id [${this.id}] slot [${slot}]`,
      );
    }
    if (!node.isSubgraphNode()) {
      throw new TypeError(`Node is not a subgraph node: ${node.id}`);
    }

    // Link inside the subgraph
    const innerResolved = node.resolveSubgraphOutputLink(slot);
    if (!innerResolved) return;

    const innerNode = innerResolved.outputNode;
    if (!innerNode) {
      throw new Error(
        `No output node found for id [${this.id}] slot [${slot}] ${output.name}`,
      );
    }

    // Recurse into the subgraph
    const innerNodeExecutionId: ExecutionId = [
      ...this.subgraphNodePath,
      node.id,
      innerNode.id,
    ].join(":");
    const innerNodeDto = this.nodesByExecutionId.get(innerNodeExecutionId);
    if (!innerNodeDto) {
      throw new Error(
        `No inner node DTO found for id [${innerNodeExecutionId}]`,
      );
    }

    return innerNodeDto.resolveOutput(
      innerResolved.link.origin_slot,
      type,
      visited,
    );
  }
}