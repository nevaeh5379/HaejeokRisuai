import type { SettingFields } from "../../../shared/protocol/domain/setting.ts";
import { PostgresPayloadError } from "../storageErrors.ts";

/** Concrete value accepted by a persisted root setting. 저장된 루트 설정이 허용하는 구체 값. */
type SettingValue = SettingFields[keyof SettingFields];

/** Scalar columns shared by every vendor's settings row. 모든 벤더 설정 행이 공유하는 스칼라 컬럼. */
export type ScalarSettingColumns<TBoolean> = {
  text_val: string | null;
  num_val: number | null;
  bool_val: TBoolean | null;
};

/** Scalar settings row shared by every vendor, with a vendor boolean column. 벤더 불리언 컬럼을 포함한 공유 스칼라 설정 행. */
export type ScalarSettingRow<TBoolean> = ScalarSettingColumns<TBoolean> & {
  key: string;
};

/**
 * Validates one decoded root setting value at the storage boundary.
 * 저장소 경계에서 디코딩된 루트 설정 값 하나를 검증한다.
 *
 * @param value - Decoded value from a settings column. 설정 컬럼에서 디코딩한 값.
 * @returns The validated setting value. 검증된 설정 값.
 */
export function toSettingValue(value: unknown): SettingValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "object"
  ) {
    return value;
  }
  throw new PostgresPayloadError("Setting value has an unsupported type");
}

/**
 * Builds scalar setting column mappers around a vendor's boolean encoding.
 * 벤더별 불리언 인코딩에 맞춘 스칼라 설정 컬럼 매퍼를 만든다.
 *
 * @param options - Vendor boolean/number encoding callbacks. 벤더별 불리언·숫자 인코딩 콜백.
 * @returns Column encoder and decoder functions. 컬럼 인코더 및 디코더 함수.
 */
export function createSettingColumnMappers<TBoolean>(options: {
  encodeBool: (value: boolean) => TBoolean;
  decodeBool: (value: TBoolean) => boolean;
  /** Drivers that hand `num_val` back as a string need `Number`. */
  decodeNumber?: (value: number) => number;
}) {
  function mapSettingValueToColumns(
    value: unknown,
  ): ScalarSettingColumns<TBoolean> {
    if (typeof value === "boolean") {
      return {
        text_val: null,
        num_val: null,
        bool_val: options.encodeBool(value),
      };
    }

    if (typeof value === "number" && Number.isFinite(value)) {
      return { text_val: null, num_val: value, bool_val: null };
    }

    if (typeof value === "string") {
      return { text_val: value, num_val: null, bool_val: null };
    }

    return { text_val: null, num_val: null, bool_val: null };
  }

  function mapColumnsToSettingValue(
    row: Omit<ScalarSettingRow<TBoolean>, "key">,
  ): SettingValue {
    if (row.bool_val !== null) return options.decodeBool(row.bool_val);
    if (row.num_val !== null) {
      return options.decodeNumber
        ? options.decodeNumber(row.num_val)
        : row.num_val;
    }

    if (row.text_val === null) return null;
    const text = row.text_val;
    if (text.startsWith("{") || text.startsWith("[") || text === "null") {
      try {
        const parsed: unknown = JSON.parse(text);
        return toSettingValue(parsed);
      } catch {
        return text;
      }
    }

    return text;
  }

  return { mapSettingValueToColumns, mapColumnsToSettingValue };
}
