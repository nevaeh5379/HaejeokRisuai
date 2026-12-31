import { z } from "zod";
import type { ChatMLMessage } from "./summaryText.ts";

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

/** Chat memo list parsed from persisted summaries. 저장된 요약에서 파싱한 채팅 메모 목록. */
export const hypaMemoListSchema = z
  .array(z.string().nullable())
  .default([])
  .transform((items) =>
    items.flatMap((item) => (item !== null ? [item] : [])),
  );

/** One indexed chunk of a v2 summary. v2 요약의 인덱싱된 청크 하나. */
export const v2ChunkSchema = z.strictObject({
  mainChunkID: z.number().finite().default(0),
  text: z.string().default(""),
});

/** One main summary chunk of a v2 memory. v2 메모리의 메인 요약 청크 하나. */
export const v2MainChunkSchema = z.strictObject({
  id: z.number().finite().default(0),
  text: z.string().default(""),
  chatMemos: hypaMemoListSchema,
  lastChatMemo: z.string().nullable().default(null),
});

/** Current normalized v2 memory payload schema. 현재 정규화된 v2 메모리 페이로드 스키마. */
export const currentV2DataSchema = z.strictObject({
  lastMainChunkID: z.number().finite().default(0),
  chunks: z.array(v2ChunkSchema).default([]),
  mainChunks: z.array(v2MainChunkSchema).default([]),
});

/** Legacy v2 target entry schema. 레거시 v2 대상 항목 스키마. */
export const legacyV2TargetSchema = z.strictObject({
  targetId: z.string(),
  text: z.string().default(""),
});

/** Legacy v2 memory payload schema. 레거시 v2 메모리 페이로드 스키마. */
export const legacyV2DataSchema = z.strictObject({
  chunks: z.array(legacyV2TargetSchema).default([]),
  mainChunks: z.array(legacyV2TargetSchema),
});

/** Accepted v2 memory input schema (legacy or current shape). 허용되는 v2 메모리 입력 스키마(레거시 또는 현재 형태). */
export const hypaV2InputSchema = z.union([
  legacyV2DataSchema,
  currentV2DataSchema,
]);

export type LegacyV2Target = z.infer<typeof legacyV2TargetSchema>;
export type LegacyV2Data = z.infer<typeof legacyV2DataSchema>;
export type V2Chunk = z.infer<typeof v2ChunkSchema>;
export type V2MainChunk = z.infer<typeof v2MainChunkSchema>;
export type V2Data = z.infer<typeof currentV2DataSchema>;
export type HypaV2Input = z.infer<typeof hypaV2InputSchema>;

/** One v3 summary record schema. v3 요약 레코드 하나의 스키마. */
export const v3SummarySchema = z.strictObject({
  text: z.string().default(""),
  chatMemos: hypaMemoListSchema,
  isImportant: z.boolean().default(false),
  categoryId: z.string().optional(),
  tags: z.array(z.string()).optional(),
});

export type V3Summary = z.infer<typeof v3SummarySchema>;

const v3MetricsSchema = z.strictObject({
  lastImportantSummaries: z.array(z.number()),
  lastRecentSummaries: z.array(z.number()),
  lastSimilarSummaries: z.array(z.number()),
  lastRandomSummaries: z.array(z.number()),
});

const v3ModalSettingsSchema = z.strictObject({
  displayMode: z.enum(["All", "Range", "Recent"]),
  displayRangeFrom: z.number().finite(),
  displayRangeTo: z.number().finite(),
  displayRecentCount: z.number().finite(),
  displayImportant: z.boolean(),
  displaySelected: z.boolean(),
});

/** Normalized v3 memory payload schema. 정규화된 v3 메모리 페이로드 스키마. */
export const v3DataSchema = z.strictObject({
  summaries: z.array(v3SummarySchema).default([]),
  categories: z
    .array(z.strictObject({ id: z.string(), name: z.string() }))
    .optional(),
  lastSelectedSummaries: z.array(z.number()).optional(),
  metrics: v3MetricsSchema.optional(),
  modalSettings: v3ModalSettingsSchema.optional(),
});

export type V3Data = z.infer<typeof v3DataSchema>;

/** Tokenizer count list returned by client tokenize actions. 클라이언트 토크나이저 동작이 반환하는 토큰 수 목록. */
export const hypaTokenCountsSchema = z.array(z.number().finite().min(0));

/** Client summarization/distilbart action response schema. 클라이언트 요약/distilbart 동작 응답 스키마. */
export const hypaClientResponseSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), text: z.string() }),
  z.strictObject({ ok: z.literal(false), error: z.string() }),
]);
export type HypaClientResponse = z.infer<typeof hypaClientResponseSchema>;

/** Union of all valid client replies accepted by `/continue`. `/continue`가 허용하는 모든 클라이언트 응답 유니온. */
export const hypaActionReplySchema = z.union([
  hypaTokenCountsSchema,
  hypaClientResponseSchema,
]);
export type HypaActionReply = z.infer<typeof hypaActionReplySchema>;

/** Room fields consumed by the memory runs. 메모리 실행이 사용하는 방 필드. */
export const hypaRoomSchema = z.strictObject({
  id: z.string().default(""),
  supaMemoryData: z.string().default(""),
  hypaV2Data: hypaV2InputSchema.nullish(),
  hypaV3Data: v3DataSchema.nullish(),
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

/** Mutable session kept between start and continue calls. 시작과 이어 호출 사이에 유지되는 가변 세션. */
export interface HypaSession {
  scope: string;
  generator: AsyncGenerator<
    HypaAction,
    HypaRunResult,
    HypaActionReply | undefined
  >;
  lastAccess: number;
  actionId: string | null;
}

/** Result of advancing a session one step. 세션을 한 단계 진행시킨 결과. */
export type HypaAdvanceResult =
  | { status: "done"; result: HypaRunResult }
  | { status: "action"; sessionId: string; action: { id: string } & HypaAction };
