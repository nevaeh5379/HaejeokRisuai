// Adapted from Comfy-Org/ComfyUI_frontend, revision 6b0f2bd013fa16c33932085ba519cf8967b03fa7.
// Upstream source: src/utils/litegraphUtil.ts (slot-compression excerpts)
import type {
  ExportedSubgraph,
  SerializedLink,
  SerializedNode,
  SerializedWorkflow,
  Slot,
} from "./types";

function matchesLegacyApi(input: Slot) {
  return !(input.widget && input.link === null && !input.label);
}

/** Drops legacy widget sockets and remaps root link tuples onto new slot order. */
function compressNodeRootLinks(
  links: SerializedWorkflow["links"],
  node: SerializedNode,
): void {
  node.inputs = node.inputs?.filter(matchesLegacyApi);

  for (const [inputIndex, input] of node.inputs?.entries() ?? []) {
    if (!input.link) continue;
    const link = links.find((item) => item[0] === input.link);
    if (link) link[4] = inputIndex;
  }
}

/** Drops legacy widget sockets and remaps subgraph links onto new slot order. */
function compressNodeSubgraphLinks(
  links: SerializedLink[] | undefined,
  node: SerializedNode,
): void {
  node.inputs = node.inputs?.filter(matchesLegacyApi);
  if (!links) return;

  for (const [inputIndex, input] of node.inputs?.entries() ?? []) {
    if (!input.link) continue;
    const link = links.find((item) => item.id === input.link);
    if (link) link.target_slot = inputIndex;
  }
}

export function compressWidgetInputSlots(graph: SerializedWorkflow) {
  for (const node of graph.nodes) {
    compressNodeRootLinks(graph.links, node);
  }

  compressSubgraphWidgetInputSlots(graph.definitions?.subgraphs);
}

/**
 * Duplication to handle the legacy link arrays in the root workflow.
 * 루트 워크플로의 레거시 링크 배열 처리를 위한 중복 구현.
 * @see compressWidgetInputSlots
 * @param subgraphs - The subgraphs to compress widget input slots for. 위젯 입력 슬롯을 압축할 서브그래프 목록.
 */
function compressSubgraphWidgetInputSlots(
  subgraphs: ExportedSubgraph[] | undefined,
  visited = new WeakSet<ExportedSubgraph>(),
) {
  if (!subgraphs) return;

  for (const subgraph of subgraphs) {
    if (visited.has(subgraph)) throw new Error("Infinite loop detected");
    visited.add(subgraph);

    for (const node of subgraph.nodes) {
      compressNodeSubgraphLinks(subgraph.links, node);
    }

    compressSubgraphWidgetInputSlots(subgraph.definitions?.subgraphs, visited);
  }
}