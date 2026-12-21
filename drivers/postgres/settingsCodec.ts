// Flattens one setting value into `system.settings` plus `system.setting_values`
// rows, and rebuilds the value from those rows. The row shapes are the shared
// ones in `../relationalRows.ts`, so every vendor driver reads and writes the
// same columns through this codec.

import type {
  SettingScalarRow,
  SettingValueKeyColumns,
  SettingValueRow,
  SettingValueType,
} from "../common/relationalRows.ts";
import type { JsonObject, JsonValue } from "../../shared/protocol/json.ts";
import { objectProperty } from "../../shared/protocol/objectProperty.ts";
import { canUseText } from "./jsonCodec.ts";

/** Member columns of one `system.setting_values` row. `system.setting_values` 행의 멤버 컬럼. */
type SettingMemberColumns = Pick<
  SettingValueKeyColumns,
  "member_key" | "encoded_member_key" | "position"
>;

/**
 * Decoded value type for each stored kind. `array` and `object` start as empty
 * containers filled by child rows of the same setting.
 * 저장 kind별 디코딩 결과 타입. `array`와 `object`는 같은 설정의 자식 행이 채우는 빈 컨테이너로 시작한다.
 */
type SettingDecodedValues = {
  null: null;
  text: string;
  "encoded-text": string;
  number: number;
  boolean: boolean;
  array: JsonValue[];
  object: JsonObject;
};

/** Value of any stored kind. 모든 저장 kind의 값. */
type SettingDecodedValue = SettingDecodedValues[SettingValueType];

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
  return Buffer.from(value, "utf16le").toString("base64");
}

function decodeUtf16(value: string): string {
  return Buffer.from(value, "base64").toString("utf16le");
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
    for (const childKey of Object.keys(current)) {
      const child = objectProperty(current, childKey);
      visit(child, { nodeId, memberKey: childKey, position: null }, depth + 1);
    }
  }
}

/**
 * Decodes one value row according to its `value_type` kind.
 * `value_type`에 따라 값 행 하나를 디코딩한다.
 */
function decodeValueByKind(row: SettingValueRowLike): SettingDecodedValue {
  // Read via alias because legacy rows may carry unknown kinds.
  // 레거시 행에 알 수 없는 kind가 있을 수 있으므로 별칭으로 읽는다.
  const kind: string = row.value_type;
  switch (row.value_type) {
    case "null":
      return null;
    case "text":
      return row.text_value ?? "";
    case "encoded-text":
      return decodeUtf16(row.encoded_text_value ?? "");
    case "number":
      return Number(row.number_value);
    case "boolean":
      return Boolean(row.boolean_value);
    case "object":
      return {};
    case "array":
      return [];
    default:
      throw new Error(
        `Unknown PostgreSQL setting value type: ${kind}`,
      );
  }
}

/** Attaches a child value to its parent container. 자식 값을 부모 컨테이너에 연결한다. */
function attachToParent(
  parent: JsonObject | JsonValue[],
  member: SettingMember,
  value: SettingDecodedValue,
): void {
  if (Array.isArray(parent)) {
    if (typeof member === "number") parent[member] = value;
    return;
  }
  parent[String(member)] = value;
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
  database: JsonObject,
  settingKey: string,
  row: SettingValueRowLike,
  valuesById: Map<number, SettingDecodedValue>,
): void {
  const value = decodeValueByKind(row);
  const nodeId = Number(row.node_id);
  valuesById.set(nodeId, value);
  if (row.parent_node_id === null) {
    database[settingKey] = value;
    return;
  }
  const parent = valuesById.get(row.parent_node_id);
  if (!parent || typeof parent !== "object") {
    throw new Error(
      `Missing PostgreSQL setting parent: ${settingKey}/${row.parent_node_id}`,
    );
  }

  attachToParent(parent, decodeMember(row), value);
}

function rebuildSettingTree(
  database: JsonObject,
  settingKey: string,
  rows: readonly SettingValueRowLike[],
): void {
  const sorted = [...rows].sort(
    (left, right) => Number(left.node_id) - Number(right.node_id),
  );
  const valuesById: Map<number, SettingDecodedValue> = new Map();
  for (const row of sorted) {
    attachSettingRow(database, settingKey, row, valuesById);
  }
  if (!valuesById.has(0)) {
    throw new Error(`Missing PostgreSQL setting root value: ${settingKey}`);
  }
}

function rebuildSettings(
  settingRows: readonly SettingKeyRow[],
  valueRows: readonly SettingValueRowLike[],
): JsonObject {
  const rowsBySetting = groupValueRows(valueRows);
  const database: JsonObject = {};
  for (const setting of settingRows) {
    rebuildSettingTree(
      database,
      setting.key,
      rowsBySetting.get(setting.key) ?? [],
    );
  }
  return database;
}

function rebuildSettingSubtree(
  rootNodeId: number,
  rows: readonly SettingValueRowLike[],
): SettingDecodedValue | undefined {
  const sorted = [...rows].sort(
    (a, b) => Number(a.node_id) - Number(b.node_id),
  );
  const valuesById: Map<number, SettingDecodedValue> = new Map();
  for (const row of sorted) {
    const value = decodeValueByKind(row);
    const nodeId = Number(row.node_id);
    valuesById.set(nodeId, value);
    if (nodeId === rootNodeId) continue;

    const parent = valuesById.get(Number(row.parent_node_id));
    if (!parent || typeof parent !== "object") continue;

    attachToParent(parent, decodeMember(row), value);
  }
  return valuesById.get(rootNodeId);
}

export {
  encodeMember,
  decodeMember,
  rebuildSettings,
  rebuildSettingSubtree,
  splitSetting,
};
