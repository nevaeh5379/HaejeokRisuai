import { z } from "zod";
import type {
  customscript,
  loreBook,
  RisuPersona,
} from "../../shared/protocol/domain/database.ts";
import type { SettingFields } from "../../shared/protocol/domain/setting.ts";
import {
  customScriptSchema,
  loreBookSchema,
  risuPersonaSchema,
} from "./domainSchemas.ts";

/** One stored global lorebook header and its entries. */
export interface StoredGlobalLorebook {
  name: string;
  data: loreBook[];
}

const rawPersonaItemSchema = z.strictObject({
  ...risuPersonaSchema.shape,
  id: z.string().optional(),
  name: z.string().optional(),
  personaPrompt: z.string().optional(),
  icon: z.string().optional(),
});

const storedPersonaListSchema = z
  .array(rawPersonaItemSchema)
  .nullable()
  .optional();

const storedScriptsSchema = z.array(customScriptSchema).nullable().optional();

const rawGlobalLorebookSchema = z.strictObject({
  name: z.string().optional(),
  data: z.array(loreBookSchema).optional(),
});

const storedLorebookListSchema = z
  .array(rawGlobalLorebookSchema)
  .nullable()
  .optional();

/**
 * Normalizes persisted persona entries from the `personas` setting array.
 * `personas` 설정 배열에서 저장된 페르소나 항목을 정규화한다.
 *
 * @param raw - Stored `personas` setting value. 저장된 `personas` 설정 값.
 * @returns Normalized persona list. 정규화된 페르소나 목록.
 */
export function normalizePersonaList(
  raw: SettingFields["personas"] | undefined,
): RisuPersona[] {
  const items = storedPersonaListSchema.parse(raw);
  if (!items) return [];
  return items.map((item, index) => ({
    ...item,
    id: item.id !== undefined && item.id.length > 0 ? item.id : `persona-${index}`,
    name: item.name ?? "",
    personaPrompt: item.personaPrompt ?? "",
    icon: item.icon ?? "",
  }));
}

/**
 * Normalizes persisted global regex scripts from the `globalscript` setting array.
 * `globalscript` 설정 배열에서 저장된 전역 정규식 스크립트를 정규화한다.
 *
 * @param raw - Stored `globalscript` setting value. 저장된 `globalscript` 설정 값.
 * @returns Normalized script list. 정규화된 스크립트 목록.
 */
export function normalizeScripts(
  raw: SettingFields["globalscript"] | undefined,
): customscript[] {
  return storedScriptsSchema.parse(raw) ?? [];
}

/**
 * Normalizes persisted global lorebook entries from the `loreBook` setting array.
 * `loreBook` 설정 배열에서 저장된 전역 로어북 항목을 정규화한다.
 *
 * @param raw - Stored `loreBook` setting value. 저장된 `loreBook` 설정 값.
 * @returns Normalized global lorebooks. 정규화된 전역 로어북 목록.
 */
export function normalizeGlobalLorebooks(
  raw: SettingFields["loreBook"] | undefined,
): StoredGlobalLorebook[] {
  const items = storedLorebookListSchema.parse(raw);
  if (!items) return [];
  return items.map((item) => ({
    name: item.name ?? "",
    data: item.data ?? [],
  }));
}
