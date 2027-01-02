import { z } from "zod";
import type {
  IllustrationErrorCode,
  IllustrationErrorDetails,
  IllustrationErrorStage,
  IllustrationSettings,
} from "../src/illustration.ts";

const illustrationObjectEnvelopeSchema = z.object({});

const errorShapeSchema = z.strictObject({
  name: z.string().optional(),
  message: z.string().optional(),
  status: z.number().optional(),
  cause: z.strictObject({ code: z.string().optional() }).optional(),
});

const ERROR_CLASSIFIERS: readonly [RegExp, IllustrationErrorCode][] = [
  [/timed?\s*out|timeout|took longer than expected/i, "timeout"],
  [
    /Failed to fetch|fetch failed|NetworkError|Network request failed|Load failed|ECONNREFUSED|ENOTFOUND|ECONNRESET|EAI_AGAIN|ERR_CONNECTION/i,
    "connection",
  ],
  [
    /invalid image data|no accepted image|Cannot read properties|not valid JSON|Unexpected token/i,
    "invalidResponse",
  ],
  [/exceed.*context limit/i, "contextLimit"],
  [/no image tags/i, "emptyTags"],
  [/returned no image|no result URL/i, "noImage"],
  [
    /Invalid URL|URL is not set|enter .*API key|prepared submodel request is missing|cannot prepare a server illustration request|provider is unavailable|provider is not set|unsupported.*provider/i,
    "configuration",
  ],
  [
    /incorrect API key|invalid.api.key|unauthorized|authentication failed/i,
    "auth",
  ],
  [/rate.limit|insufficient.quota|quota exceeded/i, "rateLimit"],
];

/**
 * Carries safe transport diagnostics without retaining provider bodies or credentials.
 * 제공자 본문이나 인증 정보를 유지하지 않고 안전한 전송 진단 정보를 보관한다.
 */
export class IllustrationRequestError extends Error {
  readonly code: IllustrationErrorCode;
  readonly status?: number;
  readonly providerDiagnostic?: string;

  constructor(
    code: IllustrationErrorCode,
    status?: number,
    providerDiagnostic?: string,
  ) {
    super(
      status ? `Request failed (HTTP ${status})` : `Request failed: ${code}`,
    );
    this.name = "IllustrationRequestError";
    this.code = code;
    this.status = status;
    this.providerDiagnostic = providerDiagnostic;
  }
}

/**
 * Parses an untrusted stored setting value into partial illustration settings
 * using the supplied key list and field pickers.
 * 제공된 키 목록과 필드 피커를 사용해 신뢰할 수 없는 저장 설정 값을 부분 삽화 설정으로 파싱한다.
 *
 * @param value - Untrusted stored setting value. 신뢰할 수 없는 저장 설정 값.
 * @param keys - Allowed setting keys. 허용된 설정 키 목록.
 * @param pickers - Per-field Zod pickers. 필드별 Zod 피커.
 * @returns Parsed partial settings, or `undefined` when invalid. 파싱된 부분 설정 또는 유효하지 않을 때 `undefined`.
 */
export function parseIllustrationSettingsWithPickers(
  value: unknown,
  keys: readonly (keyof IllustrationSettings)[],
  pickers: {
    [K in keyof IllustrationSettings]: z.ZodType<Pick<IllustrationSettings, K>>;
  },
): Partial<IllustrationSettings> | undefined {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !illustrationObjectEnvelopeSchema.safeParse(value).success
  ) {
    return undefined;
  }
  let result: Partial<IllustrationSettings> = {};
  for (const key of keys) {
    const parsed = pickers[key].safeParse(value);
    if (parsed.success) result = { ...result, ...parsed.data };
  }
  return result;
}

/**
 * Creates a reusable boundary parser for partial illustration settings.
 * 부분 삽화 설정을 파싱하는 재사용 가능한 경계 파서를 생성한다.
 *
 * @param keys - Allowed setting keys. 허용된 설정 키 목록.
 * @param pickers - Per-field Zod pickers. 필드별 Zod 피커.
 * @returns Boundary parser function. 경계 파서 함수.
 */
export function createIllustrationSettingsParser(
  keys: readonly (keyof IllustrationSettings)[],
  pickers: {
    [K in keyof IllustrationSettings]: z.ZodType<Pick<IllustrationSettings, K>>;
  },
): (value: unknown) => Partial<IllustrationSettings> | undefined {
  return (value: unknown) =>
    parseIllustrationSettingsWithPickers(value, keys, pickers);
}

function classifyErrorText(
  text: string,
  name: string | undefined,
): IllustrationErrorCode {
  if (name === "TimeoutError") return "timeout";
  if (name === "SyntaxError") return "invalidResponse";
  for (const [pattern, code] of ERROR_CLASSIFIERS) {
    if (pattern.test(text)) return code;
  }
  return "unknown";
}

function statusFromError(
  parsedStatus: number | undefined,
  text: string,
): number {
  if (typeof parsedStatus === "number") return parsedStatus;
  const match =
    /\b(?:HTTP|status(?: code)?)(?:\s*[:=]\s*|\s+)([45]\d{2})\b/i.exec(text);
  return match ? Number(match[1]) : Number.NaN;
}

function statusCode(status: number): IllustrationErrorCode {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rateLimit";
  return status >= 500 ? "server" : "http";
}

function extractErrorInfo(error: unknown) {
  if (typeof error === "string") {
    return {
      text: error.slice(0, 4096),
      causeCode: "",
      name: undefined,
      status: undefined,
    };
  }
  const parsed = errorShapeSchema.safeParse(error);
  if (!parsed.success) {
    return { text: "", causeCode: "", name: undefined, status: undefined };
  }
  return {
    text: (parsed.data.message ?? "").slice(0, 4096),
    causeCode: parsed.data.cause?.code ?? "",
    name: parsed.data.name,
    status: parsed.data.status,
  };
}

/**
 * Classifies errors into bounded diagnostics; arbitrary response text is never persisted.
 * 오류를 제한된 진단 정보로 분류하며 임의의 응답 본문은 저장하지 않는다.
 *
 * @param error - Thrown or returned error value. 던져지거나 반환된 오류 값.
 * @param stage - Pipeline stage where the error occurred. 오류가 발생한 단계.
 * @returns Bounded illustration error details. 제한된 삽화 오류 상세 정보.
 */
export function describeIllustrationError(
  error: unknown,
  stage: IllustrationErrorStage,
): IllustrationErrorDetails {
  if (error instanceof IllustrationRequestError) {
    return {
      stage,
      code: error.code,
      ...(error.status ? { status: error.status } : {}),
      ...(error.providerDiagnostic
        ? { providerDiagnostic: error.providerDiagnostic }
        : {}),
    };
  }
  const info = extractErrorInfo(error);
  const code = classifyErrorText(`${info.text} ${info.causeCode}`, info.name);
  if (code !== "unknown") return { stage, code };
  const status = statusFromError(info.status, info.text);
  if (Number.isInteger(status) && status >= 400 && status <= 599) {
    return { stage, status, code: statusCode(status) };
  }
  return { stage, code };
}

/**
 * Formats a bounded summary message for an illustration failure.
 * 삽화 실패에 대한 제한된 요약 메시지를 생성한다.
 *
 * @param error - Thrown or returned error value. 던져지거나 반환된 오류 값.
 * @returns Summary error message. 요약 오류 메시지.
 */
export function summarizeIllustrationError(error: unknown): string {
  const { code, status } = describeIllustrationError(error, "prepare");
  return `Illustration operation failed: ${code}${status ? ` (HTTP ${status})` : ""}.`;
}
