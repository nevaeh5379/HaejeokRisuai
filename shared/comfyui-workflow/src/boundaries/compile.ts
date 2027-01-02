import { parseWorkflowGraph } from "./workflow";
import { graphToPrompt } from "../executionUtil";
import { WorkflowGraph } from "../graph";
import type { ObjectInfo, SerializedGraph } from "../types";

/**
 * Compiles a validated workflow graph into an executable ComfyUI prompt.
 * 검증된 워크플로우 그래프를 실행 가능한 ComfyUI 프롬프트로 컴파일한다.
 *
 * @param serialized - Validated serialized graph. 검증된 직렬화 그래프.
 * @param info - ComfyUI node object definitions. ComfyUI 노드 객체 정의.
 * @returns Compiled ComfyUI prompt map. 컴파일된 ComfyUI 프롬프트 맵.
 */
async function compileSerializedGraph(
  serialized: SerializedGraph,
  info: ObjectInfo,
) {
  const graph = new WorkflowGraph(serialized, info);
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

/**
 * Parses an untrusted ComfyUI workflow payload at the boundary and compiles it to a prompt.
 * 경계에서 신뢰할 수 없는 ComfyUI 워크플로우 페이로드를 파싱해 프롬프트로 컴파일한다.
 *
 * @param value - Untrusted serialized workflow input. 신뢰할 수 없는 직렬화 워크플로우 입력.
 * @param info - ComfyUI node object definitions. ComfyUI 노드 객체 정의.
 * @returns Compiled ComfyUI prompt map. 컴파일된 ComfyUI 프롬프트 맵.
 */
export async function workflowToPrompt(value: unknown, info: ObjectInfo) {
  return compileSerializedGraph(parseWorkflowGraph(value), info);
}
