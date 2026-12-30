import { z } from "zod";
import type { ChatMLMessage } from "./summaryText.ts";
import type { V2Data } from "./v2Flow.ts";
import type { V3Data } from "./v3Flow.ts";

/** Roles accepted in normalized Hypa chat history. 정규화된 Hypa 채팅 기록에서 허용되는 역할. */
export const hypaRoleSchema = z.enum(["system", "user", "assistant", "function"]);
export type HypaRole = z.infer<typeof hypaRoleSchema>;

/** Supported Hypa embedding models. 지원되는 Hypa 임베딩 모델. */
export const hypaModelSchema = z.enum([
  "custom",
  "ada",
  "openai3small",
  "openai3large",
  "voyageContext3",
]);
export type HypaModel = z.infer<typeof hypaModelSchema>;

/** Execution modes accepted by the start endpoint. 시작 엔드포인트가 받는 실행 모드. */
export const hypaModeSchema = z.enum(["legacy", "v2", "v3"]);
export type HypaMode = z.infer<typeof hypaModeSchema>;

const multiModalSchema = z.strictObject({
  type: z.enum(["image", "video", "audio", "signature"]),
  base64: z.string(),
  height: z.number().finite().optional(),
  width: z.number().finite().optional(),
});

/** Chat message payload sent to client tokenizers. 클라이언트 토크나이저로 보내는 채팅 메시지 페이로드. */
export const hypaTokenizerMessageSchema = z.strictObject({
  role: hypaRoleSchema,
  content: z.string(),
  memo: z.string().optional(),
  name: z.string().optional(),
  removable: z.boolean().optional(),
  attr: z.array(z.string()).optional(),
  multimodals: z.array(multiModalSchema).optional(),
  thoughts: z.array(z.string()).optional(),
  cachePoint: z.boolean().optional(),
});
export type HypaTokenizerMessage = z.infer<typeof hypaTokenizerMessageSchema>;

/** Normalized chat message with concrete optional fields. 구체적인 선택 필드를 가진 정규화 채팅 메시지. */
export const hypaChatMessageSchema = hypaTokenizerMessageSchema.extend({
  memo: z.string().default(""),
});
export type HypaChatMessage = z.infer<typeof hypaChatMessageSchema>;

/** Custom embedding endpoint settings. 사용자 정의 임베딩 엔드포인트 설정. */
export const hypaCustomEmbeddingSchema = z.strictObject({
  url: z.string().default(""),
  model: z.string().default(""),
  key: z.string().default(""),
});
export type HypaCustomEmbedding = z.infer<typeof hypaCustomEmbeddingSchema>;

const DEFAULT_HYPA_CUSTOM_EMBEDDING: HypaCustomEmbedding = {
  url: "",
  model: "",
  key: "",
};

/** v3 summarization settings normalized from untrusted input. 신뢰할 수 없는 입력에서 정규화된 v3 요약 설정. */
export const hypaV3SettingsSchema = z.strictObject({
  reSummarizationPrompt: z.string().default(""),
  summarizationPrompt: z.string().default(""),
  summaryChunkSeparator: z.string().default("\\n\\n"),
  useExperimentalImpl: z.boolean().default(false),
  queryChatCount: z.number().finite().default(0),
  maxChatsPerSummary: z.number().finite().default(1),
  doNotSummarizeUserMessage: z.boolean().default(false),
  recentMemoryRatio: z.number().finite().default(0),
  similarMemoryRatio: z.number().finite().default(0),
  memoryTokensRatio: z.number().finite().default(0),
  extraSummarizationRatio: z.number().finite().default(0),
  preserveOrphanedMemory: z.boolean().default(false),
  enableSimilarityCorrection: z.boolean().default(false),
});
export type HypaV3Settings = z.infer<typeof hypaV3SettingsSchema>;

export const DEFAULT_HYPA_V3_SETTINGS: HypaV3Settings = {
  reSummarizationPrompt: "",
  summarizationPrompt: "",
  summaryChunkSeparator: "\\n\\n",
  useExperimentalImpl: false,
  queryChatCount: 0,
  maxChatsPerSummary: 1,
  doNotSummarizeUserMessage: false,
  recentMemoryRatio: 0,
  similarMemoryRatio: 0,
  memoryTokensRatio: 0,
  extraSummarizationRatio: 0,
  preserveOrphanedMemory: false,
  enableSimilarityCorrection: false,
};

/** Executor configuration normalized from the untrusted request. 신뢰할 수 없는 요청에서 정규화된 실행기 설정. */
export const hypaConfigSchema = z.strictObject({
  hypaModel: hypaModelSchema.default("openai3small"),
  customEmbedding: hypaCustomEmbeddingSchema.default(
    DEFAULT_HYPA_CUSTOM_EMBEDDING,
  ),
  voyageApiKey: z.string().default(""),
  supaMemoryKey: z.string().default(""),
  supaModelType: z.string().default(""),
  supaMemoryPrompt: z.string().default(""),
  maxSupaChunkSize: z.number().finite().default(0),
  removePunctuationHypa: z.boolean().default(false),
  userName: z.string().default(""),
  maxResponse: z.number().finite().default(0),
  hypaAllocatedTokens: z.number().finite().default(0),
  hypaChunkSize: z.number().finite().default(0),
  v3Settings: hypaV3SettingsSchema.default(DEFAULT_HYPA_V3_SETTINGS),
});
export type HypaConfig = z.infer<typeof hypaConfigSchema>;

/** Room fields consumed by the memory runs. 메모리 실행이 사용하는 방 필드. */
export const hypaRoomSchema = z.strictObject({
  id: z.string().default(""),
  supaMemoryData: z.string().default(""),
  // Persisted v2/v3 payloads stay opaque until each flow's boundary schema parses them.
  // 저장된 v2/v3 페이로드는 각 흐름의 경계 스키마가 파싱할 때까지 불투명하게 유지된다.
  hypaV2Data: z.unknown().optional(),
  hypaV3Data: z.unknown().optional(),
});
export type HypaRoom = z.infer<typeof hypaRoomSchema>;

const DEFAULT_HYPA_ROOM: HypaRoom = {
  id: "",
  supaMemoryData: "",
  hypaV2Data: undefined,
  hypaV3Data: undefined,
};

/** Character fields consumed by the memory runs. 메모리 실행이 사용하는 캐릭터 필드. */
export const hypaCharacterSchema = z.strictObject({
  id: z.string().default(""),
  name: z.string().default(""),
  type: z.string().default(""),
});
export type HypaCharacter = z.infer<typeof hypaCharacterSchema>;

const DEFAULT_HYPA_CHARACTER: HypaCharacter = {
  id: "",
  name: "",
  type: "",
};

const tokenBudgetSchema = z.number().finite().min(0).max(10_000_000);

/** Fully parsed and validated start request. 완전히 파싱되고 검증된 시작 요청. */
export const hypaStartRequestSchema = z.strictObject({
  mode: hypaModeSchema,
  chats: z.array(hypaChatMessageSchema).max(4096),
  currentTokens: tokenBudgetSchema,
  maxContextTokens: tokenBudgetSchema,
  config: hypaConfigSchema,
  room: hypaRoomSchema.default(DEFAULT_HYPA_ROOM),
  character: hypaCharacterSchema.default(DEFAULT_HYPA_CHARACTER),
});
export type HypaStartRequest = z.infer<typeof hypaStartRequestSchema>;

/** Per-request execution context. 요청별 실행 컨텍스트. */
export interface HypaExecutionContext {
  scope: string;
}

/** Client-facing action yielded by a memory run. 메모리 실행이 클라이언트에 내보내는 동작. */
export type HypaAction =
  | { type: "tokenize"; messages: HypaTokenizerMessage[] }
  | { type: "tokenize-texts"; texts: string[] }
  | { type: "distilbart"; text: string }
  | { type: "summarize"; messages: ChatMLMessage[]; parseContents: boolean };

/** Final result returned by a finished memory run. 종료된 메모리 실행이 반환하는 최종 결과. */
export interface HypaRunResult {
  currentTokens: number;
  chats: HypaChatMessage[];
  error?: string;
  memory?: string | V2Data | V3Data;
  lastId?: string;
}

/** Chat memo list parsed from persisted summaries. 저장된 요약에서 파싱한 채팅 메모 목록. */
export const hypaMemoListSchema = z
  .array(z.string().nullable())
  .default([])
  .transform((items) =>
    items.flatMap((item) => (typeof item === "string" ? [item] : [])),
  );

/** Mutable session kept between start and continue calls. 시작과 이어 호출 사이에 유지되는 가변 세션. */
export interface HypaSession {
  scope: string;
  generator: AsyncGenerator<HypaAction, HypaRunResult, unknown>;
  lastAccess: number;
  actionId: string | null;
}

/** Result of advancing a session one step. 세션을 한 단계 진행시킨 결과. */
export type HypaAdvanceResult =
  | { status: "done"; result: HypaRunResult }
  | { status: "action"; sessionId: string; action: { id: string } & HypaAction };
