import { z } from "zod";
import {
  comfyWidgetEntrySchema,
  serializedGraphSchema,
  type SerializedGraph,
} from "../types";

const curveWidgetWrapperSchema = z.object({
  __type__: z.literal("CURVE"),
  __value__: comfyWidgetEntrySchema,
});
const untypedWidgetWrapperSchema = z.object({
  __value__: z.array(comfyWidgetEntrySchema),
});

/**
 * Parses untrusted workflow JSON into a {@link SerializedGraph}.
 * 신뢰할 수 없는 워크플로 JSON을 {@link SerializedGraph}로 파싱함.
 *
 * @param value - Untrusted workflow payload. 신뢰할 수 없는 워크플로 페이로드.
 * @returns Validated serialized graph. 검증된 직렬화 그래프.
 */
export function parseWorkflowGraph(value: unknown): SerializedGraph {
  return serializedGraphSchema.parse(value);
}

/**
 * Inverse of the wrapping applied during Export (API). Curve values carry a
 * type marker and may be objects; untyped wrappers are reserved for arrays so
 * ordinary objects containing a `__value__` property pass through unchanged.
 * Export (API) 시 적용된 래핑의 역연산. 커브 값은 타입 마커를 가지며 객체일 수 있고,
 * 타입 없는 래퍼는 배열 전용이므로 `__value__` 속성을 가진 일반 객체는 그대로 통과함.
 *
 * @param value - Untrusted exported widget value. 신뢰할 수 없는 내보낸 위젯 값.
 * @returns Unwrapped widget value. 래핑이 해제된 위젯 값.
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

/**
 * Parses untrusted workflow input and invokes the prompt compiler callback.
 * 신뢰할 수 없는 워크플로 입력을 파싱해 프롬프트 컴파일 콜백을 호출함.
 *
 * @param value - Untrusted workflow payload. 신뢰할 수 없는 워크플로 페이로드.
 * @param compile - Compiler callback receiving a validated graph. 검증된 그래프를 받는 컴파일 콜백.
 * @returns Compiled output. 컴파일된 출력.
 */
export async function compileUntrustedWorkflow<TResult>(
  value: unknown,
  compile: (graph: SerializedGraph) => Promise<TResult>,
): Promise<TResult> {
  return compile(parseWorkflowGraph(value));
}
