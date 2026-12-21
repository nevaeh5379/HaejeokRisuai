import { z } from "zod";
import type { loreBook } from "@risuai/protocol/domain/database.ts";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { selectSingleFile } from "../../util/util";
import { alertError, alertNormal } from "../../gui/alert";
import * as m from "src/paraglide/messages";
import { downloadFile } from "../../core/globalApi.svelte";

const loreBookSchema = z.looseObject({
  key: z.string().default(""),
  secondkey: z.string().default(""),
  insertorder: z.number().default(0),
  comment: z.string().default(""),
  content: z.string().default(""),
  mode: z
    .enum(["multiple", "constant", "normal", "child", "folder"])
    .default("normal"),
  alwaysActive: z.boolean().default(false),
  selective: z.boolean().default(false),
  extentions: z
    .looseObject({ risu_case_sensitive: z.boolean() })
    .optional(),
  activationPercent: z.number().optional(),
  loreCache: z
    .looseObject({ key: z.string(), data: z.array(z.string()) })
    .optional(),
  useRegex: z.boolean().optional(),
  bookVersion: z.number().optional(),
  id: z.string().optional(),
  folder: z.string().optional(),
});

const ccContextConfigSchema = z.object({
  budgetPriority: z.number().optional(),
  prefix: z.string().optional(),
  suffix: z.string().optional(),
});

const ccLorebookEntrySchema = z.object({
  key: z.array(z.string()).optional(),
  comment: z.string().optional(),
  content: z.string().optional(),
  order: z.number().optional(),
  constant: z.boolean().optional(),
  name: z.string().optional(),
  keywords: z.array(z.string()).optional(),
  priority: z.number().optional(),
  entry: z.string().optional(),
  secondary_keys: z.array(z.string()).optional(),
  selective: z.boolean().optional(),
  forceActivation: z.boolean().optional(),
  keys: z.array(z.string()).optional(),
  displayName: z.string().optional(),
  text: z.string().optional(),
  contextConfig: ccContextConfigSchema.optional(),
});

const ccLorebookEntriesSchema = z.record(
  z.string(),
  ccLorebookEntrySchema,
);

const risuLorebookFileSchema = z.looseObject({
  type: z.literal("risu"),
  data: z.array(loreBookSchema),
});

const externalLorebookFileSchema = z.looseObject({
  entries: ccLorebookEntriesSchema,
});

export interface CCLorebook {
  key: string[];
  comment: string;
  content: string;
  order: number;
  constant: boolean;
  name: string;
  keywords: string[];
  priority: number;
  entry: string;
  secondary_keys: string[];
  selective: boolean;
  forceActivation: boolean;
  keys: string[];
  displayName: string;
  text: string;
  contextConfig?: {
    budgetPriority: number;
    prefix: string;
    suffix: string;
  };
}

type ValidatedCCLorebook = z.infer<typeof ccLorebookEntrySchema>;

/**
 * Joins the first available key list into a comma-separated key string.
 * 사용 가능한 첫 번째 키 목록을 쉼표로 구분된 키 문자열로 결합합니다.
 *
 * @param entry - Validated external lorebook entry. 검증된 외부 로어북 항목입니다.
 * @returns Comma-separated key string. 쉼표로 구분된 키 문자열입니다.
 */
function joinExternalKeys(
  entry: ValidatedCCLorebook,
): string {
  if (entry.key) return entry.key.join(", ");
  if (entry.keys) return entry.keys.join(", ");
  if (entry.keywords) return entry.keywords.join(", ");
  return "";
}

/**
 * Converts validated external lorebook entries into Risu lorebooks.
 * 검증된 외부 로어북 항목을 Risu 로어북으로 변환합니다.
 *
 * @param entries - Validated external lorebook entries. 검증된 외부 로어북 항목입니다.
 * @returns Converted Risu lorebooks. 변환된 Risu 로어북입니다.
 */
function firstNonEmptyString(
  ...values: Array<string | undefined>
): string {
  for (const value of values) {
    if (value) return value;
  }
  return "";
}

function firstDefinedNumber(
  ...values: Array<number | undefined>
): number {
  for (const value of values) {
    if (value !== undefined) return value;
  }
  return 0;
}

function firstDefinedBoolean(
  ...values: Array<boolean | undefined>
): boolean {
  for (const value of values) {
    if (value !== undefined) return value;
  }
  return false;
}

/**
 * Converts one validated external lorebook entry.
 * 검증된 외부 로어북 항목 하나를 변환합니다.
 *
 * @param currentLore - Validated external entry. 검증된 외부 항목입니다.
 * @returns Converted Risu lorebook. 변환된 Risu 로어북입니다.
 */
function convertValidatedEntry(currentLore: ValidatedCCLorebook): loreBook {
  return {
    key: joinExternalKeys(currentLore),
    insertorder: firstDefinedNumber(
      currentLore.order,
      currentLore.priority,
      currentLore.contextConfig?.budgetPriority,
    ),
    comment: firstNonEmptyString(
      currentLore.comment,
      currentLore.name,
      currentLore.displayName,
    ),
    content: firstNonEmptyString(
      currentLore.content,
      currentLore.entry,
      currentLore.text,
    ),
    mode: "normal",
    alwaysActive: firstDefinedBoolean(
      currentLore.constant,
      currentLore.forceActivation,
    ),
    secondkey: currentLore.secondary_keys
      ? currentLore.secondary_keys.join(", ")
      : "",
    selective: currentLore.selective ?? false,
  };
}

function convertValidatedEntries(
  entries: Record<string, ValidatedCCLorebook>,
): loreBook[] {
  const lore: loreBook[] = [];
  for (const currentLore of Object.values(entries)) {
    lore.push(convertValidatedEntry(currentLore));
  }
  return lore;
}

/**
 * Converts external lorebook entries into Risu lorebooks.
 * 외부 로어북 항목을 Risu 로어북으로 변환합니다.
 */
export function convertExternalLorebook(entries: {
  [key: string]: CCLorebook;
}): loreBook[] {
  const parsed = ccLorebookEntriesSchema.safeParse(entries);
  if (!parsed.success) return [];
  return convertValidatedEntries(parsed.data);
}

/**
 * Parses an imported lorebook file payload at the import boundary.
 * 가져온 로어북 파일 페이로드를 가져오기 경계에서 해석합니다.
 *
 * @param raw - Parsed JSON payload. 해석된 JSON 페이로드입니다.
 * @returns Imported Risu lorebooks, or null when the shape is unsupported. 가져온 Risu 로어북 또는 지원되지 않는 형태이면 null입니다.
 */
function parseImportedLorebook(raw: unknown): loreBook[] | null {
  const risu = risuLorebookFileSchema.safeParse(raw);
  if (risu.success) return risu.data.data;
  const external = externalLorebookFileSchema.safeParse(raw);
  if (external.success) return convertValidatedEntries(external.data.entries);
  return null;
}

/**
 * Loads the existing lore list for the requested import/export mode.
 * 요청된 가져오기/내보내기 모드의 기존 로어 목록을 불러옵니다.
 *
 * @param mode - Import/export mode. 가져오기/내보내기 모드입니다.
 * @param chaId - Selected character identifier. 선택된 캐릭터 식별자입니다.
 * @param chatId - Selected chat identifier. 선택된 채팅 식별자입니다.
 * @returns Existing lore entries. 기존 로어 항목입니다.
 */
async function loadLoreForMode(
  mode: "global" | "local" | "sglobal",
  chaId: string,
  chatId: string | undefined,
): Promise<loreBook[] | null> {
  const sql = await getSqlStorage();
  if (mode === "global") {
    const char = await sql.character.read(chaId, "globalLore");
    return [...char.globalLore];
  }
  if (!chatId) return null;
  const chat = await sql.chat.read(chatId, "localLore");
  return [...chat.localLore];
}

export async function importLoreBook(mode: "global" | "local" | "sglobal") {
  const chaId = activeSelection.chaId;
  if (!chaId) return;
  const chatId = activeSelection.chatId;
  const lore = await loadLoreForMode(mode, chaId, chatId ?? undefined);
  if (!lore) return;
  const loreFile = await selectSingleFile(["json", "lorebook"]);
  if (!loreFile) return;

  try {
    const raw: unknown = JSON.parse(Buffer.from(loreFile.data).toString("utf-8"));
    const imported = parseImportedLorebook(raw);
    if (imported) {
      for (const data of imported) lore.push(data);
    }
    const sql = await getSqlStorage();
    if (mode === "global") {
      await sql.character.update(chaId, { globalLore: lore });
    } else if (chatId) {
      await sql.chat.update(chatId, { localLore: lore });
    }
  } catch (error) {
    void alertError(error);
  }
}

export async function exportLoreBook(mode: "global" | "local" | "sglobal") {
  try {
    const sql = await getSqlStorage();
    let lore: loreBook[] | undefined;
    if (mode === "global") {
      const chaId = activeSelection.chaId;
      if (chaId) {
        const char = await sql.character
          .read(chaId, "globalLore")
          .catch(() => null);
        lore = char?.globalLore;
      }
    } else {
      const chatId = activeSelection.chatId;
      if (chatId) {
        const chat = await sql.chat
          .read(chatId, "localLore")
          .catch(() => null);
        lore = chat?.localLore;
      }
    }
    const stringl = Buffer.from(
      JSON.stringify({
        type: "risu",
        ver: 1,
        data: lore,
      }),
      "utf-8",
    );

    await downloadFile(`lorebook_export.json`, stringl);

    alertNormal(m.successExport());
  } catch (error) {
    void alertError(error);
  }
}
