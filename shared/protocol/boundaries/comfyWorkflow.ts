/** Returns `value` as a plain non-array object, or `null`. 배열이 아닌 일반 객체이면 `value`, 아니면 `null`을 반환함. */
function toPlainObject(value: unknown): object | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value
    : null;
}

/** Reads an own property from a plain object. 일반 객체에서 자체 속성을 읽음. */
function readOwnProp(source: object, key: string): unknown {
  if (!Object.hasOwn(source, key)) return undefined;
  for (const [entryKey, entryValue] of Object.entries(source)) {
    if (entryKey === key) return entryValue;
  }
  return undefined;
}

/**
 * Validated ComfyUI workflow node preserving arbitrary custom-node input shapes.
 * 임의의 커스텀 노드 입력 형태를 보존하는 검증된 ComfyUI 워크플로 노드.
 */
export interface PreparedComfyWorkflowNode {
  inputs: object;
  class_type?: string;
  _meta?: object;
}

/**
 * Validated ComfyUI prompt graph ready to submit to `/prompt`.
 * `/prompt`에 제출할 준비가 된 검증된 ComfyUI 프롬프트 그래프.
 */
export type PreparedComfyWorkflowGraph = Record<
  string,
  PreparedComfyWorkflowNode
>;

/** Options controlling prompt and seed injection on a parsed ComfyUI workflow. 파싱된 ComfyUI 워크플로에 프롬프트와 시드를 주입하는 옵션. */
export interface ComfyPromptInjectionOptions {
  legacy: boolean;
  posNodeID: string;
  posInputName: string;
  negNodeID: string;
  negInputName: string;
  prompt: string;
  negativePrompt: string;
  nextSeed: () => number;
}

/** Validates one workflow node entry while preserving nested custom-node input values. 중첩 커스텀 노드 입력 값을 보존하면서 워크플로 노드 항목 하나를 검증함. */
function validateWorkflowNode(
  rawNode: unknown,
): PreparedComfyWorkflowNode | null {
  const node = toPlainObject(rawNode);
  if (!node) return null;
  const inputs = toPlainObject(readOwnProp(node, "inputs"));
  if (!inputs) return null;
  const rawClassType = readOwnProp(node, "class_type");
  if (rawClassType !== undefined && typeof rawClassType !== "string") {
    return null;
  }
  const rawMeta = readOwnProp(node, "_meta");
  const meta = rawMeta === undefined ? undefined : toPlainObject(rawMeta);
  if (rawMeta !== undefined && !meta) return null;

  const validated: PreparedComfyWorkflowNode = { inputs: { ...inputs } };
  if (rawClassType !== undefined) validated.class_type = rawClassType;
  if (meta) validated._meta = meta;
  return validated;
}

/** Rewrites placeholder strings and numeric `seed` values inside one node's `inputs`. 한 노드의 `inputs` 내 자리 표시자 문자열과 숫자 `seed` 값을 치환함. */
function rewritePlaceholderInputs(
  inputs: object,
  prompt: string,
  negativePrompt: string,
  nextSeed: () => number,
): object {
  let updated: object = { ...inputs };
  for (const [inputName, rawInput] of Object.entries(inputs)) {
    const input: unknown = rawInput;
    if (typeof input === "string") {
      updated = {
        ...updated,
        [inputName]: input
          .replaceAll("{{risu_prompt}}", prompt)
          .replaceAll("{{risu_neg}}", negativePrompt),
      };
    } else if (inputName === "seed" && typeof input === "number") {
      updated = { ...updated, [inputName]: nextSeed() };
    }
  }
  return updated;
}

/**
 * Parses a ComfyUI workflow JSON string at the boundary and injects prompts/seeds
 * without stripping arbitrary nested custom-node input objects.
 * 경계에서 ComfyUI 워크플로 JSON 문자열을 파싱하고 임의의 중첩 커스텀 노드
 * 입력 객체를 손실하지 않으면서 프롬프트/시드를 주입함.
 *
 * @param workflowJson - Raw ComfyUI workflow JSON string. 원시 ComfyUI 워크플로 JSON 문자열.
 * @param options - Legacy or placeholder injection options. 레거시 또는 자리 표시자 주입 옵션.
 * @returns Prepared workflow graph, or `null` when invalid. 준비된 워크플로 그래프, 유효하지 않으면 `null`.
 */
export function parseAndInjectComfyWorkflow(
  workflowJson: string,
  options: ComfyPromptInjectionOptions,
): PreparedComfyWorkflowGraph | null {
  let raw: unknown;
  try {
    raw = JSON.parse(workflowJson);
  } catch {
    return null;
  }
  const graphObj = toPlainObject(raw);
  if (!graphObj) return null;

  const workflow: PreparedComfyWorkflowGraph = {};
  for (const [nodeId, rawNode] of Object.entries(graphObj)) {
    const node = validateWorkflowNode(rawNode);
    if (!node) return null;
    workflow[nodeId] = node;
  }

  if (options.legacy) {
    workflow[options.posNodeID].inputs = {
      ...workflow[options.posNodeID].inputs,
      [options.posInputName]: options.prompt,
    };
    workflow[options.negNodeID].inputs = {
      ...workflow[options.negNodeID].inputs,
      [options.negInputName]: options.negativePrompt,
    };
    return workflow;
  }

  for (const node of Object.values(workflow)) {
    node.inputs = rewritePlaceholderInputs(
      node.inputs,
      options.prompt,
      options.negativePrompt,
      options.nextSeed,
    );
  }
  return workflow;
}
