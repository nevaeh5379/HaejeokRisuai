import { z } from "zod";
import { DEFAULT_SETTINGS, type LogExporterSettings } from "./types";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";

/**
 * Settings persistence for the Log Exporter.
 *
 * Uses RisuAI's plugin custom storage (settingsStore), which persists to the
 * active SQL backend and syncs with drive backups — no iframe bridge needed.
 */

const CHAR_SETTINGS_KEY = "logExporterCharacterSettings";
const GLOBAL_SETTINGS_KEY = "logExporterGlobalSettings";

type CharacterSettingsMap = Record<string, Partial<LogExporterSettings>>;

/** Zod schema validating one persisted settings patch (unknown keys pass through). */
const settingsPatchSchema = z.strictObject({
  format: z.enum(["basic", "html", "markdown", "text"]).optional(),
  theme: z
    .enum(["basic", "custom", "modern", "smart", "simple", "log", "raw"])
    .optional(),
  color: z
    .enum([
      "dark",
      "classic",
      "light",
      "sepia",
      "ocean",
      "forest",
      "sunset",
      "cyberpunk",
      "monochrome",
      "highcontrast",
      "darkcontrast",
    ])
    .optional(),
  customCss: z.string().optional(),
  showHeader: z.boolean().optional(),
  showHeaderIcon: z.boolean().optional(),
  headerTags: z.string().optional(),
  headerLayout: z
    .enum(["default", "compact", "banner", "smart", "cover"])
    .optional(),
  headerBannerUrl: z.string().optional(),
  headerBannerBlur: z.boolean().optional(),
  headerBannerAlign: z.number().optional(),
  showFooter: z.boolean().optional(),
  footerLeft: z.string().optional(),
  footerCenter: z.string().optional(),
  footerRight: z.string().optional(),
  showAvatar: z.boolean().optional(),
  avatarPosition: z
    .enum(["left", "right", "opposite", "top-left", "top-right", "opposite-top"])
    .optional(),
  avatarShape: z
    .enum(["theme", "circle", "square", "rounded", "squircle"])
    .optional(),
  showBubble: z.boolean().optional(),
  expandHover: z.boolean().optional(),
  embedImages: z.boolean().optional(),
  replacementRules: z
    .array(
      z.strictObject({
        id: z.string(),
        pattern: z.string(),
        replacement: z.string(),
        flags: z.string().optional(),
        isRegex: z.boolean().optional(),
        isEnabled: z.boolean().optional(),
      }),
    )
    .optional(),
  disableAnimations: z.boolean().optional(),
  rawHtmlView: z.boolean().optional(),
  isEditable: z.boolean().optional(),
  allowHtmlRendering: z.boolean().optional(),
  customFilters: z.record(z.string(), z.boolean()).optional(),
  htmlScaleMode: z.enum(["font", "full"]).optional(),
  htmlScaleFactor: z.number().optional(),
  previewFontSize: z.number().optional(),
  previewWidth: z.number().optional(),
  imageResolution: z.union([z.number(), z.literal("auto")]).optional(),
  imageLibrary: z.literal("html-to-image").optional(),
  imageFormat: z.enum(["png", "jpeg", "webp"]).optional(),
  splitImage: z.enum(["none", "chunk", "message"]).optional(),
  maxImageHeight: z.number().optional(),
  convertWebM: z.boolean().optional(),
  imageScale: z.number().optional(),
  imageAlign: z.enum(["left", "center", "right"]).optional(),
  imageStyle: z.enum(["none", "gallery", "modern", "tape"]).optional(),
  imageCropActive: z.boolean().optional(),
  imageCropAspectRatio: z.string().optional(),
  imageCropVAlign: z.number().optional(),
  imageCropHAlign: z.number().optional(),
  imageCropHeight: z.number().optional(),
});

const charSettingsMapSchema = z.record(z.string(), settingsPatchSchema);

const globalSettingsSchema = z.strictObject({
  filteredParticipants: z.array(z.string()).optional(),
});

/** Parses JSON text, returning null when the payload is malformed. */
function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    // malformed JSON
    return null;
  }
}

/** Unwraps a stored value that may be a JSON string or an already-parsed object. */
function storedValueSource(raw: unknown): unknown {
  return typeof raw === "string" ? safeJsonParse(raw) : raw;
}

export async function loadAllCharSettings(): Promise<CharacterSettingsMap> {
  try {
    const sql = await getSqlStorage();
    const raw = await sql.pluginCustomStorage.get(CHAR_SETTINGS_KEY);
    const parsed = charSettingsMapSchema.safeParse(storedValueSource(raw));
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
    await sql.pluginCustomStorage.set(CHAR_SETTINGS_KEY, all);
  } catch (e) {
    console.error("[logexporter] Failed to save character settings:", e);
  }
}

export interface GlobalExporterSettings {
  /** Participant names excluded from rendering */
  filteredParticipants?: string[];
}

export async function loadGlobalExporterSettings(): Promise<GlobalExporterSettings> {
  try {
    const sql = await getSqlStorage();
    const raw = await sql.pluginCustomStorage.get(GLOBAL_SETTINGS_KEY);
    const parsed = globalSettingsSchema.safeParse(storedValueSource(raw));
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
    await sql.pluginCustomStorage.set(GLOBAL_SETTINGS_KEY, merged);
  } catch (e) {
    console.error("[logexporter] Failed to save global settings:", e);
  }
}

/** Merges saved character settings onto defaults. */
export function mergeWithDefaults(saved: unknown): LogExporterSettings {
  const parsed = settingsPatchSchema.safeParse(saved);
  if (!parsed.success) return { ...DEFAULT_SETTINGS };
  return { ...DEFAULT_SETTINGS, ...parsed.data };
}