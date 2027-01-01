import { z } from "zod";
import { DEFAULT_SETTINGS, type LogExporterSettings } from "./types";
import { strictLogExporterSettingsPatchSchema as settingsPatchSchema } from "./settingsSchema";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { createSettingsMerger } from "../boundaries/ui";

/**
 * Settings persistence for the Log Exporter.
 *
 * Uses RisuAI's plugin custom storage (settingsStore), which persists to the
 * active SQL backend and syncs with drive backups — no iframe bridge needed.
 */

const CHAR_SETTINGS_KEY = "logExporterCharacterSettings";
const GLOBAL_SETTINGS_KEY = "logExporterGlobalSettings";

type CharacterSettingsMap = Record<string, Partial<LogExporterSettings>>;

const charSettingsMapSchema = z.record(z.string(), settingsPatchSchema);

const globalSettingsSchema = z.strictObject({
  filteredParticipants: z.array(z.string()).optional(),
});

/**
 * Global Log Exporter settings inferred from {@link globalSettingsSchema}.
 * {@link globalSettingsSchema}에서 추론한 전역 Log Exporter 설정 타입.
 */
export type GlobalExporterSettings = z.infer<typeof globalSettingsSchema>;

export async function loadAllCharSettings(): Promise<CharacterSettingsMap> {
  try {
    const sql = await getSqlStorage();
    const raw = await sql.pluginCustomStorage.get(CHAR_SETTINGS_KEY);
    if (raw === undefined) return {};
    const parsed = charSettingsMapSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : {};
  } catch (e) {
    console.error("[logexporter] Failed to load character settings:", e);
    return {};
  }
}

/** Reads one character's stored settings without narrowing away absence. */
function pickCharSettings(
  all: CharacterSettingsMap,
  charId: string,
): Partial<LogExporterSettings> | undefined {
  return all[charId];
}

export async function loadCharSettings(
  charId: string,
): Promise<Partial<LogExporterSettings>> {
  const all = await loadAllCharSettings();
  return pickCharSettings(all, charId) ?? {};
}

export async function saveCharSettings(
  charId: string,
  settings: Partial<LogExporterSettings>,
): Promise<void> {
  try {
    const all = await loadAllCharSettings();
    const previous = pickCharSettings(all, charId);
    all[charId] = { ...previous, ...settings };
    const sql = await getSqlStorage();
    await sql.pluginCustomStorage.set(CHAR_SETTINGS_KEY, JSON.stringify(all));
  } catch (e) {
    console.error("[logexporter] Failed to save character settings:", e);
  }
}

export async function loadGlobalExporterSettings(): Promise<GlobalExporterSettings> {
  try {
    const sql = await getSqlStorage();
    const raw = await sql.pluginCustomStorage.get(GLOBAL_SETTINGS_KEY);
    if (raw === undefined) return {};
    const parsed = globalSettingsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : {};
  } catch (e) {
    console.error("[logexporter] Failed to load global settings:", e);
    return {};
  }
}

export async function saveGlobalExporterSettings(
  patch: Partial<GlobalExporterSettings>,
): Promise<void> {
  try {
    const merged = { ...(await loadGlobalExporterSettings()), ...patch };
    const sql = await getSqlStorage();
    await sql.pluginCustomStorage.set(
      GLOBAL_SETTINGS_KEY,
      JSON.stringify(merged),
    );
  } catch (e) {
    console.error("[logexporter] Failed to save global settings:", e);
  }
}

/** Merges saved character settings onto defaults. */
export const mergeWithDefaults = createSettingsMerger<LogExporterSettings>(
  settingsPatchSchema,
  DEFAULT_SETTINGS,
);