import { z } from "zod";

/**
 * Matches a non-array object reference without cloning or stripping its keys.
 * 키를 복제하거나 제거하지 않고 비배열 객체 참조를 검증하는 스키마.
 */
export const plainObjectSchema = z
  .instanceof(Object)
  .refine((value) => !Array.isArray(value), "Expected a plain object");

/**
 * Matches one JSON-compatible field value without recursively cloning nested containers.
 * 중첩 컨테이너를 재귀적으로 복제하지 않고 JSON 호환 필드 값 하나를 검증하는 스키마.
 */
export const fieldValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.instanceof(Object),
]);

/**
 * Concrete type of one JSON-compatible backup field value.
 * JSON 호환 백업 필드 값 하나의 구체 타입.
 */
export type FieldValue = z.infer<typeof fieldValueSchema>;

/**
 * Extracts only the optional `pluginCustomStorage` object slot from a legacy database object.
 * 레거시 데이터베이스 객체에서 선택적 `pluginCustomStorage` 객체 슬롯만 추출하는 스키마.
 */
const legacyDatabaseMetaSchema = z.object({
  pluginCustomStorage: plainObjectSchema.optional(),
});

/**
 * Validated unstripped legacy database reference paired with its optional cold-storage slot.
 * 키가 제거되지 않은 검증된 레거시 데이터베이스 참조와 선택적 콜드 스토리지 슬롯.
 */
export interface LegacyDatabaseView {
  database: object;
  pluginCustomStorage?: object;
}

/**
 * Validates a decoded legacy database object without copying or stripping arbitrary keys.
 * 임의 키를 복사하거나 제거하지 않고 디코딩된 레거시 데이터베이스 객체를 검증한다.
 *
 * @param raw - Decoded backup database candidate. 디코딩된 백업 데이터베이스 후보 값.
 * @returns Validated database reference and optional `pluginCustomStorage`, or `null` when invalid. 검증된 데이터베이스 참조와 선택적 `pluginCustomStorage`, 또는 유효하지 않으면 `null`.
 */
export function parseLegacyDatabaseView(
  raw: unknown,
): LegacyDatabaseView | null {
  const parsed = plainObjectSchema.safeParse(raw);
  if (!parsed.success) return null;
  const meta = legacyDatabaseMetaSchema.safeParse(parsed.data);
  if (!meta.success) return null;
  return {
    database: parsed.data,
    ...(meta.data.pluginCustomStorage
      ? { pluginCustomStorage: meta.data.pluginCustomStorage }
      : {}),
  };
}
