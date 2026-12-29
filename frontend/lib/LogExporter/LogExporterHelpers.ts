import { z } from "zod";
import type {
  ColorKey,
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

const generationInfoSchema = z.object({
  model: z.string().optional(),
  generationId: z.string().optional(),
  inputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  maxContext: z.number().optional(),
  stageTiming: z
    .object({
      stage1: z.number().optional(),
      stage2: z.number().optional(),
      stage3: z.number().optional(),
      stage4: z.number().optional(),
    })
    .optional(),
});

const rawMessageSchema = z
  .object({
    id: z.string().optional(),
    role: z.enum(["user", "char"]),
    data: z.string(),
    saying: z.string().optional(),
    chatId: z.string().optional(),
    time: z.number().optional(),
    generationInfo: generationInfoSchema.optional(),
    name: z.string().optional(),
    otherUser: z.boolean().optional(),
    disabled: z.union([z.boolean(), z.literal("allBefore")]).optional(),
    isComment: z.boolean().optional(),
  })
  .transform(({ chatId, id, otherUser, disabled, isComment, ...rest }) => ({
    ...rest,
    id: id ?? chatId ?? "",
    otherUser: otherUser ?? false,
    disabled: disabled ?? false,
    isComment: isComment ?? false,
  }));

const logMessageBackupSchema = z.object({
  key: z.string(),
  role: z.enum(["user", "char"]),
  name: z.string(),
  html: z.string(),
  text: z.string(),
  time: z.number().optional(),
  isUser: z.boolean(),
  avatarUrl: z.string(),
  rawMessage: rawMessageSchema.optional(),
});

const backupEnvelopeSchema = z.object({
  type: z.literal("risuLogExporter"),
  settings: z.unknown().optional(),
  messages: z.unknown().optional(),
});

const backupMessagesSchema = z.array(logMessageBackupSchema);

/**
 * Validated contents of a restored Log Exporter JSON backup.
 * 복원된 Log Exporter JSON 백업의 검증된 내용.
 */
export interface ParsedLogExporterBackup {
  settings: unknown;
  messages: LogMessageData[] | null;
}

/**
 * Reads the string value from an input, textarea, or select event target.
 * input, textarea 또는 select 이벤트 대상에서 문자열 값을 읽음.
 */
export function readEventValue(event: unknown): string {
  if (!(event instanceof Event)) return "";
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
 */
export function readEventNumber(event: unknown): number {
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
export function describeUnknownError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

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
  let raw: unknown;
  try {
    raw = JSON.parse(rawText);
  } catch {
    return null;
  }
  const envelope = backupEnvelopeSchema.safeParse(raw);
  if (!envelope.success) return null;
  const messages = backupMessagesSchema.safeParse(envelope.data.messages);
  return {
    settings: envelope.data.settings,
    messages: messages.success ? messages.data : null,
  };
}
