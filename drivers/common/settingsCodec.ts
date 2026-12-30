// Flattens one setting value into `system.settings` plus `system.setting_values`
// rows, and rebuilds the value from those rows. The row shapes are the shared
// ones in `../relationalRows.ts`, so every vendor driver reads and writes the
// same columns through this codec.

import type { SettingFields } from "../../shared/protocol/domain/setting.ts";
import type {
  SettingScalarRow,
  SettingValueKeyColumns,
  SettingValueRow,
  SettingValueType,
} from "./relationalRows.ts";
import {
  decodeUtf16LeBase64,
  encodeUtf16LeBase64,
  isValidUtf8,
} from "../sqlite/kysely/binaryEncoding.ts";

/** Returns whether a string can be stored directly as UTF-8 text without NUL or lone surrogates. 문자열이 NUL이나 단독 서로게이트 없이 UTF-8 텍스트로 직접 저장 가능한지 반환한다. */
function canUseText(value: unknown): boolean {
  return typeof value === "string" && !value.includes("\0") && isValidUtf8(value);
}

/** Member columns of one `system.setting_values` row. `system.setting_values` 행의 멤버 컬럼. */
type SettingMemberColumns = Pick<
  SettingValueKeyColumns,
  "member_key" | "encoded_member_key" | "position"
>;

/**
 * Decoded scalar value of one setting leaf.
 * 설정 리프 하나의 디코딩된 스칼라 값.
 */
export type SettingScalarValue = null | string | number | boolean;

/** Decoded scalar tree node. 디코딩된 스칼라 트리 노드. */
type SettingScalarNode = { kind: "scalar"; value: SettingScalarValue };

/** Concrete stored setting value accepted by the domain settings model. 도메인 설정 모델이 허용하는 구체적 저장 설정 값. */
type SettingValue = SettingFields[keyof SettingFields];

/** Decoded array subtree node. 디코딩된 배열 서브트리 노드. */
type SettingArrayNode = {
  kind: "array";
  items: Map<number, DecodedSettingNode>;
};

/** Decoded object subtree node. 디코딩된 객체 서브트리 노드. */
type SettingObjectNode = {
  kind: "object";
  entries: Map<string, DecodedSettingNode>;
};

/** Decoded container node with child values. 자식 값을 가진 디코딩된 컨테이너 노드. */
type SettingContainerNode = SettingArrayNode | SettingObjectNode;

/** One decoded setting value node. 디코딩된 설정 값 노드 하나. */
type DecodedSettingNode =
  | SettingScalarNode
  | SettingArrayNode
  | SettingObjectNode;

/** Key-only `system.settings` row. 키만 포함하는 `system.settings` 행. */
type SettingKeyRow = Pick<SettingScalarRow, "key">;

/**
 * Value row returned from Kysely `SELECT` with nullable payload columns.
 * 페이로드 컬럼이 nullable인 Kysely `SELECT` 값 행.
 */
export type SettingValueRowLike = SettingValueKeyColumns & {
  value_type: SettingValueType;
  text_value: string | null;
  encoded_text_value: string | null;
  number_value: number | null;
  boolean_value: boolean | null;
};

/** Output of `splitSetting`: root row and all value nodes. `splitSetting` 결과(루트 행과 모든 값 노드). */
type SettingSplit = { setting: SettingKeyRow; values: SettingValueRow[] };

/** Row and depth limits for `splitSetting`. `splitSetting`의 행 수·깊이 제한. */
type SplitSettingOptions = { maxRows?: number; maxDepth?: number };

/** Position of a value inside its parent: object key or array index. 부모 내 값의 위치(객체 키 또는 배열 인덱스). */
type SettingMember = string | number;

/** Tree node tracked during `splitSetting`. `splitSetting` 탐색 중 추적하는 트리 노드. */
type SettingTreeNode = {
  nodeId: number;
  memberKey: string | null;
  position: number | null;
};

function encodeUtf16(value: string): string {
  return encodeUtf16LeBase64(value);
}

function decodeUtf16(value: string): string {
  return decodeUtf16LeBase64(value);
}

function encodeMember(
  key: string | null,
  position: number | null,
): SettingMemberColumns {
  if (position !== null) {
    return { member_key: null, encoded_member_key: null, position };
  }

  if (key === null) {
    return { member_key: null, encoded_member_key: null, position: null };
  }

  if (canUseText(key)) {
    return { member_key: key, encoded_member_key: null, position: null };
  }

  return {
    member_key: null,
    encoded_member_key: encodeUtf16(key),
    position: null,
  };
}

function decodeMember(row: SettingValueRowLike): SettingMember {
  if (row.position !== null) {
    return Number(row.position);
  }
  if (row.member_key !== null) {
    return row.member_key;
  }
  return row.encoded_member_key === null
    ? ""
    : decodeUtf16(row.encoded_member_key);
}

/** Empty payload columns spread into every value row. 모든 값 행에 펼치는 빈 페이로드 컬럼. */
const UNSET_VALUE_COLUMNS = {
  text_value: null,
  encoded_text_value: null,
  number_value: null,
  boolean_value: null,
} as const;

/**
 * Encodes one value row, populating only the column matching the value's runtime type.
 * 런타임 타입에 해당하는 컬럼만 채워 값 행 하나를 인코딩한다.
 */
function encodeValueRow(
  columns: SettingValueKeyColumns,
  value: unknown,
): SettingValueRow {
  if (value === null || value === undefined) {
    return { ...columns, value_type: "null", ...UNSET_VALUE_COLUMNS };
  }

  if (Array.isArray(value)) {
    return { ...columns, value_type: "array", ...UNSET_VALUE_COLUMNS };
  }

  if (typeof value === "object") {
    return { ...columns, value_type: "object", ...UNSET_VALUE_COLUMNS };
  }

  if (typeof value === "string") {
    if (canUseText(value)) {
      return {
        ...columns,
        value_type: "text",
        ...UNSET_VALUE_COLUMNS,
        text_value: value,
      };
    }

    return {
      ...columns,
      value_type: "encoded-text",
      ...UNSET_VALUE_COLUMNS,
      encoded_text_value: encodeUtf16(value),
    };
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return {
      ...columns,
      value_type: "number",
      ...UNSET_VALUE_COLUMNS,
      number_value: value,
    };
  }

  if (typeof value === "boolean") {
    return {
      ...columns,
      value_type: "boolean",
      ...UNSET_VALUE_COLUMNS,
      boolean_value: value,
    };
  }

  throw new TypeError(`Unsupported PostgreSQL setting value: ${typeof value}`);
}

function splitSetting(
  key: string,
  value: unknown,
  options: SplitSettingOptions = {},
): SettingSplit {
  const maxRows = options.maxRows ?? 250000;
  const maxDepth = options.maxDepth ?? 128;
  const rows: SettingValueRow[] = [];
  let nextNodeId = 0;
  const visit = (
    current: unknown,
    parent: SettingTreeNode | null,
    depth: number,
  ): void => {
    if (depth > maxDepth) {
      throw new RangeError(
        `PostgreSQL setting ${key} exceeds the ${maxDepth} level limit`,
      );
    }

    if (nextNodeId >= maxRows) {
      throw new RangeError(
        `PostgreSQL setting ${key} exceeds the ${maxRows} row limit`,
      );
    }

    const nodeId = nextNodeId++;
    const memberKey = parent?.memberKey ?? null;
    const position = parent?.position ?? null;
    rows.push(
      encodeValueRow(
        {
          setting_key: key,
          node_id: nodeId,
          parent_node_id: parent?.nodeId ?? null,
          ...encodeMember(memberKey, position),
        },
        current,
      ),
    );
    visitChildren(current, nodeId, depth, visit);
  };
  visit(value, null, 0);
  return {
    setting: { key },
    values: rows,
  };
}

type VisitFn = (
  current: unknown,
  parent: SettingTreeNode | null,
  depth: number,
) => void;

function visitChildren(
  current: unknown,
  nodeId: number,
  depth: number,
  visit: VisitFn,
): void {
  if (Array.isArray(current)) {
    for (let index = 0; index < current.length; index++) {
      visit(current[index], { nodeId, memberKey: null, position: index }, depth + 1);
    }

    return;
  }
  if (current && typeof current === "object") {
    for (const [childKey, child] of Object.entries(current)) {
      visit(child, { nodeId, memberKey: childKey, position: null }, depth + 1);
    }
  }
}

/**
 * Decodes one value row according to its `value_type` kind.
 * `value_type`에 따라 값 행 하나를 디코딩한다.
 */
function decodeValueByKind(row: SettingValueRowLike): DecodedSettingNode {
  // Read via alias because legacy rows may carry unknown kinds.
  // 레거시 행에 알 수 없는 kind가 있을 수 있으므로 별칭으로 읽는다.
  const kind: string = row.value_type;
  switch (row.value_type) {
    case "null":
      return { kind: "scalar", value: null };
    case "text":
      return { kind: "scalar", value: row.text_value ?? "" };
    case "encoded-text":
      return {
        kind: "scalar",
        value: decodeUtf16(row.encoded_text_value ?? ""),
      };
    case "number":
      return { kind: "scalar", value: Number(row.number_value) };
    case "boolean":
      return { kind: "scalar", value: Boolean(row.boolean_value) };
    case "object":
      return { kind: "object", entries: new Map() };
    case "array":
      return { kind: "array", items: new Map() };
    default:
      throw new Error(
        `Unknown PostgreSQL setting value type: ${kind}`,
      );
  }
}

/** Attaches a child value to its parent container. 자식 값을 부모 컨테이너에 연결한다. */
function attachToParent(
  parent: SettingContainerNode,
  member: SettingMember,
  value: DecodedSettingNode,
): void {
  if (parent.kind === "array") {
    if (typeof member === "number") parent.items.set(member, value);
    return;
  }
  parent.entries.set(String(member), value);
}

/**
 * Materializes a decoded setting node back into a plain runtime value.
 * 디코딩된 설정 노드를 일반 런타임 값으로 복원한다.
 */
function materializeSettingNode(node: DecodedSettingNode): SettingValue {
  if (node.kind === "scalar") return node.value;
  if (node.kind === "array") {
    const items: Array<DecodedSettingNode | undefined> = [];
    for (const [index, child] of node.items) items[index] = child;
    return items.map((child) =>
      child === undefined ? null : materializeSettingNode(child),
    );
  }
  return Object.fromEntries(
    Array.from(
      node.entries,
      ([key, child]) => [key, materializeSettingNode(child)] as const,
    ),
  );
}

function groupValueRows(
  valueRows: readonly SettingValueRowLike[],
): Map<string, SettingValueRowLike[]> {
  const rowsBySetting: Map<string, SettingValueRowLike[]> = new Map();
  for (const row of valueRows) {
    let rows = rowsBySetting.get(row.setting_key);
    if (!rows) {
      rows = [];
      rowsBySetting.set(row.setting_key, rows);
    }
    rows.push(row);
  }
  return rowsBySetting;
}

function attachSettingRow(
  settingKey: string,
  row: SettingValueRowLike,
  valuesById: Map<number, DecodedSettingNode>,
): void {
  const value = decodeValueByKind(row);
  const nodeId = Number(row.node_id);
  valuesById.set(nodeId, value);
  if (row.parent_node_id === null) return;
  const parent = valuesById.get(row.parent_node_id);
  if (!parent || parent.kind === "scalar") {
    throw new Error(
      `Missing PostgreSQL setting parent: ${settingKey}/${row.parent_node_id}`,
    );
  }

  attachToParent(parent, decodeMember(row), value);
}

function rebuildSettingTree(
  settingKey: string,
  rows: readonly SettingValueRowLike[],
): SettingValue {
  const sorted = [...rows].sort(
    (left, right) => Number(left.node_id) - Number(right.node_id),
  );
  const valuesById: Map<number, DecodedSettingNode> = new Map();
  for (const row of sorted) {
    attachSettingRow(settingKey, row, valuesById);
  }
  const root = valuesById.get(0);
  if (!root) {
    throw new Error(`Missing PostgreSQL setting root value: ${settingKey}`);
  }
  return materializeSettingNode(root);
}

function rebuildSettings(
  settingRows: readonly SettingKeyRow[],
  valueRows: readonly SettingValueRowLike[],
): Record<string, SettingValue> {
  const rowsBySetting = groupValueRows(valueRows);
  const entries: Array<[string, SettingValue]> = settingRows.map((setting) => [
    setting.key,
    rebuildSettingTree(setting.key, rowsBySetting.get(setting.key) ?? []),
  ]);
  return Object.fromEntries(entries);
}

function rebuildSettingSubtree(
  rootNodeId: number,
  rows: readonly SettingValueRowLike[],
): unknown {
  const sorted = [...rows].sort(
    (a, b) => Number(a.node_id) - Number(b.node_id),
  );
  const valuesById: Map<number, DecodedSettingNode> = new Map();
  for (const row of sorted) {
    const value = decodeValueByKind(row);
    const nodeId = Number(row.node_id);
    valuesById.set(nodeId, value);
    if (nodeId === rootNodeId) continue;

    const parent = valuesById.get(Number(row.parent_node_id));
    if (!parent || parent.kind === "scalar") continue;

    attachToParent(parent, decodeMember(row), value);
  }
  const root = valuesById.get(rootNodeId);
  return root ? materializeSettingNode(root) : undefined;
}

export {
  encodeMember,
  decodeMember,
  rebuildSettings,
  rebuildSettingSubtree,
  splitSetting,
};
