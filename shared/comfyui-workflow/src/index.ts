import { graphToPrompt } from "./executionUtil";
import { WorkflowGraph } from "./graph";
import {
  serializedGraphSchema,
  type ObjectInfo,
  type SerializedGraph,
} from "./types";
export type { ObjectInfo } from "./types";

/**
 * Parses untrusted workflow JSON into a {@link SerializedGraph}.
 * 신뢰할 수 없는 워크플로 JSON을 {@link SerializedGraph}로 파싱함.
 */
function parseWorkflowGraph(value: unknown): SerializedGraph {
  return serializedGraphSchema.parse(value);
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