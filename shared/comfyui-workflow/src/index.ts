import { graphToPrompt } from "./executionUtil";
import { WorkflowGraph } from "./graph";
import type { ObjectInfo, SerializedGraph } from "./types";
export type { ObjectInfo } from "./types";

/**
 * Parses untrusted workflow JSON into a {@link SerializedGraph}. Mirrors the
 * graph constructor's validation and error message for malformed input.
 */
function parseWorkflowGraph(value: unknown): SerializedGraph {
  if (
    typeof value !== "object" ||
    value === null ||
    !("nodes" in value) ||
    !("links" in value) ||
    !Array.isArray(value.nodes) ||
    !Array.isArray(value.links)
  ) {
    throw new Error("Workflow nodes or links are missing.");
  }
  const parsed = { ...value, nodes: value.nodes, links: value.links };
  return parsed;
}

export async function workflowToPrompt(value: unknown, info: ObjectInfo) {
  const graph = new WorkflowGraph(parseWorkflowGraph(value), info);
  try {
    const { output } = await graphToPrompt(graph);
    if (!Object.keys(output).length) {
      throw new Error("Workflow has no executable nodes.");
    }
    return output;
  } finally {
    graph.dispose();
  }
}