import { z } from "zod";

const illustrationSettingFields = {
  enabled: z.boolean(),
  displayWidth: z.number(),
  generationCount: z.number(),
  tagRequestMode: z.enum(["sequential", "parallel"]),
  recentMessages: z.number(),
  includeDescription: z.boolean(),
  includePersona: z.boolean(),
  includeLorebook: z.boolean(),
  includeMemory: z.boolean(),
  markerInstructions: z.string(),
  tagInstructions: z.string(),
  basePrompt: z.string(),
  negativePrompt: z.string(),
} as const;

export const illustrationSettingsSchema = z.strictObject(illustrationSettingFields);

/**
 * Configures marker instructions, tag generation and optional scene context.
 *
 * 한국어: 표식 지침, 태그 생성 및 장면 문맥 포함 여부를 지정하는 공통 설정.
 *
 * @remarks
 * Credentials and conversation snapshots must never be stored in these settings.
 * 한국어: 인증 정보와 전체 대화 사본을 저장하지 않는 설정 계약.
 */
export type IllustrationSettings = z.infer<typeof illustrationSettingsSchema>;

/**
 * Provides opt-in defaults with six previous messages and character/persona context.
 *
 * 한국어: 기능 끄기, 이전 메시지 6개, 캐릭터 설명·페르소나 포함을 기본으로 하는 설정.
 */
export const DEFAULT_ILLUSTRATION_SETTINGS: Readonly<IllustrationSettings> = {
  enabled: false,
  displayWidth: 50,
  generationCount: 1,
  tagRequestMode: "sequential",
  recentMessages: 6,
  includeDescription: true,
  includePersona: true,
  includeLorebook: false,
  includeMemory: false,
  markerInstructions:
    "Place <Illustration> after an important visual description or scene transition when an illustration would enrich the story. The marker depicts the scene immediately before it. Use the exact marker in narrative text, outside code and reasoning. Do not write image tags yourself.",
  tagInstructions:
    "Describe the scene immediately before the illustration marker using concise English image generation tags. Include the visible characters, appearance, expressions, actions, setting, lighting and composition. Respect the supplied character and persona descriptions. Return only the tags, without commentary or reasoning.",
  basePrompt: "",
  negativePrompt: "",
};

export type IllustrationOverrides = Partial<IllustrationSettings>;
const illustrationStatusSchema = z.enum([
  "queued",
  "tagging",
  "generating",
  "complete",
  "failed",
  "interrupted",
]);
export type IllustrationStatus = z.infer<typeof illustrationStatusSchema>;
export const illustrationActionSchema = z.enum([
  "retry",
  "regenerate",
  "rewrite",
]);
export type IllustrationAction = z.infer<typeof illustrationActionSchema>;

const illustrationErrorStageSchema = z.enum([
  "prepare",
  "tags",
  "image",
  "save",
  "status",
]);
export type IllustrationErrorStage = z.infer<typeof illustrationErrorStageSchema>;
const illustrationErrorCodeSchema = z.enum([
  "connection",
  "timeout",
  "auth",
  "rateLimit",
  "server",
  "http",
  "configuration",
  "contextLimit",
  "emptyTags",
  "noImage",
  "invalidResponse",
  "unknown",
]);
export type IllustrationErrorCode = z.infer<typeof illustrationErrorCodeSchema>;

export const illustrationErrorDetailsSchema = z.strictObject({
  stage: illustrationErrorStageSchema,
  code: illustrationErrorCodeSchema,
  status: z.number().optional(),
  /** Bounded ComfyUI validation codes and input names, without response bodies. */
  providerDiagnostic: z.string().optional(),
});
export type IllustrationErrorDetails = z.infer<
  typeof illustrationErrorDetailsSchema
>;

export const illustrationBatchEntrySchema = z.strictObject({
  tags: z.string().optional(),
  prompt: z.string().optional(),
  negativePrompt: z.string().optional(),
  imageId: z.string().optional(),
});
export type IllustrationBatchEntry = z.infer<
  typeof illustrationBatchEntrySchema
>;

export const illustrationSchema = z.strictObject({
  id: z.string(),
  token: z.string(),
  status: illustrationStatusSchema,
  version: z.number(),
  sourceHash: z.string(),
  branchId: z.string().optional(),
  executor: z.enum(["app", "server"]),
  runId: z.string(),
  progress: z.number().optional(),
  tags: z.string().optional(),
  prompt: z.string().optional(),
  negativePrompt: z.string().optional(),
  imageId: z.string().optional(),
  imageIds: z.array(z.string()).optional(),
  imageTags: z.record(z.string(), z.string()).optional(),
  batch: z
    .strictObject({
      version: z.number(),
      count: z.number(),
      entries: z.array(illustrationBatchEntrySchema),
    })
    .optional(),
  error: z.string().optional(),
  errorDetails: illustrationErrorDetailsSchema.optional(),
});

export const illustrationJobResponseSchema = z.strictObject({
  runId: z.string(),
  illustration: illustrationSchema,
});
export type IllustrationJobResponse = z.infer<
  typeof illustrationJobResponseSchema
>;

const ILLUSTRATION_SETTING_KEYS: readonly (keyof IllustrationSettings)[] = [
  "enabled",
  "displayWidth",
  "generationCount",
  "tagRequestMode",
  "recentMessages",
  "includeDescription",
  "includePersona",
  "includeLorebook",
  "includeMemory",
  "markerInstructions",
  "tagInstructions",
  "basePrompt",
  "negativePrompt",
];

const illustrationObjectEnvelopeSchema = z.object({});

const illustrationSettingPickers: {
  [K in keyof IllustrationSettings]: z.ZodType<Pick<IllustrationSettings, K>>;
} = {
  enabled: z.object({ enabled: illustrationSettingFields.enabled }),
  displayWidth: z.object({
    displayWidth: illustrationSettingFields.displayWidth,
  }),
  generationCount: z.object({
    generationCount: illustrationSettingFields.generationCount,
  }),
  tagRequestMode: z.object({
    tagRequestMode: illustrationSettingFields.tagRequestMode,
  }),
  recentMessages: z.object({
    recentMessages: illustrationSettingFields.recentMessages,
  }),
  includeDescription: z.object({
    includeDescription: illustrationSettingFields.includeDescription,
  }),
  includePersona: z.object({
    includePersona: illustrationSettingFields.includePersona,
  }),
  includeLorebook: z.object({
    includeLorebook: illustrationSettingFields.includeLorebook,
  }),
  includeMemory: z.object({
    includeMemory: illustrationSettingFields.includeMemory,
  }),
  markerInstructions: z.object({
    markerInstructions: illustrationSettingFields.markerInstructions,
  }),
  tagInstructions: z.object({
    tagInstructions: illustrationSettingFields.tagInstructions,
  }),
  basePrompt: z.object({ basePrompt: illustrationSettingFields.basePrompt }),
  negativePrompt: z.object({
    negativePrompt: illustrationSettingFields.negativePrompt,
  }),
};

/**
 * Validates and copies one stored illustration setting field into the partial result.
 *
 * 한국어: 저장된 삽화 설정 필드 하나를 검증해 부분 결과로 복사하는 함수.
 */
function assignParsedSetting<K extends keyof IllustrationSettings>(
  result: Partial<IllustrationSettings>,
  key: K,
  rawObject: object,
): void {
  const parsed = illustrationSettingPickers[key].safeParse(rawObject);
  if (parsed.success) result[key] = parsed.data[key];
}

/**
 * Parses an untrusted stored setting value into partial illustration settings.
 *
 * 한국어: 외부 또는 저장소 설정 값을 부분 삽화 설정 객체로 파싱하는 함수.
 *
 * @param value - Stored setting value. / 저장된 설정 값.
 * @returns Parsed partial settings, or undefined when invalid. / 파싱된 부분 설정 또는 유효하지 않을 때 undefined.
 */
export function parseIllustrationSettings(
  value: unknown,
): Partial<IllustrationSettings> | undefined {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !illustrationObjectEnvelopeSchema.safeParse(value).success
  ) {
    return undefined;
  }
  const result: Partial<IllustrationSettings> = {};
  for (const key of ILLUSTRATION_SETTING_KEYS) {
    assignParsedSetting(result, key, value);
  }
  return result;
}

/** Carries safe transport diagnostics without retaining provider bodies or credentials. */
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
    return { text: error.slice(0, 4096), causeCode: "", name: undefined, status: undefined };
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

/** Classifies errors into bounded diagnostics; arbitrary response text is never persisted. */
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

export function summarizeIllustrationError(error: unknown): string {
  const { code, status } = describeIllustrationError(error, "prepare");
  return `Illustration operation failed: ${code}${status ? ` (HTTP ${status})` : ""}.`;
}

/**
 * Persists one slot's identity, edit guards, progress and reusable generation results.
 *
 * 한국어: 삽화 한 자리의 식별자, 편집 검증 정보, 진행 상태와 재생성 결과를 보관하는 메타데이터.
 *
 * @remarks
 * Keep image bytes, credentials and full scene context outside this record.
 * 한국어: 이미지 바이트·인증 정보·전체 장면 문맥을 제외한 저장 정보.
 */
export type Illustration = z.infer<typeof illustrationSchema>;

/**
 * Returns deduplicated inlay image IDs associated with a slot in chronological order.
 *
 * 한국어: 삽화 자리에 연결된 인레이 이미지 ID 목록을 중복 없이 시간순으로 반환하는 함수.
 *
 * @param item - Slot metadata containing image IDs. / 이미지 ID가 담긴 삽화 메타데이터.
 * @returns Deduplicated list of image IDs. / 중복이 제거된 이미지 ID 목록.
 */
export function collectIllustrationImageIds(
  item: Pick<Illustration, "imageId" | "imageIds">,
): string[] {
  return [
    ...new Set([
      ...(item.imageIds ?? []),
      ...(item.imageId ? [item.imageId] : []),
    ]),
  ];
}

/**
 * Combines base and negative illustration prompts with generated scene tags.
 *
 * 한국어: 생성된 장면 태그에 삽화 전용 기본·네거티브 프롬프트를 결합하는 함수.
 *
 * @param settings - Prompt settings. / 프롬프트 설정.
 * @param tags - Generated scene tags. / 생성된 장면 태그.
 * @returns Final positive and negative prompts. / 최종 긍정·네거티브 프롬프트.
 */
export function composeIllustrationPrompts(
  settings: Pick<IllustrationSettings, "basePrompt" | "negativePrompt">,
  tags: string,
): { prompt: string; negativePrompt: string } {
  return {
    prompt: [settings.basePrompt, tags].filter(Boolean).join(", "),
    negativePrompt: settings.negativePrompt,
  };
}

/** Preserves existing image tags before a batch is replaced or rewritten. */
export function retainIllustrationImageTags(item: Illustration): void {
  const tags = { ...item.imageTags };
  if (item.imageId && item.tags && !Object.hasOwn(tags, item.imageId)) {
    tags[item.imageId] = item.tags;
  }
  for (const entry of item.batch?.entries ?? []) {
    if (entry.imageId && entry.tags) tags[entry.imageId] = entry.tags;
  }

  if (Object.keys(tags).length) item.imageTags = tags;
}

/** Resolves tags for the selected image without borrowing a newer image's tags. */
export function illustrationImageTags(
  item: Illustration,
  imageId?: string,
): string | undefined {
  if (!imageId) return item.tags;
  return (
    item.imageTags?.[imageId] ??
    item.batch?.entries.find((entry) => entry.imageId === imageId)?.tags ??
    (imageId === item.imageId ? item.tags : undefined)
  );
}

/** Prepares a fresh batch using only the selected image's tags. */
export function prepareIllustrationRegeneration(
  item: Illustration,
  imageId: string | undefined,
  count: number,
): void {
  const selected = imageId ?? item.imageId;
  if (
    !selected ||
    (selected !== item.imageId && !item.imageIds?.includes(selected))
  ) {
    throw new TypeError("The selected illustration image is unavailable");
  }
  const tags = illustrationImageTags(item, selected);
  if (!tags) {
    throw new TypeError("The selected illustration image has no saved tags");
  }
  retainIllustrationImageTags(item);
  item.tags = tags;
  delete item.prompt;
  delete item.negativePrompt;
  const size = normalizeIllustrationGenerationCount(count);
  item.batch = {
    version: item.version + 1,
    count: size,
    entries: Array.from({ length: size }, () => ({ tags })),
  };
}

/** Options for transitioning a slot for a user action. 사용자 조작에 따른 삽화 전환 옵션. */
export interface ApplyIllustrationActionOptions {
  action: IllustrationAction;
  generationCount: number;
  selectedImageId?: string;
}

/**
 * Transitions a slot's version, branch, source hash and batch state for retry/regenerate/rewrite.
 *
 * 한국어: 재시도·재생성·태그 재작성 요청에 맞춰 삽화 버전·분기·본문 지문·배치 상태를 전환하는 함수.
 *
 * @param item - Slot metadata mutated in place. / 직접 갱신할 삽화 메타데이터.
 * @param message - Owning message. / 삽화가 속한 메시지.
 * @param branchId - Active branch identifier. / 활성 분기 ID.
 * @param options - Requested action and generation count. / 요청한 조작 및 생성 매수.
 */
export function applyIllustrationAction(
  item: Illustration,
  message: IllustrationMessage,
  branchId: string | undefined,
  options: ApplyIllustrationActionOptions,
): void {
  if (!message.data.includes(item.token)) {
    throw new TypeError("Illustration position was removed");
  }
  if (options.action === "regenerate") {
    prepareIllustrationRegeneration(
      item,
      options.selectedImageId,
      options.generationCount,
    );
  }
  item.version++;
  if (options.action === "retry" && item.batch) {
    item.batch.version = item.version;
  }
  item.branchId = branchId;
  item.sourceHash = illustrationSourceHash(message);
  if (options.action === "rewrite") {
    retainIllustrationImageTags(item);
    delete item.batch;
    delete item.tags;
    delete item.prompt;
    delete item.negativePrompt;
  }
}

/** Checks whether any image in the requested batch still needs a submodel call. */
export function needsIllustrationTags(
  item: Illustration,
  count: number,
  action?: IllustrationAction,
): boolean {
  if (action === "rewrite") return true;
  const entries = item.batch?.entries ?? [{ tags: item.tags }];
  const size = action === "retry" && item.batch ? item.batch.count : count;
  return Array.from(
    { length: normalizeIllustrationGenerationCount(size) },
    (_, index) =>
      !entries[index]?.tags && !(action === "retry" && entries[index]?.imageId),
  ).some(Boolean);
}

/**
 * Identifies a slot across chat switches using stable IDs rather than array indices.
 *
 * 한국어: 배열 인덱스 대신 안정적인 ID로 채팅 전환 후에도 삽화 자리를 식별하는 대상 정보.
 */
export interface IllustrationTarget {
  characterId: string;
  chatId: string;
  messageId: string;
  illustrationId: string;
}

/**
 * Defines the message fields required by the portable illustration helpers.
 *
 * 한국어: 플랫폼 공통 삽화 로직에 필요한 최소 메시지 필드.
 */
export interface IllustrationMessage {
  role: "user" | "char";
  data: string;
  chatId?: string;
  illustrations?: Illustration[];
}

/**
 * Holds optional scene text temporarily while a job prepares its tag request.
 *
 * 한국어: 작업의 태그 요청을 준비하는 동안만 보관하는 선택적 장면 문맥.
 */
export interface IllustrationContext {
  description?: string;
  persona?: string;
  lorebook?: string;
  memory?: string;
}

/**
 * Represents a provider-neutral message sent to the tag-writing submodel.
 *
 * 한국어: 태그 작성용 보조 모델에 전달하는 제공자 공통 프롬프트 메시지.
 */
export interface IllustrationPromptMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/**
 * Inputs for constructing a tag-generation prompt.
 *
 * 한국어: 태그 생성 프롬프트 구성을 위한 입력 정보.
 */
export interface IllustrationPromptInput {
  settings: IllustrationSettings;
  history: IllustrationMessage[];
  message: IllustrationMessage;
  item: Illustration;
  context: IllustrationContext;
}

/**
 * Structured prompt parts separated into system instructions, trimmable history lines and current scene.
 *
 * 한국어: 시스템 지침, 길이 조절 가능한 이전 대화 줄, 현재 장면으로 분리된 프롬프트 구조.
 */
export interface BuiltIllustrationPrompt {
  system: IllustrationPromptMessage;
  history: string[];
  currentScene: string;
}

/**
 * Carries a prepared HTTP submodel request for the lifetime of a server job only.
 *
 * 한국어: 서버 작업 실행 중에만 보관하는 준비된 보조 모델 HTTP 요청.
 *
 * @remarks
 * Headers may contain credentials; never persist this object in message metadata or logs.
 * 한국어: 인증 정보가 포함될 수 있으므로 메시지 메타데이터·로그에 저장 금지.
 */
type IllustrationTagBodyValue = string | number | boolean | null | IllustrationTagBodyValue[] | { [key: string]: IllustrationTagBodyValue };

const illustrationTagBodyValueSchema: z.ZodType<IllustrationTagBodyValue> = z.lazy(() =>
  z.union([
    z.string(), z.number(), z.boolean(), z.null(),
    z.array(illustrationTagBodyValueSchema),
    z.record(z.string(), illustrationTagBodyValueSchema),
  ]),
);

export const illustrationTagRequestSchema = z.strictObject({
  url: z.string(),
  headers: z.record(z.string(), z.string()),
  /** Submodel HTTP body, serialized as JSON on the wire. */
  body: z.record(z.string(), illustrationTagBodyValueSchema.optional()),
});
export type IllustrationTagRequest = z.infer<
  typeof illustrationTagRequestSchema
>;

/**
 * Requests execution or a user action for a specific version of a persisted slot.
 *
 * 한국어: 저장된 삽화 자리의 특정 작업 버전에 대한 실행·사용자 조작 요청.
 */
export interface IllustrationJobRequest extends IllustrationTarget {
  version: number;
  action?: IllustrationAction;
  selectedImageId?: string;
  tagRequest?: IllustrationTagRequest;
}


/**
 * Joins nonempty instruction sections with a blank line.
 *
 * 한국어: 비어 있지 않은 지침 구간을 빈 줄로 연결하는 보조 함수.
 */
const append = (a: string, b: string) => [a, b].filter(Boolean).join("\n\n");

/**
 * Resolves defaults, global settings and character overrides into effective settings.
 *
 * 한국어: 기본값·범용 설정·캐릭터별 변경값으로 실제 적용 설정을 구성하는 함수.
 *
 * @param global - Global settings. / 범용 설정.
 * @param character - Character overrides and appended text. / 캐릭터별 변경값·추가 지침.
 * @returns Settings with appended text and a nonnegative integer history count. / 텍스트를 이어 붙이고 이전 메시지 수를 정규화한 설정.
 * @remarks
 * Scalar fields override inherited values; instruction and prompt fields append character text.
 * 한국어: 단일 값은 상속값을 덮어쓰고, 지침·그림 프롬프트는 범용 내용 뒤에 캐릭터 내용을 추가.
 */
export function resolveIllustrationSettings(
  global?: Partial<IllustrationSettings>,
  character?: IllustrationOverrides,
): IllustrationSettings {
  const base = { ...DEFAULT_ILLUSTRATION_SETTINGS, ...global };
  const result = { ...base, ...character };
  for (const key of [
    "markerInstructions",
    "tagInstructions",
    "basePrompt",
    "negativePrompt",
  ] as const) {
    result[key] = append(base[key], character?.[key] ?? "");
  }

  result.recentMessages = Number.isFinite(result.recentMessages)
    ? Math.max(0, Math.floor(result.recentMessages))
    : 6;
  result.displayWidth = Number.isFinite(result.displayWidth)
    ? Math.max(10, Math.min(100, Math.round(result.displayWidth)))
    : DEFAULT_ILLUSTRATION_SETTINGS.displayWidth;
  result.generationCount = normalizeIllustrationGenerationCount(
    result.generationCount,
  );
  result.tagRequestMode =
    result.tagRequestMode === "parallel" ? "parallel" : "sequential";
  return result;
}

/** Limits each slot to a small batch suitable for low-memory devices. */
export function normalizeIllustrationGenerationCount(value: number): number {
  return Number.isFinite(value)
    ? Math.max(1, Math.min(8, Math.floor(value)))
    : 1;
}

/**
 * Builds the internal placeholder for an unfinished illustration slot.
 *
 * 한국어: 아직 완성되지 않은 삽화 자리의 내부 대체 토큰을 만드는 함수.
 *
 * @param id - Stable illustration ID. / 안정적인 삽화 ID.
 * @returns The pending-slot token. / 대기 자리 토큰.
 */
export const illustrationToken = (id: string) => `{{illustration::${id}}}`;

/**
 * Checks whether a slot is queued or actively generating tags or an image.
 *
 * 한국어: 삽화가 대기·태그 작성·이미지 생성 중인지 확인하는 함수.
 */
export const isIllustrationBusy = (status: IllustrationStatus) =>
  status === "queued" || status === "tagging" || status === "generating";

interface MarkerScan {
  fence: string;
  inline: number;
  thoughts: string[];
  positions: number[];
}

function lineLength(text: string, index: number): number {
  const newline = text.indexOf("\n", index);
  return newline < 0 ? text.length - index : newline - index;
}

function advanceLine(text: string, index: number): number {
  const length = lineLength(text, index);
  return length + (index + length < text.length ? 1 : 0);
}

function scanFenceLine(text: string, index: number, scan: MarkerScan): number {
  if (index !== 0 && text[index - 1] !== "\n") return 0;
  const line = text.slice(index, index + lineLength(text, index));
  const fenced = /^( {0,3})(`{3,}|~{3,})/.exec(line);
  if (fenced) {
    const run = fenced[2];
    if (!scan.fence) scan.fence = run;
    else if (
      run[0] === scan.fence[0] &&
      run.length >= scan.fence.length &&
      /^\s*$/.test(line.slice(fenced[0].length))
    ) {
      scan.fence = "";
    }
    return advanceLine(text, index);
  }
  return scan.fence || /^( {4}|\t)/.test(line)
    ? advanceLine(text, index)
    : 0;
}

function scanInline(text: string, index: number, scan: MarkerScan): number {
  if (text[index] !== "`" || (index !== 0 && text[index - 1] === "\\")) {
    return 0;
  }
  const opening = /^`+/.exec(text.slice(index));
  if (!opening) return 0;
  const run = opening[0].length;
  if (scan.inline === run) scan.inline = 0;
  else if (!scan.inline) {
    const closing = /`+/g;
    closing.lastIndex = index + run;
    let match: RegExpExecArray | null;
    while ((match = closing.exec(text))) {
      if (match[0].length === run && text[match.index - 1] !== "\\") {
        scan.inline = run;
        break;
      }
    }
  }
  return run;
}

function scanTag(text: string, index: number, scan: MarkerScan): number {
  if (scan.inline) return 0;
  const tag =
    /^<(\/)?(thoughts?|think|analysis|reasoning|pre|code)\b[^>]*>/i.exec(
      text.slice(index),
    );
  if (tag) {
    const name = tag[2].toLowerCase();
    if (!tag[1]) scan.thoughts.push(name);
    else if (scan.thoughts.at(-1) === name) scan.thoughts.pop();
    return tag[0].length;
  }
  if (
    scan.thoughts.length ||
    !text.startsWith("<Illustration>", index) ||
    (index !== 0 && text[index - 1] === "\\")
  ) {
    return 0;
  }
  scan.positions.push(index);
  return "<Illustration>".length;
}

/**
 * Finds eligible narrative markers in their order of appearance.
 *
 * 한국어: 본문에서 삽화로 처리할 표식 위치를 등장 순서대로 찾는 함수.
 *
 * @param text - Completed answer text, including all continuations. / 자동 이어쓰기를 포함한 완성 답변.
 * @returns UTF-16 offsets of eligible markers. / 처리 가능한 표식의 UTF-16 위치 목록.
 */
export function findIllustrationMarkers(text: string): number[] {
  const scan: MarkerScan = {
    fence: "",
    inline: 0,
    thoughts: [],
    positions: [],
  };
  for (let i = 0; i < text.length; ) {
    const advanced =
      scanFenceLine(text, i, scan) ||
      scanInline(text, i, scan) ||
      scanTag(text, i, scan);
    i += advanced > 0 ? advanced : 1;
  }
  return scan.positions;
}

/**
 * Restores each known pending or completed token to its original narrative marker.
 *
 * 한국어: 알려진 대기·완성 토큰을 원래 표식으로 되돌려 비교용 본문을 만드는 함수.
 *
 * @returns Text whose identity does not change when a slot becomes an inlay. / 삽화가 인레이로 바뀌어도 동일한 비교용 본문.
 */
export function canonicalIllustrationText(
  message: IllustrationMessage,
): string {
  let text = message.data;
  for (const item of message.illustrations ?? []) {
    text = text.replace(item.token, "<Illustration>");
  }
  return text;
}

/**
 * Calculates a compact deterministic fingerprint of the canonical message text.
 *
 * 한국어: 정규화한 메시지 본문의 변경 여부를 확인하는 작은 결정적 지문을 계산하는 함수.
 *
 * @returns Length and two integer hashes for edit detection. / 본문 길이와 편집 감지용 정수 해시 두 개.
 */
export function illustrationSourceHash(message: IllustrationMessage): string {
  const text = canonicalIllustrationText(message);
  let a = 2166136261,
    b = 5381;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 16777619);
    b = Math.imul(b, 33) ^ text.charCodeAt(i);
  }
  return `${text.length}:${a >>> 0}:${b >>> 0}`;
}

/**
 * Replaces eligible markers with queued slots and attaches their metadata to the message.
 *
 * 한국어: 처리 가능한 표식을 대기 자리로 교체하고 메시지에 삽화 메타데이터를 추가하는 함수.
 *
 * @param message - Message mutated in place. / 본문·메타데이터를 직접 변경할 메시지.
 * @param branchId - Active branch captured at preparation. / 준비 시점의 활성 분기 ID.
 * @param executor - App or server responsible for execution. / 작업을 실행할 앱 또는 서버.
 * @param runId - Current executor process/session ID. / 현재 실행 주체의 실행 ID.
 * @returns Newly prepared slots in narrative order. / 본문 등장 순서대로 준비한 새 삽화 목록.
 */
export function prepareIllustrations(
  message: IllustrationMessage,
  branchId: string | undefined,
  executor: Illustration["executor"],
  runId: string,
): Illustration[] {
  const positions = findIllustrationMarkers(message.data);
  if (!positions.length) return [];
  const items = positions.map((): Illustration => {
    const id = crypto.randomUUID();
    return {
      id,
      token: illustrationToken(id),
      status: "queued",
      version: 1,
      sourceHash: "",
      branchId,
      executor,
      runId,
    };
  });
  for (let i = positions.length - 1; i >= 0; i--) {
    message.data =
      message.data.slice(0, positions[i]) +
      items[i].token +
      message.data.slice(positions[i] + 14);
  }

  message.illustrations = [...(message.illustrations ?? []), ...items];
  const hash = illustrationSourceHash(message);
  for (const item of items) item.sourceHash = hash;
  return items;
}

/**
 * Rejects stale jobs after a message edit, token removal, version change or branch switch.
 *
 * 한국어: 메시지 편집·토큰 제거·작업 버전 변경·분기 전환으로 무효화된 작업을 판별하는 함수.
 *
 * @returns Whether the version, branch, unique token and source fingerprint still match. / 버전·분기·유일한 토큰·본문 지문의 일치 여부.
 */
export function validIllustration(
  message: IllustrationMessage,
  item: Illustration,
  branchId: string | undefined,
  version: number,
): boolean {
  return (
    item.version === version &&
    item.branchId === branchId &&
    message.data.split(item.token).length === 2 &&
    illustrationSourceHash(message) === item.sourceHash
  );
}

/**
 * Removes reasoning and embedded media markers from text passed to the tag submodel.
 *
 * 한국어: 태그 보조 모델에 전달할 텍스트에서 사고 영역과 미디어 표식을 제거하는 함수.
 */
export function stripIllustrationMedia(text: string): string {
  return text
    .replace(
      /<(thoughts?|think|analysis|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,
      "",
    )
    .replace(
      /{{(?:inlay|inlayed|inlayeddata|illustration)::[^}]+}}|<Illustration>/g,
      "",
    )
    .trim();
}

/**
 * Builds system instructions and consolidates recent chat history and current scene for a single user turn.
 *
 * 한국어: 시스템 지침을 구성하고 최근 대화와 현재 장면을 단일 사용자 턴에 담기 위해 준비하는 함수.
 *
 * @param input - Settings, prior messages, target message, slot and optional scene context. / 설정·이전 메시지·대상 메시지·삽화 자리·선택 문맥.
 * @returns System prompt, formatted history entries and current scene text. / 시스템 프롬프트·정리된 대화 이력·현재 장면 텍스트.
 * @throws When the slot token is absent. / 삽화 자리 토큰이 없는 경우.
 */
export function buildIllustrationPrompt(
  input: IllustrationPromptInput,
): BuiltIllustrationPrompt {
  const { settings, history, message, item, context } = input;
  const sections: string[] = [];
  for (const [flag, key, title] of [
    ["includeDescription", "description", "Character"],
    ["includePersona", "persona", "Persona"],
    ["includeLorebook", "lorebook", "Active lorebook"],
    ["includeMemory", "memory", "Used memory"],
  ] as const) {
    if (settings[flag] && context[key]) {
      sections.push(`${title}:\n${context[key]}`);
    }
  }

  const position = message.data.indexOf(item.token);
  if (position < 0) throw new Error("Illustration position was removed");

  const recent = settings.recentMessages
    ? history.slice(-settings.recentMessages)
    : [];
  const formattedHistory: string[] = [];
  for (const entry of recent) {
    const cleaned = stripIllustrationMedia(entry.data);
    if (!cleaned) continue;
    const speaker = entry.role === "char" ? "Character" : "User";
    formattedHistory.push(`${speaker}:\n${cleaned}`);
  }

  return {
    system: {
      role: "system",
      content: append(settings.tagInstructions, sections.join("\n\n")),
    },
    history: formattedHistory,
    currentScene: `Current scene (illustrate its final moment):\n${stripIllustrationMedia(message.data.slice(0, position))}`,
  };
}

function formatIllustrationUserTurn(
  history: readonly string[],
  currentScene: string,
): string {
  if (!history.length) return currentScene;
  return `Recent conversation:\n${history.join("\n\n")}\n\n${currentScene}`;
}

/**
 * Drops the oldest dialogue until the system and single user turn fit the submodel limit.
 *
 * 한국어: 시스템 메시지와 단일 사용자 턴이 보조 모델 한도에 들어갈 때까지 오래된 대화부터 줄이는 함수.
 *
 * @param prompt - Built system prompt, trimmable history lines and current scene. / 구성된 시스템 프롬프트·제거 가능한 이전 대화·현재 장면.
 * @param count - Token counter for the selected submodel. / 선택한 보조 모델의 토큰 계산 함수.
 * @param maxContext - Maximum total context tokens. / 전체 문맥의 최대 토큰 수.
 * @param outputTokens - Reserved output tokens, defaulting to 300. / 출력 예약 토큰 수, 기본값 300.
 * @returns Two-message prompt (`system` and consolidated `user`) fitting the token budget. / 한도에 맞춘 2개 메시지(시스템·통합 사용자) 프롬프트.
 * @throws When instructions and the current scene alone exceed the limit. / 지침과 현재 장면만으로도 한도를 초과하는 경우.
 */
export async function fitIllustrationPrompt(
  prompt: BuiltIllustrationPrompt,
  count: (messages: IllustrationPromptMessage[]) => Promise<number>,
  maxContext: number,
  outputTokens = 300,
): Promise<IllustrationPromptMessage[]> {
  const history = [...prompt.history];
  for (;;) {
    const messages: IllustrationPromptMessage[] = [
      prompt.system,
      {
        role: "user",
        content: formatIllustrationUserTurn(history, prompt.currentScene),
      },
    ];
    if ((await count(messages)) + outputTokens <= maxContext) return messages;
    if (!history.length) {
      throw new Error(
        "Illustration instructions and current scene exceed the submodel context limit",
      );
    }
    history.shift();
  }
}

/**
 * Cleans the submodel output into nonempty image tags without reasoning or code wrappers.
 *
 * 한국어: 보조 모델 출력에서 사고·미디어·코드 포장을 제거해 그림 태그를 추출하는 함수.
 *
 * @throws When no tags remain. / 정리 후 태그가 남지 않는 경우.
 */
export function cleanIllustrationTags(text: string): string {
  const tags = stripIllustrationMedia(text)
    .replace(/^```(?:\w+)?\s*|\s*```$/g, "")
    .trim();
  if (!tags) throw new Error("The submodel returned no image tags");
  return tags;
}

/**
 * Serializes work within one executor and deduplicates pending jobs by key.
 *
 * 한국어: 실행 주체 하나의 작업을 순차 처리하고 같은 키의 대기 작업을 합치는 큐.
 */
export class IllustrationQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private pending = new Map<string, Promise<void>>();

  has(key: string): boolean {
    return this.pending.has(key);
  }

  hasPrefix(prefix: string): boolean {
    for (const key of this.pending.keys()) {
      if (key.startsWith(prefix)) return true;
    }
    return false;
  }

  enqueue(key: string, work: () => Promise<void>): Promise<void> {
    const existing = this.pending.get(key);
    if (existing) return existing;
    const task = this.tail.then(work, work).finally(() => {
      this.pending.delete(key);
    });
    this.pending.set(key, task);
    this.tail = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }
}
