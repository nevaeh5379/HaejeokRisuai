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

const coldStorageObjectSchema = z.union([
  z.object({ character: plainObjectSchema }),
  z.object({ message: z.instanceof(Array) }),
]);

const coldStorageBackupDataSchema = z.union([
  z.instanceof(Array),
  coldStorageObjectSchema,
]);

/**
 * Checks whether a decoded cold-storage entry matches a character or message backup shape.
 * 디코딩된 콜드 스토리지 항목이 캐릭터 또는 메시지 백업 형태와 일치하는지 확인한다.
 *
 * @param data - Decoded cold-storage JSON payload. 디코딩된 콜드 스토리지 JSON 페이로드.
 * @returns `true` when the payload is an array or carries a `character` or `message` slot. 페이로드가 배열이거나 `character`·`message` 슬롯을 가지면 `true`.
 */
export function isColdStorageBackupData(data: unknown): boolean {
  return coldStorageBackupDataSchema.safeParse(data).success;
}

/**
 * Portable SQL record emitted during legacy or streaming backup conversion.
 * 레거시 또는 스트리밍 백업 변환 중 생성되는 포터블 SQL 레코드.
 */
export type LegacyBackupSqlRecord =
  | {
      type: "author-note";
      data: {
        id: string;
        name: string;
        content: string;
        contentHash: string;
        updatedAt: number;
      };
    }
  | { type: "author-note-settings"; allowScriptWrite: boolean }
  | { type: "meta"; formatVersion: 1; revision: number }
  | { type: "setting"; key: string; value: unknown }
  | { type: "plugin-storage"; key: string; value: string }
  | {
      type: "plugin";
      position: number;
      id: string;
      data: unknown;
      script: string;
    }
  | { type: "module"; position: number; id: string; data: unknown }
  | { type: "preset"; position: number; id: string; data: unknown }
  | { type: "character"; position: number; id: string; data: unknown }
  | {
      type: "chat";
      characterId: string;
      position: number;
      id: string;
      data: unknown;
    }
  | { type: "branch"; chatId: string; data: unknown }
  | { type: "active-branch"; chatId: string; branchId: string }
  | {
      type: "message";
      chatId: string;
      id: string;
      position: number;
      parentMessageId?: string;
      originBranchId: string;
      data: unknown;
    };

/**
 * Checks whether an arbitrary root database property should be skipped when
 * converting a legacy database into setting records.
 * 레거시 데이터베이스를 설정 레코드로 변환할 때 임의 루트 속성을 건너뛸지 확인한다.
 *
 * @param key - Root property key. 루트 속성 키.
 * @param value - Root property value. 루트 속성 값.
 * @param options - Exclusion sets and preset presence flag. 제외 키 집합 및 프리셋 존재 여부.
 * @returns `true` when the setting should be skipped. 건너뛰어야 하면 `true`.
 */
export function isSkippedLegacySetting(
  key: string,
  value: unknown,
  options: {
    excludedKeys: ReadonlySet<string>;
    personaMirrorKeys: ReadonlySet<string>;
    hasPresets: boolean;
  },
): boolean {
  if (
    options.excludedKeys.has(key) ||
    options.personaMirrorKeys.has(key) ||
    value === undefined ||
    typeof value === "function"
  ) {
    return true;
  }
  return key === "activeBotPresetId" && options.hasPresets;
}

/**
 * Checks whether a candidate value matches a supported backup record schema.
 * 후보 값이 지원되는 백업 레코드 스키마와 일치하는지 확인한다.
 *
 * @param schema - Concrete schema checking the record's `type` field. 레코드의 `type` 필드를 검증하는 구체 스키마.
 * @param record - Candidate backup record value. 검사할 백업 레코드 후보 값.
 * @returns `true` when the candidate matches the schema. 스키마와 일치하면 `true`.
 */
export function matchesSupportedDatabaseRecord(
  schema: z.ZodType<object>,
  record: unknown,
): boolean {
  return schema.safeParse(record).success;
}

/**
 * Formats the first Zod validation issue as a path + code + message string
 * without interpolating any sensitive payload values.
 * 민감한 페이로드 값을 노출하지 않고 첫 번째 Zod 검증 이슈를 경로·코드·메시지 문자열로 포맷한다.
 *
 * @param error - Zod validation error. Zod 검증 오류.
 * @returns Diagnostic summary safe for error messages. 오류 메시지에 안전한 진단 요약.
 */
export function formatBoundaryZodIssue(error: z.ZodError): string {
  const issue = error.issues.at(0);
  if (!issue) return "schema mismatch";
  const path = issue.path.length > 0 ? issue.path.join(".") : "<root>";
  return `${path}: ${issue.code} (${issue.message})`;
}
