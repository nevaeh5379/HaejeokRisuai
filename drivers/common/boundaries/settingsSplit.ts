import type {
  SettingScalarRow,
  SettingValueKeyColumns,
  SettingValueRow,
} from "../relationalRows.ts";
import {
  encodeUtf16LeBase64,
  isValidUtf8,
} from "../../sqlite/kysely/binaryEncoding.ts";

/**
 * Returns whether a string can be stored directly as UTF-8 text without NUL or lone surrogates.
 * 문자열이 NUL이나 단독 서로게이트 없이 UTF-8 텍스트로 직접 저장 가능한지 반환한다.
 */
function canUseText(value: string): boolean {
  return !value.includes("\0") && isValidUtf8(value);
}

/** Member columns of one `system.setting_values` row. `system.setting_values` 행의 멤버 컬럼. */
type SettingMemberColumns = Pick<
  SettingValueKeyColumns,
  "member_key" | "encoded_member_key" | "position"
>;

/** Key-only `system.settings` row. 키만 포함하는 `system.settings` 행. */
type SettingKeyRow = Pick<SettingScalarRow, "key">;

/** Output of `splitSetting`: root row and all value nodes. `splitSetting` 결과(루트 행과 모든 값 노드). */
export type SettingSplit = { setting: SettingKeyRow; values: SettingValueRow[] };

/** Row and depth limits for `splitSetting`. `splitSetting`의 행 수·깊이 제한. */
export type SplitSettingOptions = { maxRows?: number; maxDepth?: number };

/** Tree node tracked during `splitSetting`. `splitSetting` 탐색 중 추적하는 트리 노드. */
type SettingTreeNode = {
  nodeId: number;
  memberKey: string | null;
  position: number | null;
};

/**
 * Encodes an object member key or array position into `system.setting_values` key columns.
 * 객체 멤버 키 또는 배열 위치를 `system.setting_values` 키 컬럼으로 인코딩한다.
 *
 * @param key - Object member key, or `null` for root/array entries. 객체 멤버 키 또는 루트/배열 항목일 때 `null`.
 * @param position - Array index, or `null` for root/object entries. 배열 인덱스 또는 루트/객체 항목일 때 `null`.
 * @returns Encoded member columns. 인코딩된 멤버 컬럼.
 */
export function encodeMember(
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
    encoded_member_key: encodeUtf16LeBase64(key),
    position: null,
  };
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
      encoded_text_value: encodeUtf16LeBase64(value),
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
      visit(
        current[index],
        { nodeId, memberKey: null, position: index },
        depth + 1,
      );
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
 * Splits a setting value tree into a root key row and flattened `system.setting_values` rows.
 * 설정 값 트리를 루트 키 행과 평탄화된 `system.setting_values` 행으로 분할한다.
 *
 * @param key - Setting key. 설정 키.
 * @param value - Value to flatten. 평탄화할 값.
 * @param options - Optional row and depth limits. 선택적 행 수 및 깊이 제한.
 * @returns Root setting row and encoded value rows. 루트 설정 행과 인코딩된 값 행 목록.
 */
export function splitSetting(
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
