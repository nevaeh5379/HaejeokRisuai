import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
  legacyNullableBooleanSchema,
  legacyNullableNumberSchema,
  legacyNullableStringSchema,
  legacyNumberSchema,
} from "./legacyColumnSchemas.ts";
import type { JsonObject, JsonValue } from "../../../shared/protocol/json.ts";
import { decodeUtf16LeBase64 } from "../kysely/binaryEncoding.ts";
import type { SqliteDatabase } from "../kysely/type.ts";

/**
 * Maximum number of legacy extension node rows fetched per keyset page.
 * 키셋 페이지당 조회할 레거시 확장 노드 행의 최대 개수.
 */
export const EXTENSION_NODE_PAGE_SIZE = 2000;

/**
 * Supported single-owner legacy `*_extension_nodes` tables mapped to their
 * primary-key owner column.
 * 기본 키 소유자 컬럼에 매핑된 단일 소유자 레거시 `*_extension_nodes` 테이블 이름.
 */
export type ExtensionNodeTable =
  | "setting_extension_nodes"
  | "module_extension_nodes"
  | "plugin_extension_nodes"
  | "character_extension_nodes"
  | "chat_extension_nodes"
  | "cold_extension_nodes";

const EXTENSION_NODE_OWNER_COLUMNS: Readonly<
  Record<ExtensionNodeTable, string>
> = {
  setting_extension_nodes: "setting_key",
  module_extension_nodes: "module_id",
  plugin_extension_nodes: "plugin_id",
  character_extension_nodes: "character_id",
  chat_extension_nodes: "chat_id",
  cold_extension_nodes: "archive_id",
};

interface SparseArrayItem {
  readonly order: number;
  readonly seq: number;
  readonly value: JsonValue;
}

/**
 * Zod schema validating one row from a legacy `packages/storage-sqlite`
 * `*_extension_nodes` table at the database boundary.
 * DB 경계에서 레거시 `packages/storage-sqlite` `*_extension_nodes` 테이블의
 * 단일 행을 검증하는 Zod 스키마.
 */
export const extensionNodeRowSchema = z.object({
  node_id: legacyNumberSchema,
  parent_node_id: legacyNullableNumberSchema,
  node_order: legacyNumberSchema,
  object_key: legacyNullableStringSchema,
  object_key_encoded: legacyNullableStringSchema,
  value_type: z.enum([
    "null",
    "undefined",
    "boolean",
    "number",
    "string",
    "array",
    "object",
  ]),
  text_value: legacyNullableStringSchema,
  encoded_text_value: legacyNullableStringSchema,
  number_value: legacyNullableNumberSchema,
  boolean_value: legacyNullableBooleanSchema,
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

/**
 * Walks one parent chain among deferred rows to detect cycles.
 * 지연된 행들 사이의 부모 체인 하나를 순회하여 순환 참조를 탐지한다.
 *
 * @param startId - Starting node ID. 시작 노드 ID.
 * @param parentByNodeId - Map from node ID to parent node ID. 노드 ID에서 부모 노드 ID로의 맵.
 * @param checked - Already verified acyclic node IDs. 이미 비순환으로 검증된 노드 ID 집합.
 */
function walkDeferredCycle(
  startId: number,
  parentByNodeId: ReadonlyMap<number, number>,
  checked: Set<number>,
): void {
  const visiting = new Set<number>();
  let current: number | undefined = startId;
  while (current !== undefined && !checked.has(current)) {
    if (visiting.has(current)) {
      throw new Error(
        `Cycle detected in legacy extension nodes at node_id=${current}`,
      );
    }
    visiting.add(current);
    current = parentByNodeId.get(current);
  }
  for (const id of visiting) checked.add(id);
}

/**
 * Throws if any deferred (unattached) legacy extension nodes form a parent cycle.
 * 미연결(지연) 레거시 확장 노드들 사이에 부모 순환 참조가 존재하면 예외를 던진다.
 *
 * @param deferred - Remaining unattached extension node rows. 남아 있는 미연결 확장 노드 행 배열.
 */
function assertNoDeferredCycle(deferred: readonly ExtensionNodeRow[]): void {
  const parentByNodeId = new Map<number, number>();
  for (const row of deferred) {
    if (row.parent_node_id !== null) {
      parentByNodeId.set(row.node_id, row.parent_node_id);
    }
  }
  const checked = new Set<number>();
  for (const startId of parentByNodeId.keys()) {
    if (checked.has(startId)) continue;
    walkDeferredCycle(startId, parentByNodeId, checked);
  }
}

/**
 * Incrementally reconstructs a JSON value from streamed `*_extension_nodes` rows
 * without retaining scalar row objects once attached to their parent container.
 * 부모 컨테이너에 연결된 스칼라 행 객체를 유지하지 않고 스트리밍된
 * `*_extension_nodes` 행으로부터 JSON 값을 점진적으로 복원한다.
 */
export class ExtensionNodeStreamBuilder {
  private readonly objectContainers = new Map<number, JsonObject>();
  private readonly arrayContainers = new Map<number, JsonValue[]>();
  private readonly sparseArrays = new Map<number, SparseArrayItem[]>();
  private readonly depths = new Map<number, number>();
  private readonly deferred: ExtensionNodeRow[] = [];
  private readonly maxDepth: number;
  private hasRoot = false;
  private rootNodeId: number | null = null;
  private rootScalarValue: JsonValue | undefined = undefined;
  private nextSeq = 0;

  /**
   * Creates a new streaming extension node builder.
   * 새 스트리밍 확장 노드 빌더를 생성한다.
   *
   * @param maxDepth - Maximum permitted nesting depth (default `128`). 허용 최대 중첩 깊이(기본값 `128`).
   */
  constructor(maxDepth = 128) {
    this.maxDepth = maxDepth;
  }

  /**
   * Registers a root node (`parent_node_id === null`), preferring `node_id === 0`
   * when multiple roots exist.
   * 루트 노드(`parent_node_id === null`)를 등록하며, 여러 루트가 있으면
   * `node_id === 0`을 우선 선택한다.
   *
   * @param row - Root extension node row. 루트 확장 노드 행.
   */
  private registerRoot(row: ExtensionNodeRow): void {
    const scalar = this.registerContainerOrDecodeScalar(row, 0);
    if (!this.hasRoot || row.node_id === 0) {
      this.hasRoot = true;
      this.rootNodeId = row.node_id;
      this.rootScalarValue = scalar;
    }
  }

  /**
   * Creates and indexes a container node at `depth`, or decodes a scalar leaf.
   * 지정된 깊이(`depth`)에 컨테이너 노드를 생성·등록하거나 스칼라 리프 값을 디코딩한다.
   *
   * @param row - Extension node row. 확장 노드 행.
   * @param depth - Nesting depth of this node. 이 노드의 중첩 깊이.
   * @returns Container reference or decoded scalar value. 컨테이너 참조 또는 디코딩된 스칼라 값.
   */
  private registerContainerOrDecodeScalar(
    row: ExtensionNodeRow,
    depth: number,
  ): JsonValue | undefined {
    if (depth > this.maxDepth) {
      throw new RangeError(
        `Legacy extension node tree exceeds the ${this.maxDepth} level depth limit`,
      );
    }
    if (row.value_type === "object") {
      const obj: JsonObject = {};
      this.objectContainers.set(row.node_id, obj);
      this.depths.set(row.node_id, depth);
      return obj;
    }
    if (row.value_type === "array") {
      const arr: JsonValue[] = [];
      this.arrayContainers.set(row.node_id, arr);
      this.depths.set(row.node_id, depth);
      return arr;
    }
    return decodeScalarNode(row);
  }

  /**
   * Attaches a child node to an existing array parent using a dense push fast
   * path and falling back to sparse `(node_order, seq)` buffering when needed.
   * 기존 배열 부모에 자식 노드를 밀집 push 빠른 경로로 연결하며, 필요한 경우
   * 희소 `(node_order, seq)` 버퍼링으로 폴백한다.
   *
   * @param parentId - Parent container node ID. 부모 컨테이너 노드 ID.
   * @param parentArr - Target array container. 대상 배열 컨테이너.
   * @param order - Sibling ordering value (`node_order`). 형제 정렬 값(`node_order`).
   * @param value - Decoded child value. 디코딩된 자식 값.
   */
  private attachArrayChild(
    parentId: number,
    parentArr: JsonValue[],
    order: number,
    value: JsonValue,
  ): void {
    let sparse = this.sparseArrays.get(parentId);
    if (!sparse && order === parentArr.length) {
      parentArr.push(value);
      return;
    }
    if (!sparse) {
      const len = parentArr.length;
      sparse = [];
      for (let idx = 0; idx < len; idx++) {
        sparse.push({ order: idx, seq: idx - len, value: parentArr[idx] });
      }
      parentArr.length = 0;
      this.sparseArrays.set(parentId, sparse);
    }
    sparse.push({ order, seq: this.nextSeq++, value });
  }

  /**
   * Attempts to attach one non-root node to its parent container immediately.
   * 비루트 노드 하나를 부모 컨테이너에 즉시 연결 시도한다.
   *
   * @param row - Extension node row with non-null `parent_node_id`. `parent_node_id`가 null이 아닌 확장 노드 행.
   * @returns `true` if attached, `false` if parent container has not arrived yet. 연결되면 `true`, 부모가 아직 도착하지 않았으면 `false`.
   */
  private tryAttach(row: ExtensionNodeRow): boolean {
    const parentId = row.parent_node_id;
    if (parentId === null) {
      this.registerRoot(row);
      return true;
    }
    const parentDepth = this.depths.get(parentId);
    if (parentDepth === undefined) return false;

    const parentObj = this.objectContainers.get(parentId);
    if (parentObj !== undefined) {
      const value = this.registerContainerOrDecodeScalar(row, parentDepth + 1);
      if (value !== undefined) {
        parentObj[decodeNodeKey(row)] = value;
      }
      return true;
    }

    const parentArr = this.arrayContainers.get(parentId);
    if (parentArr !== undefined) {
      const value = this.registerContainerOrDecodeScalar(row, parentDepth + 1);
      this.attachArrayChild(parentId, parentArr, row.node_order, value === undefined ? null : value);
      return true;
    }
    return false;
  }

  /**
   * Feeds one validated extension node row into the builder.
   * 검증된 확장 노드 행 하나를 빌더에 전달한다.
   *
   * @param row - Validated extension node row. 검증된 확장 노드 행.
   */
  push(row: ExtensionNodeRow): void {
    if (!this.tryAttach(row)) {
      this.deferred.push(row);
    }
  }

  /**
   * Attempts one pass over deferred rows, returning those still unattached.
   * 지연된 행 목록에 대해 한 패스 연결을 시도하고 아직 미연결된 행을 반환한다.
   *
   * @param rows - Deferred rows to attempt. 연결을 시도할 지연 행 목록.
   * @returns Attached count and remaining rows. 연결된 개수와 남은 행 목록.
   */
  private attachDeferredPass(rows: readonly ExtensionNodeRow[]): {
    readonly attached: number;
    readonly remaining: ExtensionNodeRow[];
  } {
    const remaining: ExtensionNodeRow[] = [];
    let attached = 0;
    for (const row of rows) {
      if (this.tryAttach(row)) attached += 1;
      else remaining.push(row);
    }
    return { attached, remaining };
  }

  /**
   * Resolves all out-of-order deferred nodes until fixed point and verifies
   * that no cycles remain.
   * 고정점에 도달할 때까지 순서가 어긋난 지연 노드를 연결하고 순환 참조가 없는지 검증한다.
   */
  private resolveDeferredNodes(): void {
    let remaining = this.deferred.slice();
    this.deferred.length = 0;
    while (remaining.length > 0) {
      const pass = this.attachDeferredPass(remaining);
      if (pass.attached === 0) {
        assertNoDeferredCycle(pass.remaining);
        return;
      }
      remaining = pass.remaining;
    }
  }

  /**
   * Sorts and appends any buffered sparse array children into their target arrays.
   * 버퍼링된 희소 배열 자식들을 정렬하여 대상 배열에 추가한다.
   */
  private materializeSparseArrays(): void {
    for (const [arrayId, items] of this.sparseArrays.entries()) {
      const target = this.arrayContainers.get(arrayId);
      if (!target) continue;
      items.sort((a, b) => a.order - b.order || a.seq - b.seq);
      for (const item of items) {
        target.push(item.value);
      }
    }
    this.sparseArrays.clear();
  }

  /**
   * Resolves any out-of-order deferred nodes, checks for cycles, materializes
   * sparse arrays, and returns the reconstructed root value.
   * 순서가 어긋난 지연 노드를 해소하고 순환 참조를 검사하며 희소 배열을 구체화한 뒤
   * 복원된 루트 값을 반환한다.
   *
   * @returns Reconstructed JSON value, or `undefined` when no root exists. 복원된 JSON 값, 루트가 없으면 `undefined`.
   */
  finish(): JsonValue | undefined {
    this.resolveDeferredNodes();
    this.materializeSparseArrays();
    if (!this.hasRoot || this.rootNodeId === null) return undefined;
    return (
      this.objectContainers.get(this.rootNodeId) ??
      this.arrayContainers.get(this.rootNodeId) ??
      this.rootScalarValue
    );
  }
}

/**
 * Loads and decodes one entity's legacy `*_extension_nodes` rows using keyset
 * pagination over `(owner_col, node_id)` so large node trees never load all raw
 * rows into memory at once.
 * `(owner_col, node_id)` 키셋 페이지네이션으로 단일 엔티티의 레거시
 * `*_extension_nodes` 행을 스트리밍 로드·디코딩하여 대형 노드 트리가 한 번에
 * 메모리에 적재되지 않도록 한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param target - Legacy extension node table name. 레거시 확장 노드 테이블 이름.
 * @param ownerId - Owning entity identifier. 소유 엔티티 식별자.
 * @returns Reconstructed JSON value, or `undefined` when no root exists. 복원된 JSON 값, 루트가 없으면 `undefined`.
 */
export async function loadExtensionNodesStreamed(
  trx: Transaction<SqliteDatabase>,
  target: ExtensionNodeTable,
  ownerId: string,
): Promise<JsonValue | undefined> {
  const tableRef = sql.raw(target);
  const ownerRef = sql.raw(EXTENSION_NODE_OWNER_COLUMNS[target]);
  const builder = new ExtensionNodeStreamBuilder();
  let lastNodeId: number | null = null;

  for (;;) {
    const result =
      lastNodeId === null
        ? await sql`
            SELECT node_id, parent_node_id, node_order, object_key, object_key_encoded, value_type, text_value, encoded_text_value, number_value, boolean_value
            FROM ${tableRef}
            WHERE ${ownerRef} = ${ownerId}
            ORDER BY node_id ASC
            LIMIT ${EXTENSION_NODE_PAGE_SIZE}
          `.execute(trx)
        : await sql`
            SELECT node_id, parent_node_id, node_order, object_key, object_key_encoded, value_type, text_value, encoded_text_value, number_value, boolean_value
            FROM ${tableRef}
            WHERE ${ownerRef} = ${ownerId} AND node_id > ${lastNodeId}
            ORDER BY node_id ASC
            LIMIT ${EXTENSION_NODE_PAGE_SIZE}
          `.execute(trx);

    if (result.rows.length === 0) break;
    for (const raw of result.rows) {
      const row = extensionNodeRowSchema.parse(raw);
      builder.push(row);
      lastNodeId = row.node_id;
    }
    if (result.rows.length < EXTENSION_NODE_PAGE_SIZE) break;
  }

  return builder.finish();
}

/**
 * Loads and decodes one message's `message_extension_nodes` rows using keyset
 * pagination over `(chat_id, message_id, node_id)`.
 * `(chat_id, message_id, node_id)` 키셋 페이지네이션으로 단일 메시지의
 * `message_extension_nodes` 행을 스트리밍 로드·디코딩한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param chatId - Owning chat identifier. 소유 채팅 식별자.
 * @param messageId - Owning message identifier. 소유 메시지 식별자.
 * @returns Reconstructed JSON value, or `undefined` when no root exists. 복원된 JSON 값, 루트가 없으면 `undefined`.
 */
export async function loadMessageExtensionNodesStreamed(
  trx: Transaction<SqliteDatabase>,
  chatId: string,
  messageId: string,
): Promise<JsonValue | undefined> {
  const builder = new ExtensionNodeStreamBuilder();
  let lastNodeId: number | null = null;

  for (;;) {
    const result =
      lastNodeId === null
        ? await sql`
            SELECT node_id, parent_node_id, node_order, object_key, object_key_encoded, value_type, text_value, encoded_text_value, number_value, boolean_value
            FROM message_extension_nodes
            WHERE chat_id = ${chatId} AND message_id = ${messageId}
            ORDER BY node_id ASC
            LIMIT ${EXTENSION_NODE_PAGE_SIZE}
          `.execute(trx)
        : await sql`
            SELECT node_id, parent_node_id, node_order, object_key, object_key_encoded, value_type, text_value, encoded_text_value, number_value, boolean_value
            FROM message_extension_nodes
            WHERE chat_id = ${chatId} AND message_id = ${messageId} AND node_id > ${lastNodeId}
            ORDER BY node_id ASC
            LIMIT ${EXTENSION_NODE_PAGE_SIZE}
          `.execute(trx);

    if (result.rows.length === 0) break;
    for (const raw of result.rows) {
      const row = extensionNodeRowSchema.parse(raw);
      builder.push(row);
      lastNodeId = row.node_id;
    }
    if (result.rows.length < EXTENSION_NODE_PAGE_SIZE) break;
  }

  return builder.finish();
}
