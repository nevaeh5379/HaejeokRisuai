export type NodeId = string | number;
export type SlotType = string | number;

export type ComfyWidgetValue = string | number | boolean | null;
export type NamedWidgetValues = Record<string, ComfyWidgetValue>;

/**
 * Serialized API prompt input value, including widget wrappers and node links.
 * 위젯 래퍼와 노드 링크를 포함하는 직렬화된 API 프롬프트 입력 값.
 */
export type ComfyPromptLink = readonly [string, number];
export type ComfyPromptWidgetValue =
  | ComfyWidgetValue
  | undefined
  | { readonly __value__: unknown }
  | { readonly __type__: "CURVE"; readonly __value__: unknown };
export type ComfyPromptInputValue =
  | ComfyPromptWidgetValue
  | ComfyPromptLink;
export type ComfyPromptInputValues = Record<
  string,
  ComfyPromptInputValue
>;

/**
 * Persisted node properties. Only fields read by this package are declared;
 * arbitrary ComfyUI/plugin properties stay in the serialized JSON snapshot.
 * 이 패키지에서 읽는 필드만 선언하며, 임의의 ComfyUI/플러그인 속성은 직렬화된 JSON 스냅샷에 그대로 유지됨.
 */
export interface SerializedNodeProperties {
  proxyWidgets?: readonly (readonly [NodeId, string])[];
  cnr_id?: string;
  aux_id?: string;
  ver?: string;
}

export type ComfyInputDefaultValue =
  | ComfyWidgetValue
  | readonly ComfyWidgetValue[]
  | object;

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
export interface Slot {
  name: string;
  type?: SlotType;
  link?: NodeId | null;
  widget?: { name: string };
  widgetId?: string;
  label?: string;
  localized_name?: string;
}
export interface SerializedNode {
  id: NodeId;
  type: string;
  title?: string;
  mode?: number;
  order?: number;
  properties?: SerializedNodeProperties;
  inputs?: Slot[];
  outputs?: Slot[];
  widgets_values?: unknown;
  widgets_values_named?: NamedWidgetValues;
}
export interface SerializedGraph {
  id?: string;
  name?: string;
  nodes: SerializedNode[];
  links: (
    SerializedLink | [NodeId, NodeId, number, NodeId, number, SlotType]
  )[];
  inputs?: Slot[];
  outputs?: Slot[];
  inputNode?: { id: NodeId };
  outputNode?: { id: NodeId };
  // Subgraph definitions carry object-form links (see {@link ExportedSubgraph}).
  definitions?: { subgraphs?: ExportedSubgraph[] };
  extra?: object;
}
export interface SerializedLink {
  id: NodeId;
  origin_id: NodeId;
  origin_slot: number;
  target_id: NodeId;
  target_slot: number;
  type: SlotType;
}
export interface Widget {
  name: string;
  type: string;
  value: unknown;
  options: { serialize?: boolean };
  serializeValue?: (
    node: unknown,
    index: number,
  ) => unknown | Promise<unknown>;
}

export type ExportedSubgraph = Omit<
  SerializedGraph,
  "links" | "definitions"
> & {
  links: SerializedLink[];
  definitions?: { subgraphs?: ExportedSubgraph[] };
};
export type SerializedWorkflow = Omit<
  SerializedGraph,
  "links" | "definitions"
> & {
  links: [NodeId, NodeId, number, NodeId, number, SlotType][];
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
