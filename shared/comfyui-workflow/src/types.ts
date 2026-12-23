export type NodeId = string | number;
export type SlotType = string | number;
/**
 * ComfyUI workflows are dynamic JSON: node properties, widget values and
 * API prompt inputs may carry arbitrary JSON scalars, arrays and objects.
 * These local aliases keep the vendored package free of app-internal imports.
 */
export type ComfyJsonValue =
  | string
  | number
  | boolean
  | null
  | ComfyJsonValue[]
  | ComfyJsonObject;
export type ComfyJsonObject = { [key: string]: ComfyJsonValue };
/** Object that may carry `undefined` values (e.g. API prompt inputs). */
export type ComfyJsonRecord = { [key: string]: ComfyJsonValue | undefined };
export type InputSpec = [
  string | string[],
  {
    forceInput?: boolean;
    default?: ComfyJsonValue;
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
  properties?: ComfyJsonObject;
  inputs?: Slot[];
  outputs?: Slot[];
  widgets_values?: ComfyJsonValue[] | ComfyJsonObject;
  widgets_values_named?: ComfyJsonObject;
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
  extra?: ComfyJsonObject;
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
  value: ComfyJsonValue | undefined;
  options: { serialize?: boolean };
  serializeValue?: (
    node: unknown,
    index: number,
  ) => ComfyJsonValue | Promise<ComfyJsonValue>;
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
    inputs: ComfyJsonRecord;
    _meta?: Record<string, string>;
  }
>;