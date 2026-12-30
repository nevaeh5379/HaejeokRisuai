/** Headless loader for persisted ComfyUI workflows and subgraph instances. */
import { z } from "zod";
import {
  ExecutableNodeDTO,
  type ExecutableLGraphNode,
  type ExecutionId,
} from "./executableNodeDTO";
import { LGraphEventMode } from "./globalEnums";
import type {
  InputSpec,
  NamedWidgetValues,
  NodeId,
  ObjectInfo,
  SerializedGraph,
  SerializedLink,
  SerializedNode,
  SerializedNodeProperties,
  SerializedWorkflow,
  Slot,
  SlotType,
  Widget,
} from "./types";
import { widgetValueStore } from "./widgetValueStore";

export class WorkflowLink implements SerializedLink {
  id: NodeId;
  origin_id: NodeId;
  origin_slot: number;
  target_id: NodeId;
  target_slot: number;
  type: SlotType;
  readonly originIsIoNode: boolean;
  constructor(
    value: SerializedLink | [NodeId, NodeId, number, NodeId, number, SlotType],
    graph: WorkflowGraph,
  ) {
    const data = Array.isArray(value)
      ? {
          id: value[0],
          origin_id: value[1],
          origin_slot: value[2],
          target_id: value[3],
          target_slot: value[4],
          type: value[5],
        }
      : value;
    this.id = data.id;
    this.origin_id = data.origin_id;
    this.origin_slot = data.origin_slot;
    this.target_id = data.target_id;
    this.target_slot = data.target_slot;
    this.type = data.type;
    this.originIsIoNode =
      String(this.origin_id) === String(graph.source.inputNode?.id ?? -10);
  }
  resolve(graph: WorkflowGraph) {
    return {
      link: this,
      inputNode: graph.getNodeById(this.target_id),
      outputNode: graph.getNodeById(this.origin_id),
    };
  }
}

/** Parsed `proxyWidgets` entry: target node id and widget name. */
type ProxyWidgetTarget = { nodeId: NodeId; name: string };

/** Saved widget value sources: positional array and/or named map. */
type WidgetSources = {
  values: SerializedNode["widgets_values"];
  named: NamedWidgetValues | undefined;
};

type ObjectInfoEntry = NonNullable<ObjectInfo[string]>;

const namedWidgetValuesSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.null()]),
);

/** Parses one untrusted `proxyWidgets` entry; malformed entries are skipped. */
function parseProxyTarget(target: unknown): ProxyWidgetTarget | null {
  if (!Array.isArray(target) || target.length < 2) return null;
  const nodeId: unknown = target[0];
  const name: unknown = target[1];
  if (typeof nodeId !== "string" && typeof nodeId !== "number") return null;
  if (typeof name !== "string") return null;
  return { nodeId, name };
}

/**
 * Saved widget metadata distinguishes value inputs from link-only sockets.
 * Older workflows omit widget sockets, so retain their saved values too.
 */
function shouldSkipWidgetSlot(
  hasNamedValue: boolean,
  slot: Slot | undefined,
  hasPositionalValue: boolean,
  hasDefault: boolean,
): boolean {
  if (slot?.widget) return false;
  if (slot) return !hasNamedValue;
  return !hasNamedValue && !hasPositionalValue && !hasDefault;
}

function isSeedControlWidget(
  type: string | string[],
  name: string,
  options: InputSpec[1],
): boolean {
  return (
    type === "INT" &&
    Boolean(
      options?.control_after_generate ?? ["seed", "noise_seed"].includes(name),
    )
  );
}

function resolveWidgetValue(
  sources: WidgetSources,
  name: string,
  index: number,
  fallback: unknown,
): unknown {
  const { named, values } = sources;
  if (named && Object.hasOwn(named, name)) {
    return Object.getOwnPropertyDescriptor(named, name)?.value;
  }
  if (Array.isArray(values)) {
    const positional: unknown = values[index];
    return positional;
  }
  return fallback;
}

function applyProxyWidgetValue(
  graph: WorkflowGraph,
  nodeId: NodeId,
  name: string,
  value: unknown,
): void {
  const widget = graph
    .getNodeById(nodeId)
    ?.widgets.find((item) => item.name === name);
  if (widget) widget.value = value;
}

export class WorkflowNode {
  readonly id: NodeId;
  readonly type: string;
  readonly title: string;
  readonly mode: LGraphEventMode;
  readonly comfyClass: string;
  readonly properties: SerializedNodeProperties;
  readonly inputs: Slot[];
  readonly outputs: Slot[];
  readonly widgets: Widget[] = [];
  readonly isVirtualNode: boolean;
  subgraph?: WorkflowGraph;
  applyToGraph?: () => void;
  resolveVirtualOutput?: (
    slot: number,
  ) => { node: WorkflowNode; slot: number } | undefined;

  constructor(
    readonly source: SerializedNode,
    readonly graph: WorkflowGraph,
    info: ObjectInfo,
    ancestors: Set<string>,
  ) {
    this.id = source.id;
    this.type = source.type;
    this.title = source.title ?? source.type;
    this.mode = source.mode ?? LGraphEventMode.ALWAYS;
    this.comfyClass = source.type;
    this.properties = source.properties ?? {};
    this.inputs = (source.inputs ?? []).map((slot) => ({
      ...slot,
      type: slot.type ?? "*",
    }));
    this.outputs = (source.outputs ?? []).map((slot) => ({
      ...slot,
      type: slot.type ?? "*",
    }));
    this.isVirtualNode = [
      "PrimitiveNode",
      "Reroute",
      "Note",
      "MarkdownNote",
    ].includes(source.type);

    const definition = graph.definitions.get(source.type);
    if (definition) {
      this.isVirtualNode = true;
      this.initSubgraph(definition, info, ancestors);
      return;
    }
    if (source.type === "PrimitiveNode") {
      this.initPrimitiveNode();
      return;
    }
    if (this.shouldSkipWidgetInit()) return;

    this.initWidgets(info[this.type]);
  }

  /** Expands a subgraph definition into a nested graph with recursion guard. */
  private initSubgraph(
    definition: SerializedGraph,
    info: ObjectInfo,
    ancestors: Set<string>,
  ): void {
    if (ancestors.has(this.type)) {
      throw new Error(`Recursive subgraph: ${this.type}`);
    }
    const subgraph = new WorkflowGraph(
      definition,
      info,
      this.graph.rootGraph,
      new Set([...ancestors, this.type]),
    );
    this.subgraph = subgraph;
    this.restoreSubgraphWidgets(subgraph);
  }

  private initPrimitiveNode(): void {
    const values = this.source.widgets_values;
    if (!Array.isArray(values) || !values.length) {
      throw new Error(`Primitive node ${this.id} has no saved value.`);
    }
    const savedValue: unknown = values[0];
    this.applyToGraph = () => this.propagatePrimitive(savedValue);
  }

  /** Virtual and inactive nodes never hydrate backend widgets. */
  private shouldSkipWidgetInit(): boolean {
    return (
      this.isVirtualNode ||
      this.mode === LGraphEventMode.NEVER ||
      this.mode === LGraphEventMode.BYPASS
    );
  }

  private resolveNamedValues(
    values: SerializedNode["widgets_values"],
  ): NamedWidgetValues | undefined {
    if (this.source.widgets_values_named) {
      return this.source.widgets_values_named;
    }
    const parsed = namedWidgetValuesSchema.safeParse(values);
    return parsed.success ? parsed.data : undefined;
  }

  private initWidgets(def: ObjectInfoEntry | undefined): void {
    if (!def?.input) {
      throw new Error(
        `Node ${this.id} (${this.type}) is missing from ComfyUI /object_info.`,
      );
    }
    const values = this.source.widgets_values;
    const sources: WidgetSources = {
      values,
      named: this.resolveNamedValues(values),
    };
    let index = 0;
    for (const group of ["required", "optional"] as const) {
      const specs = def.input[group] ?? {};
      const names = def.input_order?.[group] ?? Object.keys(specs);
      for (const name of names) {
        const spec = specs[name];
        if (!spec) continue;
        index = this.addWidgetFromSpec(name, spec, sources, index);
      }
    }
    // Extra workflow-only widgets (e.g. image previews on VAEDecode) are not
    // backend inputs and must not make a valid backend node unconvertible.
  }

  /** Hydrates one widget from its spec; returns the next positional index. */
  private addWidgetFromSpec(
    name: string,
    spec: InputSpec,
    sources: WidgetSources,
    index: number,
  ): number {
    const { values } = sources;
    const [type, options] = spec;
    if (options?.forceInput) return index;
    const slot = this.inputs.find(
      (input) => input.name === name || input.widget?.name === name,
    );
    const hasNamedValue =
      !!sources.named && Object.hasOwn(sources.named, name);
    const hasPositionalValue =
      Array.isArray(values) && index < values.length;
    const hasDefault = Object.hasOwn(options ?? {}, "default");
    if (
      shouldSkipWidgetSlot(hasNamedValue, slot, hasPositionalValue, hasDefault)
    ) {
      return index;
    }
    const value = resolveWidgetValue(
      sources,
      name,
      index,
      options?.default,
    );
    let next = index + 1;
    if (isSeedControlWidget(type, name, options)) next++;
    this.widgets.push({
      name,
      type: Array.isArray(type) ? "combo" : type.toLowerCase(),
      value,
      options: {},
    });
    return next;
  }

  isSubgraphNode(): boolean {
    return !!this.subgraph;
  }

  getInnerNodes(
    map: Map<ExecutionId, ExecutableLGraphNode>,
    path: readonly NodeId[] = [],
  ): ExecutableLGraphNode[] {
    if (!this.subgraph) {
      return [new ExecutableNodeDTO(this, path, map, this.graph.owner)];
    }
    const dto = new ExecutableNodeDTO(this, path, map, this.graph.owner);
    map.set(dto.id, dto);
    const inner: ExecutableLGraphNode[] = [];
    for (const node of this.subgraph.computeExecutionOrder(false)) {
      const children = node.getInnerNodes(map, [...path, this.id]);
      for (const child of children) map.set(child.id, child);
      inner.push(...children);
    }
    return inner;
  }

  getInputLink(slot: number) {
    const id = this.inputs[slot]?.link;
    return id == null ? undefined : this.graph.getLink(id);
  }

  resolveSubgraphOutputLink(slot: number) {
    const graph = this.subgraph;
    if (!graph) return;
    const outputId = graph.source.outputNode?.id ?? -20;
    const link = [...graph.links.values()].find(
      (item) =>
        String(item.target_id) === String(outputId) &&
        item.target_slot === slot,
    );
    return link?.resolve(graph);
  }

  private propagatePrimitive(
    value: unknown,
    visited = new Set<WorkflowNode>(),
  ) {
    if (visited.has(this)) {
      throw new Error("Workflow contains a cyclic virtual connection.");
    }
    visited.add(this);
    for (const link of this.graph.links.values()) {
      if (String(link.origin_id) !== String(this.id)) continue;
      const target = this.graph.getNodeById(link.target_id);
      if (!target) continue;
      if (target.type === "Reroute") {
        target.propagatePrimitive(value, new Set(visited));
        continue;
      }
      const slot = target.inputs[link.target_slot];
      const widget = target.widgets.find(
        (item) => item.name === (slot.widget?.name ?? slot.name),
      );
      if (widget) widget.value = value;
    }
  }

  private restoreSubgraphWidgets(graph: WorkflowGraph): void {
    graph.owner = this;
    const proxy = this.properties.proxyWidgets;
    const values = this.source.widgets_values;
    if (!Array.isArray(proxy) || !Array.isArray(values)) return;
    for (let index = 0; index < proxy.length; index += 1) {
      const target: unknown = proxy[index];
      const parsed = parseProxyTarget(target);
      if (!parsed) continue;
      const value: unknown = values[index];
      if (String(parsed.nodeId) === "-1") {
        this.attachRootProxyWidget(graph, parsed.name, value);
      } else {
        applyProxyWidgetValue(graph, parsed.nodeId, parsed.name, value);
      }
    }
  }

  /** Registers a promoted widget on the subgraph instance itself (`-1` id). */
  private attachRootProxyWidget(
    graph: WorkflowGraph,
    name: string,
    value: unknown,
  ): void {
    const slot =
      this.inputs.find((item) => item.name === name) ?? {
        name,
        type: "*",
        link: null,
      };
    if (!this.inputs.includes(slot)) this.inputs.push(slot);
    const widget = {
      name,
      type: "unknown",
      value,
      options: { serialize: false },
    };
    const id = `${graph.rootGraph.id}:${graph.instanceId}:${name}`;
    slot.widgetId = id;
    widgetValueStore.setWidget(id, widget);
    graph.rootGraph.widgetIds.add(id);
  }
}

let nextInstanceId = 0;
export class WorkflowGraph {
  readonly id: string;
  readonly instanceId = ++nextInstanceId;
  readonly rootGraph: WorkflowGraph;
  readonly definitions: Map<string, SerializedGraph>;
  readonly nodes: WorkflowNode[];
  readonly links = new Map<string, WorkflowLink>();
  readonly widgetIds = new Set<string>();
  owner?: WorkflowNode;

  constructor(
    readonly source: SerializedGraph,
    info: ObjectInfo,
    root?: WorkflowGraph,
    ancestors = new Set<string>(),
  ) {
    if (!Array.isArray(source.nodes) || !Array.isArray(source.links)) {
      throw new Error("Workflow nodes or links are missing.");
    }
    this.id = source.id ?? `workflow-${this.instanceId}`;
    this.rootGraph = root ?? this;
    this.definitions = new Map(root?.definitions);
    this.collectDefinitions();
    this.registerLinks();
    try {
      this.nodes = source.nodes.map((node) =>
        new WorkflowNode(node, this, info, ancestors),
      );
    } catch (cause) {
      if (!root) this.dispose();
      throw cause;
    }
  }

  private collectDefinitions(): void {
    for (const def of this.source.definitions?.subgraphs ?? []) {
      if (def.id) this.definitions.set(def.id, def);
    }
  }

  private registerLinks(): void {
    for (const data of this.source.links) {
      const link = new WorkflowLink(data, this);
      this.links.set(String(link.id), link);
    }
  }

  getLink(id: NodeId) {
    return this.links.get(String(id));
  }
  getNodeById(id: NodeId) {
    return this.nodes.find((node) => String(node.id) === String(id));
  }
  computeExecutionOrder(onlyOnExecute: boolean) {
    void onlyOnExecute;
    return [...this.nodes].sort(
      (a, b) => (a.source.order ?? 0) - (b.source.order ?? 0),
    );
  }
  serialize(options?: { sortNodes?: boolean }): SerializedWorkflow {
    void options;
    const snapshot = structuredClone(this.source);
    // The root workflow format uses link tuples, unlike subgraph definitions.
    return {
      ...snapshot,
      links: [...this.links.values()].map((link) => [
        link.id,
        link.origin_id,
        link.origin_slot,
        link.target_id,
        link.target_slot,
        link.type,
      ]),
    };
  }
  dispose() {
    for (const id of this.widgetIds) widgetValueStore.deleteWidget(id);
    this.widgetIds.clear();
  }
}