// Flattens one setting value into `system.settings` plus `system.setting_values`
// rows, and rebuilds the value from those rows. The row shapes are the shared
// ones in `../relationalRows.ts`, so every vendor driver reads and writes the
// same columns through this codec.

import {
  array,
  boolean,
  literal,
  nullable,
  null as nullSchema,
  number,
  object,
  parse,
  string,
  variant,
} from "valibot";
import type {
  SettingScalarRow,
  SettingValueKeyColumns,
  SettingValueRow,
  SettingValueType,
} from "../common/relationalRows.ts";
import type { JsonObject, JsonValue } from "../../shared/protocol/json.ts";
import { objectProperty } from "../../shared/protocol/objectProperty.ts";
import { canUseText } from "./jsonCodec.ts";

/** Member columns of one `system.setting_values` row. */
type SettingMemberColumns = Pick<
  SettingValueKeyColumns,
  "member_key" | "encoded_member_key" | "position"
>;

/**
 * Value that each stored kind decodes to. `array` and `object` decode to the
 * empty seed that the child rows of the same setting then fill in.
 * `array`/`object`는 같은 설정의 자식 행이 채워 넣을 빈 시작값으로 디코딩합니다.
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

/** Value of any stored kind, used where the row is not narrowed. */
type SettingDecodedValue = SettingDecodedValues[SettingValueType];

/** Key-only `system.settings` row; the value itself lives in the value rows. */
type SettingKeyRow = Pick<SettingScalarRow, "key">;

/**
 * Value row as it arrives from a Kysely `SELECT`: every payload column is
 * nullable and `value_type` is the full kind union. `parseSettingValueRows`
 * narrows these rows into the discriminated `SettingValueRow` union at runtime.
 * Kysely `SELECT`로收到的值行：所有 payload 列可空、`value_type` 为完整 kind 联合；
 * `parseSettingValueRows` 在运行时将其收窄为判别联合 `SettingValueRow`。
 */
export type SettingValueRowLike = SettingValueKeyColumns & {
  value_type: SettingValueType;
  text_value: string | null;
  encoded_text_value: string | null;
  number_value: number | null;
  boolean_value: boolean | null;
};

/** Shared key columns of every `system.*_values` row. */
const SETTING_VALUE_KEY_SHAPE = {
  setting_key: string(),
  node_id: number(),
  parent_node_id: nullable(number()),
  member_key: nullable(string()),
  encoded_member_key: nullable(string()),
  position: nullable(number()),
};

/** Variant schema discriminating one stored value kind, payload columns included. */
const settingValueRowSchema = variant("value_type", [
  object({
    ...SETTING_VALUE_KEY_SHAPE,
    value_type: literal("null"),
    text_value: nullSchema(),
    encoded_text_value: nullSchema(),
    number_value: nullSchema(),
    boolean_value: nullSchema(),
  }),
  object({
    ...SETTING_VALUE_KEY_SHAPE,
    value_type: literal("text"),
    text_value: string(),
    encoded_text_value: nullSchema(),
    number_value: nullSchema(),
    boolean_value: nullSchema(),
  }),
  object({
    ...SETTING_VALUE_KEY_SHAPE,
    value_type: literal("encoded-text"),
    text_value: nullSchema(),
    encoded_text_value: string(),
    number_value: nullSchema(),
    boolean_value: nullSchema(),
  }),
  object({
    ...SETTING_VALUE_KEY_SHAPE,
    value_type: literal("number"),
    text_value: nullSchema(),
    encoded_text_value: nullSchema(),
    number_value: number(),
    boolean_value: nullSchema(),
  }),
  object({
    ...SETTING_VALUE_KEY_SHAPE,
    value_type: literal("boolean"),
    text_value: nullSchema(),
    encoded_text_value: nullSchema(),
    number_value: nullSchema(),
    boolean_value: boolean(),
  }),
  object({
    ...SETTING_VALUE_KEY_SHAPE,
    value_type: literal("array"),
    text_value: nullSchema(),
    encoded_text_value: nullSchema(),
    number_value: nullSchema(),
    boolean_value: nullSchema(),
  }),
  object({
    ...SETTING_VALUE_KEY_SHAPE,
    value_type: literal("object"),
    text_value: nullSchema(),
    encoded_text_value: nullSchema(),
    number_value: nullSchema(),
    boolean_value: nullSchema(),
  }),
]);

/**
 * Runtime-narrows raw `SELECT` value rows into the discriminated union the
 * codec consumes. Throws on rows whose `value_type` and payload columns disagree.
 * 原始 `SELECT` 值行在运行时被收窄为 codec 消费的判别联合；kind 与 payload 列不一致的行会抛出。
 */
export function parseSettingValueRows(
  rows: readonly SettingValueRowLike[],
): SettingValueRow[] {
  return parse(array(settingValueRowSchema), [...rows]);
}

/** Rows produced by `splitSetting`: the root row and every value node. */
type SettingSplit = { setting: SettingKeyRow; values: SettingValueRow[] };

/** Row and depth limits of the `splitSetting` walk. */
type SplitSettingOptions = { maxRows?: number; maxDepth?: number };

/** Place of a value inside its parent: an object key or an array index. */
type SettingMember = string | number;

/** One node of the `splitSetting` walk: its id and its place in the tree. */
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

function decodeMember(row: SettingValueRow): SettingMember {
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

/** Columns that carry no payload, spread into every value row. */
const UNSET_VALUE_COLUMNS = {
  text_value: null,
  encoded_text_value: null,
  number_value: null,
  boolean_value: null,
} as const;

/**
 * One value row for the given locating columns. The value's runtime type
 * selects the row kind, and only that kind's own column is populated.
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
 * Decodes one value row. The row kind decides the result type: the switch
 * narrows the discriminated row, so each kind's own column is read directly.
 * 행의 kind가 결과 타입을 정하므로, switch가 판별 유니온을 좁혀
 * 각 kind의 컬럼을 캐스트 없이 읽습니다.
 */
function decodeValueByKind(row: SettingValueRow): SettingDecodedValue {
  // Read through the alias: a legacy row can carry a kind this codec never wrote.
  const kind: string = row.value_type;
  switch (row.value_type) {
    case "null":
      return null;
    case "text":
      return row.text_value;
    case "encoded-text":
      return decodeUtf16(row.encoded_text_value);
    case "number":
      return Number(row.number_value);
    case "boolean":
      return row.boolean_value;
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

/** Attaches one child value to the parent value its row points at. */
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
  valueRows: readonly SettingValueRow[],
): Map<string, SettingValueRow[]> {
  const rowsBySetting: Map<string, SettingValueRow[]> = new Map();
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
  row: SettingValueRow,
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
  rows: readonly SettingValueRow[],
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
  valueRows: readonly SettingValueRow[],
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
  rows: readonly SettingValueRow[],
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
