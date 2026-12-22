import { z } from "zod";
import type { JsonObject, JsonValue } from "../../../shared/protocol/json.ts";
import { decodeUtf16LeBase64 } from "../kysely/binaryEncoding.ts";

/**
 * Zod schema validating one row from a legacy `packages/storage-sqlite`
 * `*_extension_nodes` table at the database boundary.
 * DB 경계에서 레거시 `packages/storage-sqlite` `*_extension_nodes` 테이블의
 * 단일 행을 검증하는 Zod 스키마.
 */
export const extensionNodeRowSchema = z.object({
  node_id: z.number(),
  parent_node_id: z.number().nullable(),
  node_order: z.number(),
  object_key: z.string().nullable(),
  object_key_encoded: z.string().nullable(),
  value_type: z.enum([
    "null",
    "undefined",
    "boolean",
    "number",
    "string",
    "array",
    "object",
  ]),
  text_value: z.string().nullable(),
  encoded_text_value: z.string().nullable(),
  number_value: z.number().nullable(),
  boolean_value: z.union([z.number(), z.boolean()]).nullable(),
});

/**
 * Validated row shape from any legacy `*_extension_nodes` table.
 * 레거시 `*_extension_nodes` 테이블에서 검증된 행 형태.
 */
export type ExtensionNodeRow = z.infer<typeof extensionNodeRowSchema>;

interface NodeBuildContext {
  readonly childrenByParent: ReadonlyMap<number | null, ExtensionNodeRow[]>;
  readonly visiting: Set<number>;
  readonly maxDepth: number;
}

/**
 * Returns `value` when it is a plain non-array JSON object, or `null` otherwise.
 * `value`가 배열이 아닌 일반 JSON 객체이면 반환하고, 아니면 `null`을 반환한다.
 *
 * @param value - Decoded JSON value to inspect. 검사할 디코딩된 JSON 값.
 * @returns Plain JSON object or `null`. 일반 JSON 객체 또는 `null`.
 */
export function asJsonObject(value: JsonValue | undefined): JsonObject | null {
  if (
    value === null ||
    value === undefined ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    return null;
  }
  return value;
}

/**
 * Decodes the object member key of a legacy extension node row.
 * 레거시 확장 노드 행의 객체 멤버 키를 디코딩한다.
 *
 * @param row - Validated extension node row. 검증된 확장 노드 행.
 * @returns Decoded string key. 디코딩된 문자열 키.
 */
function decodeNodeKey(row: ExtensionNodeRow): string {
  if (row.object_key_encoded !== null) {
    return decodeUtf16LeBase64(row.object_key_encoded);
  }
  return row.object_key ?? "";
}

/**
 * Decodes a single scalar leaf value from a legacy extension node row.
 * 레거시 확장 노드 행에서 단일 스칼라 리프 값을 디코딩한다.
 *
 * @param row - Validated extension node row. 검증된 확장 노드 행.
 * @returns Decoded scalar value, or `undefined` for legacy `"undefined"` nodes. 디코딩된 스칼라 값, 레거시 `"undefined"` 노드는 `undefined`.
 */
function decodeScalarNode(row: ExtensionNodeRow): JsonValue | undefined {
  switch (row.value_type) {
    case "null":
      return null;
    case "undefined":
      return undefined;
    case "boolean":
      return Boolean(row.boolean_value);
    case "number":
      return row.number_value !== null && Number.isFinite(row.number_value)
        ? row.number_value
        : null;
    case "string":
      if (row.encoded_text_value !== null) {
        return decodeUtf16LeBase64(row.encoded_text_value);
      }
      return row.text_value ?? "";
    default:
      return null;
  }
}

/**
 * Groups extension node rows by `parent_node_id` and sorts siblings by
 * `(node_order, node_id)`.
 * 확장 노드 행을 `parent_node_id` 기준으로 그룹화하고 형제를 `(node_order, node_id)` 순으로 정렬한다.
 *
 * @param rows - Flat extension node rows. 평탄한 확장 노드 행 배열.
 * @returns Child row lists keyed by parent node ID. 부모 노드 ID별 자식 행 목록 맵.
 */
function groupByParent(
  rows: readonly ExtensionNodeRow[],
): Map<number | null, ExtensionNodeRow[]> {
  const childrenByParent = new Map<number | null, ExtensionNodeRow[]>();
  for (const row of rows) {
    const existing = childrenByParent.get(row.parent_node_id);
    if (existing) {
      existing.push(row);
    } else {
      childrenByParent.set(row.parent_node_id, [row]);
    }
  }
  for (const siblings of childrenByParent.values()) {
    siblings.sort((a, b) => a.node_order - b.node_order || a.node_id - b.node_id);
  }
  return childrenByParent;
}

/**
 * Reconstructs an array container node from its ordered child rows.
 * 정렬된 자식 행들로부터 배열 컨테이너 노드를 복원한다.
 *
 * @param children - Ordered child node rows. 정렬된 자식 노드 행 목록.
 * @param ctx - Traversal context. 순회 컨텍스트.
 * @param depth - Child nesting depth. 자식 중첩 깊이.
 * @returns Reconstructed JSON array. 복원된 JSON 배열.
 */
function buildArrayNode(
  children: readonly ExtensionNodeRow[],
  ctx: NodeBuildContext,
  depth: number,
): JsonValue[] {
  const arrayValue: JsonValue[] = [];
  for (const child of children) {
    const decodedChild = buildNodeValue(child, ctx, depth);
    arrayValue.push(decodedChild === undefined ? null : decodedChild);
  }
  return arrayValue;
}

/**
 * Reconstructs an object container node from its ordered child rows.
 * 정렬된 자식 행들로부터 객체 컨테이너 노드를 복원한다.
 *
 * @param children - Ordered child node rows. 정렬된 자식 노드 행 목록.
 * @param ctx - Traversal context. 순회 컨텍스트.
 * @param depth - Child nesting depth. 자식 중첩 깊이.
 * @returns Reconstructed JSON object. 복원된 JSON 객체.
 */
function buildObjectNode(
  children: readonly ExtensionNodeRow[],
  ctx: NodeBuildContext,
  depth: number,
): JsonObject {
  const objectValue: JsonObject = {};
  for (const child of children) {
    const decodedChild = buildNodeValue(child, ctx, depth);
    if (decodedChild !== undefined) {
      objectValue[decodeNodeKey(child)] = decodedChild;
    }
  }
  return objectValue;
}

/**
 * Recursively rebuilds a node subtree while guarding against cycles and
 * excessive nesting depth.
 * 순환 참조와 과도한 중첩 깊이를 방지하며 노드 서브트리를 재귀적으로 복원한다.
 *
 * @param node - Current node to decode. 디코딩할 현재 노드.
 * @param ctx - Shared traversal context. 공유 순회 컨텍스트.
 * @param depth - Current nesting depth. 현재 중첩 깊이.
 * @returns Reconstructed JSON value or `undefined`. 복원된 JSON 값 또는 `undefined`.
 */
function buildNodeValue(
  node: ExtensionNodeRow,
  ctx: NodeBuildContext,
  depth: number,
): JsonValue | undefined {
  if (depth > ctx.maxDepth) {
    throw new RangeError(
      `Legacy extension node tree exceeds the ${ctx.maxDepth} level depth limit`,
    );
  }
  if (node.value_type !== "array" && node.value_type !== "object") {
    return decodeScalarNode(node);
  }
  if (ctx.visiting.has(node.node_id)) {
    throw new Error(
      `Cycle detected in legacy extension nodes at node_id=${node.node_id}`,
    );
  }
  ctx.visiting.add(node.node_id);
  try {
    const children = ctx.childrenByParent.get(node.node_id) ?? [];
    if (node.value_type === "array") {
      return buildArrayNode(children, ctx, depth + 1);
    }
    return buildObjectNode(children, ctx, depth + 1);
  } finally {
    ctx.visiting.delete(node.node_id);
  }
}

/**
 * Reconstructs a JSON value (object, array, or scalar) losslessly from legacy
 * `*_extension_nodes` rows using UTF-16LE Base64 decoding for encoded keys and text.
 * 인코딩된 키와 텍스트에 UTF-16LE Base64 디코딩을 적용해 레거시 `*_extension_nodes` 행에서
 * JSON 값(객체·배열·스칼라)을 무손실로 복원한다.
 *
 * @param rows - Validated rows belonging to a single entity. 단일 엔티티에 속한 검증된 행 배열.
 * @param maxDepth - Maximum permitted nesting depth (default `128`). 허용 최대 중첩 깊이(기본값 `128`).
 * @returns Reconstructed value, or `undefined` when no root node exists. 복원된 값, 루트 노드가 없으면 `undefined`.
 */
export function decodeExtensionNodes(
  rows: readonly ExtensionNodeRow[],
  maxDepth = 128,
): JsonValue | undefined {
  if (rows.length === 0) return undefined;
  const childrenByParent = groupByParent(rows);
  const roots = childrenByParent.get(null);
  const root = roots?.find((row) => row.node_id === 0) ?? roots?.at(0);
  if (!root) return undefined;
  const ctx: NodeBuildContext = {
    childrenByParent,
    visiting: new Set<number>(),
    maxDepth,
  };
  return buildNodeValue(root, ctx, 0);
}

/**
 * Merges decoded legacy extension node properties beneath authoritative core
 * column values in `base`.
 * 디코딩된 레거시 확장 노드 속성을 기준 핵심 컬럼 값(`base`) 아래에 병합한다.
 *
 * @param base - Authoritative core fields read from table columns. 테이블 컬럼에서 읽은 핵심 필드 객체.
 * @param nodes - Validated extension node rows for the same entity. 같은 엔티티의 검증된 확장 노드 행 배열.
 * @returns Combined JSON object with `base` taking precedence. `base`가 우선하는 병합된 JSON 객체.
 */
export function mergeExtensionObject(
  base: JsonObject,
  nodes: readonly ExtensionNodeRow[],
): JsonObject {
  const decoded = asJsonObject(decodeExtensionNodes(nodes));
  if (!decoded) return { ...base };
  return { ...decoded, ...base };
}
