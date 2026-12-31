import { messageSchema } from "../../../drivers/common/domainSchemas.ts";
import { z } from "zod";
import { safeParseJsonWithSchema } from "@risuai/protocol/boundaries/json.ts";
import { describeBoundaryError } from "src/ts/boundaries/error";
import type {
  ColorKey,
  LogExporterSettings,
  LogMessageData,
  OptionDescriptor,
  ThemeKey,
} from "src/ts/logexporter/types";

const themeKeySchema = z.enum([
  "basic",
  "custom",
  "modern",
  "smart",
  "simple",
  "log",
  "raw",
]);

const colorKeySchema = z.enum([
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
]);

/**
 * All valid color palette keys in display order.
 * 표시 순서대로 정렬된 모든 유효한 색상 팔레트 키.
 */
export const COLOR_KEYS: readonly ColorKey[] = colorKeySchema.options;

const logMessageBackupSchema = z.strictObject({
  key: z.string(),
  role: z.enum(["user", "char"]),
  name: z.string(),
  html: z.string(),
  text: z.string(),
  time: z.number().optional(),
  isUser: z.boolean(),
  avatarUrl: z.string(),
  rawMessage: messageSchema.optional(),
});

const logExporterSettingsPatchSchema = z.object({
  format: z.enum(["basic", "html", "markdown", "text"]).optional(),
  theme: themeKeySchema.optional(),
  color: colorKeySchema.optional(),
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

const backupMessagesSchema = z.array(logMessageBackupSchema);

const backupEnvelopeSchema = z.object({
  type: z.literal("risuLogExporter"),
  ver: z.number().optional(),
  settings: logExporterSettingsPatchSchema.optional(),
  messages: backupMessagesSchema.optional(),
});

/**
 * Validated contents of a restored Log Exporter JSON backup.
 * 복원된 Log Exporter JSON 백업의 검증된 내용.
 */
export interface ParsedLogExporterBackup {
  settings: Partial<LogExporterSettings> | undefined;
  messages: LogMessageData[] | null;
}

/**
 * Reads the string value from an input, textarea, or select event target.
 * input, textarea 또는 select 이벤트 대상에서 문자열 값을 읽음.
 *
 * @param event - DOM event whose currentTarget holds a string value. 문자열 값을 가진 currentTarget의 DOM 이벤트.
 * @returns Input value, or an empty string for unsupported targets. 입력 값이며 미지원 대상이면 빈 문자열.
 */
export function readEventValue(event: Event): string {
  const target = event.currentTarget;
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  ) {
    return target.value;
  }
  return "";
}

/**
 * Reads the numeric value from an input-like event target.
 * 입력과 유사한 이벤트 대상에서 숫자 값을 읽음.
 *
 * @param event - DOM event whose currentTarget holds a numeric value. 숫자 값을 가진 currentTarget의 DOM 이벤트.
 * @returns Parsed numeric value. 파싱된 숫자 값.
 */
export function readEventNumber(event: Event): number {
  return Number(readEventValue(event));
}

/**
 * Resolves a select value against a list of typed option descriptors.
 * 타입이 지정된 옵션 목록을 기준으로 select 값을 해석함.
 */
export function selectOptionValue<T extends string>(
  value: string,
  options: readonly OptionDescriptor<T>[],
  fallback: T,
): T {
  for (const option of options) {
    if (option.value === value) return option.value;
  }
  return fallback;
}

/**
 * Parses a stored or submitted theme key with a fallback default.
 * 저장되거나 제출된 테마 키를 기본값으로 폴백하여 파싱함.
 */
export function parseThemeKey(value: string): ThemeKey {
  const parsed = themeKeySchema.safeParse(value);
  return parsed.success ? parsed.data : "basic";
}

/**
 * Parses a stored or submitted color key with a fallback default.
 * 저장되거나 제출된 색상 키를 기본값으로 폴백하여 파싱함.
 */
export function parseColorKey(value: string): ColorKey {
  const parsed = colorKeySchema.safeParse(value);
  return parsed.success ? parsed.data : "dark";
}

/**
 * Creates a mouse-like click event carrying a keyboard event's shift state.
 * 키보드 이벤트의 shift 상태를 담은 마우스 클릭 유사 이벤트를 생성함.
 */
export function mouseEventFromKeyboard(event: KeyboardEvent): MouseEvent {
  return new MouseEvent("click", { shiftKey: event.shiftKey });
}

/**
 * Returns a readable message for an unknown thrown value.
 * 알 수 없는 예외 값에 대해 읽을 수 있는 메시지를 반환함.
 */
export const describeUnknownError = describeBoundaryError;

/**
 * Mirrors processed HTML into a content element without direct Svelte DOM access.
 * Svelte의 직접 DOM 접근 없이 처리된 HTML을 콘텐츠 요소에 반영함.
 */
export function syncElementHtml(element: HTMLElement, html: string): void {
  if (element.innerHTML !== html) {
    element.innerHTML = html;
  }
}

/**
 * Reads the current inner HTML from a content element.
 * 콘텐츠 요소의 현재 내부 HTML을 읽음.
 */
export function readElementHtml(element: HTMLElement): string {
  return element.innerHTML;
}

/**
 * Parses and validates a Log Exporter JSON backup file at the import boundary.
 * 가져오기 경계에서 Log Exporter JSON 백업 파일을 파싱하고 검증함.
 */
export function parseLogExporterBackup(
  rawText: string,
): ParsedLogExporterBackup | null {
  const envelope = safeParseJsonWithSchema(rawText, backupEnvelopeSchema);
  if (!envelope || !envelope.success) return null;
  return {
    settings: envelope.data.settings,
    messages: envelope.data.messages ?? null,
  };
}
