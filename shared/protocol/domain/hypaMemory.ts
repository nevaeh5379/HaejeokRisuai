import { z } from "zod";
import type { SerializableHypaV2Data } from "./hypaV2Data.ts";
import type { SerializableHypaV3Data } from "./hypaV3Data.ts";
import { DISPLAY_MODE } from "./hypaV3DisplayMode.ts";

/** Roles accepted in normalized Hypa chat history. 정규화된 Hypa 채팅 기록에서 허용되는 역할. */
export const hypaRoleSchema = z.enum([
  "system",
  "user",
  "assistant",
  "function",
]);
/** Role value in normalized Hypa chat history. 정규화된 Hypa 채팅 기록의 역할 값. */
export type HypaRole = z.infer<typeof hypaRoleSchema>;

/** Supported Hypa embedding models. 지원되는 Hypa 임베딩 모델. */
export const hypaModelSchema = z.enum([
  "custom",
  "ada",
  "openai3small",
  "openai3large",
  "voyageContext3",
]);
/** Supported Hypa embedding model identifier. 지원되는 Hypa 임베딩 모델 식별자. */
export type HypaModel = z.infer<typeof hypaModelSchema>;

/** Execution modes accepted by Hypa memory endpoints. Hypa 메모리 엔드포인트에서 허용하는 실행 모드. */
export const hypaModeSchema = z.enum(["legacy", "v2", "v3"]);
/** Execution mode for Hypa memory runs. Hypa 메모리 실행 모드. */
export type HypaMode = z.infer<typeof hypaModeSchema>;

/** Multimodal attachment metadata carried inside Hypa chat messages. Hypa 채팅 메시지에 포함되는 멀티모달 첨부 메타데이터. */
export const hypaMultiModalSchema = z.strictObject({
  type: z.enum(["image", "video", "audio", "signature"]),
  base64: z.string(),
  height: z.number().finite().optional(),
  width: z.number().finite().optional(),
});
/** Multimodal attachment payload type for Hypa messages. Hypa 메시지용 멀티모달 첨부 페이로드 타입. */
export type HypaMultiModal = z.infer<typeof hypaMultiModalSchema>;

/** Chat message payload sent to client tokenizers. 클라이언트 토크나이저로 보내는 채팅 메시지 페이로드. */
export const hypaTokenizerMessageSchema = z.strictObject({
  role: hypaRoleSchema,
  content: z.string(),
  memo: z.string().optional(),
  name: z.string().optional(),
  removable: z.boolean().optional(),
  attr: z.array(z.string()).optional(),
  multimodals: z.array(hypaMultiModalSchema).optional(),
  thoughts: z.array(z.string()).optional(),
  cachePoint: z.boolean().optional(),
});
/** Tokenizer chat message payload type. 토크나이저 채팅 메시지 페이로드 타입. */
export type HypaTokenizerMessage = z.infer<typeof hypaTokenizerMessageSchema>;

/** Normalized Hypa chat message with defaulted memo field. 기본 메모 필드를 포함한 정규화된 Hypa 채팅 메시지. */
export const hypaChatMessageSchema = hypaTokenizerMessageSchema.extend({
  memo: z.string().default(""),
});
/** Normalized Hypa chat message type. 정규화된 Hypa 채팅 메시지 타입. */
export type HypaChatMessage = z.infer<typeof hypaChatMessageSchema>;

/** ChatML message emitted for client summarization actions. 클라이언트 요약 동작에 전달되는 ChatML 메시지. */
export const hypaChatMLMessageSchema = z.strictObject({
  role: z.enum(["system", "user", "assistant"]),
  content: z.string(),
  thoughts: z.array(z.string()),
});
/** ChatML message type for Hypa summarization actions. Hypa 요약 동작용 ChatML 메시지 타입. */
export type HypaChatMLMessage = z.infer<typeof hypaChatMLMessageSchema>;

/** Custom embedding endpoint settings. 사용자 정의 임베딩 엔드포인트 설정. */
export const hypaCustomSettingsSchema = z.strictObject({
  url: z.string().default(""),
  key: z.string().default(""),
  model: z.string().default(""),
});
/** Custom embedding endpoint settings type. 사용자 정의 임베딩 엔드포인트 설정 타입. */
export type HypaCustomSettings = z.infer<typeof hypaCustomSettingsSchema>;

/** Full Hypa V3 settings schema including legacy `summarizationModel`. 레거시 `summarizationModel`을 포함한 전체 Hypa V3 설정 스키마. */
export const hypaV3SettingsSchema = z.strictObject({
  summarizationModel: z.string().default(""),
  summarizationPrompt: z.string().default(""),
  reSummarizationPrompt: z.string().default(""),
  memoryTokensRatio: z.number().default(0),
  extraSummarizationRatio: z.number().default(0),
  maxChatsPerSummary: z.number().default(0),
  recentMemoryRatio: z.number().default(0),
  similarMemoryRatio: z.number().default(0),
  enableSimilarityCorrection: z.boolean().default(false),
  preserveOrphanedMemory: z.boolean().default(false),
  processRegexScript: z.boolean().default(false),
  doNotSummarizeUserMessage: z.boolean().default(false),
  summaryChunkSeparator: z.string().default(""),
  useExperimentalImpl: z.boolean().default(false),
  summarizationRequestsPerMinute: z.number().default(0),
  summarizationMaxConcurrent: z.number().default(0),
  embeddingRequestsPerMinute: z.number().default(0),
  embeddingMaxConcurrent: z.number().default(0),
  alwaysToggleOn: z.boolean().default(false),
  queryChatCount: z.number().default(0),
});
/** Full Hypa V3 settings type. 전체 Hypa V3 설정 타입. */
export type HypaV3Settings = z.infer<typeof hypaV3SettingsSchema>;

/** Runtime Hypa V3 settings schema omitting legacy `summarizationModel`. 레거시 `summarizationModel`을 제외한 런타임 Hypa V3 설정 스키마. */
export const hypaV3RuntimeSettingsSchema = hypaV3SettingsSchema.omit({
  summarizationModel: true,
});
/** Runtime Hypa V3 settings type. 런타임 Hypa V3 설정 타입. */
export type HypaV3RuntimeSettings = z.infer<typeof hypaV3RuntimeSettingsSchema>;

/** Full Hypa V3 preset schema containing full settings. 전체 설정을 포함하는 Hypa V3 프리셋 스키마. */
export const hypaV3PresetSchema = z.strictObject({
  name: z.string().default("Default"),
  settings: hypaV3SettingsSchema.prefault({}),
});
/** Full Hypa V3 preset type. 전체 Hypa V3 프리셋 타입. */
export type HypaV3Preset = z.infer<typeof hypaV3PresetSchema>;

/** Runtime Hypa V3 preset schema omitting legacy `summarizationModel`. 레거시 `summarizationModel`을 제외한 런타임 Hypa V3 프리셋 스키마. */
export const hypaV3RuntimePresetSchema = z.strictObject({
  name: z.string().default("Default"),
  settings: hypaV3RuntimeSettingsSchema.prefault({}),
});
/** Runtime Hypa V3 preset type. 런타임 Hypa V3 프리셋 타입. */
export type HypaV3RuntimePreset = z.infer<typeof hypaV3RuntimePresetSchema>;

/** One indexed retrieval chunk of a Hypa V2 summary. Hypa V2 요약의 인덱싱된 검색 청크 하나. */
export const hypaV2ChunkSchema = z.strictObject({
  mainChunkID: z.number(),
  text: z.string(),
});
/** Hypa V2 retrieval chunk type. Hypa V2 검색 청크 타입. */
export type HypaV2Chunk = z.infer<typeof hypaV2ChunkSchema>;

/** One main summary chunk of stored Hypa V2 memory. 저장된 Hypa V2 메모리의 메인 요약 청크 하나. */
export const hypaV2MainChunkSchema = z.strictObject({
  id: z.number(),
  text: z.string(),
  chatMemos: z.array(z.string().nullable()),
  lastChatMemo: z.string().nullable(),
});
/** Hypa V2 main summary chunk type. Hypa V2 메인 요약 청크 타입. */
export type HypaV2MainChunk = z.infer<typeof hypaV2MainChunkSchema>;

/** Stored Hypa V2 memory payload schema. 저장된 Hypa V2 메모리 페이로드 스키마. */
export const hypaV2DataSchema = z.strictObject({
  lastMainChunkID: z.number(),
  mainChunks: z.array(hypaV2MainChunkSchema),
  chunks: z.array(hypaV2ChunkSchema),
}) satisfies z.ZodType<SerializableHypaV2Data>;
/** Stored Hypa V2 memory payload type. 저장된 Hypa V2 메모리 페이로드 타입. */
export type HypaV2DataPayload = z.infer<typeof hypaV2DataSchema>;

/** One stored Hypa V3 summary record schema. 저장된 Hypa V3 요약 레코드 스키마. */
export const hypaV3SummarySchema = z.strictObject({
  text: z.string(),
  chatMemos: z.array(z.string().nullable()),
  isImportant: z.boolean(),
  categoryId: z.string().optional(),
  tags: z.array(z.string()).optional(),
});
/** Stored Hypa V3 summary record type. 저장된 Hypa V3 요약 레코드 타입. */
export type HypaV3Summary = z.infer<typeof hypaV3SummarySchema>;

/** Hypa V3 summary category metadata schema. Hypa V3 요약 카테고리 메타데이터 스키마. */
export const hypaV3CategorySchema = z.strictObject({
  id: z.string(),
  name: z.string(),
});
/** Hypa V3 summary category metadata type. Hypa V3 요약 카테고리 메타데이터 타입. */
export type HypaV3Category = z.infer<typeof hypaV3CategorySchema>;

/** Hypa V3 selection metrics snapshot schema. Hypa V3 선택 지표 스냅샷 스키마. */
export const hypaV3MetricsSchema = z.strictObject({
  lastImportantSummaries: z.array(z.number()),
  lastRecentSummaries: z.array(z.number()),
  lastSimilarSummaries: z.array(z.number()),
  lastRandomSummaries: z.array(z.number()),
});
/** Hypa V3 selection metrics snapshot type. Hypa V3 선택 지표 스냅샷 타입. */
export type HypaV3Metrics = z.infer<typeof hypaV3MetricsSchema>;

/** Hypa V3 modal display settings schema. Hypa V3 모달 표시 설정 스키마. */
export const hypaV3ModalSettingsSchema = z.strictObject({
  displayMode: z.enum([
    DISPLAY_MODE.All,
    DISPLAY_MODE.Range,
    DISPLAY_MODE.Recent,
  ]),
  displayRangeFrom: z.number(),
  displayRangeTo: z.number(),
  displayRecentCount: z.number(),
  displayImportant: z.boolean(),
  displaySelected: z.boolean(),
});
/** Hypa V3 modal display settings type. Hypa V3 모달 표시 설정 타입. */
export type HypaV3ModalSettings = z.infer<typeof hypaV3ModalSettingsSchema>;

/** Stored Hypa V3 memory payload schema. 저장된 Hypa V3 메모리 페이로드 스키마. */
export const hypaV3DataSchema = z.strictObject({
  summaries: z.array(hypaV3SummarySchema),
  categories: z.array(hypaV3CategorySchema).optional(),
  lastSelectedSummaries: z.array(z.number()).optional(),
  metrics: hypaV3MetricsSchema.optional(),
  modalSettings: hypaV3ModalSettingsSchema.optional(),
}) satisfies z.ZodType<SerializableHypaV3Data>;
/** Stored Hypa V3 memory payload type. 저장된 Hypa V3 메모리 페이로드 타입. */
export type HypaV3DataPayload = z.infer<typeof hypaV3DataSchema>;

/** Tokenizer count list returned by client tokenize actions. 클라이언트 토크나이저 동작이 반환하는 토큰 수 목록. */
export const hypaTokenCountsSchema = z.array(z.number().finite().min(0));
/** Tokenizer count list type. 토큰 수 목록 타입. */
export type HypaTokenCounts = z.infer<typeof hypaTokenCountsSchema>;

/** Client summarization or distilbart action response schema. 클라이언트 요약 또는 distilbart 동작 응답 스키마. */
export const hypaClientResponseSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), text: z.string() }),
  z.strictObject({ ok: z.literal(false), error: z.string() }),
]);
/** Client summarization or distilbart action response type. 클라이언트 요약 또는 distilbart 동작 응답 타입. */
export type HypaClientResponse = z.infer<typeof hypaClientResponseSchema>;

/** Union of valid client replies accepted by Hypa session continuation. Hypa 세션 이어하기에서 허용되는 클라이언트 응답 유니온. */
export const hypaActionReplySchema = z.union([
  hypaTokenCountsSchema,
  hypaClientResponseSchema,
]);
/** Valid client reply type for Hypa session continuation. Hypa 세션 이어하기 클라이언트 응답 타입. */
export type HypaActionReply = z.infer<typeof hypaActionReplySchema>;

/** Final result payload returned when a Hypa memory run finishes. Hypa 메모리 실행 종료 시 반환되는 최종 결과 페이로드. */
export const hypaRunResultSchema = z.strictObject({
  currentTokens: z.number(),
  chats: z.array(hypaChatMessageSchema),
  error: z.string().optional(),
  memory: z
    .union([z.string(), hypaV2DataSchema, hypaV3DataSchema])
    .optional(),
  lastId: z.string().optional(),
});
/** Final result payload type of a Hypa memory run. Hypa 메모리 실행 최종 결과 타입. */
export type HypaRunResultPayload = z.infer<typeof hypaRunResultSchema>;

/** Action request payload yielded by a server-side Hypa memory session. 서버 측 Hypa 메모리 세션이 반환하는 동작 요청 페이로드. */
export const hypaActionResponseSchema = z.discriminatedUnion("type", [
  z.strictObject({
    id: z.string(),
    type: z.literal("tokenize"),
    messages: z.array(hypaTokenizerMessageSchema),
  }),
  z.strictObject({
    id: z.string(),
    type: z.literal("tokenize-texts"),
    texts: z.array(z.string()),
  }),
  z.strictObject({
    id: z.string(),
    type: z.literal("distilbart"),
    text: z.string(),
  }),
  z.strictObject({
    id: z.string(),
    type: z.literal("summarize"),
    messages: z.array(hypaChatMLMessageSchema),
    parseContents: z.boolean().optional(),
  }),
]);
/** Action request payload type yielded by a Hypa memory session. Hypa 메모리 세션 동작 요청 페이로드 타입. */
export type HypaActionResponse = z.infer<typeof hypaActionResponseSchema>;

/** Validated Hypa memory session response envelope. 검증된 Hypa 메모리 세션 응답 엔벨로프. */
export const hypaMemorySessionResponseSchema = z.union([
  z.strictObject({
    status: z.literal("done"),
    result: hypaRunResultSchema,
  }),
  z.strictObject({
    status: z.literal("action"),
    sessionId: z.string(),
    action: hypaActionResponseSchema,
  }),
]);
/** Hypa memory session response envelope type. Hypa 메모리 세션 응답 엔벨로프 타입. */
export type HypaMemorySessionResponse = z.infer<
  typeof hypaMemorySessionResponseSchema
>;

/** Single embedding vector item schema. 단일 임베딩 벡터 항목 스키마. */
export const embeddingItemSchema = z.strictObject({
  embedding: z.array(z.number().finite()),
});
/** Single embedding vector item type. 단일 임베딩 벡터 항목 타입. */
export type EmbeddingItem = z.infer<typeof embeddingItemSchema>;

/** OpenAI-shaped embeddings response schema. OpenAI 형식의 임베딩 응답 스키마. */
export const embeddingsResponseSchema = z.strictObject({
  data: z.array(embeddingItemSchema),
});
/** OpenAI-shaped embeddings response type. OpenAI 형식의 임베딩 응답 타입. */
export type EmbeddingsResponse = z.infer<typeof embeddingsResponseSchema>;

/** One contextualized embedding group returned by Voyage. Voyage가 반환하는 컨텍스트 임베딩 그룹 하나. */
export const voyageEmbeddingGroupSchema = z.strictObject({
  data: z.array(embeddingItemSchema),
});
/** Voyage contextualized embedding group type. Voyage 컨텍스트 임베딩 그룹 타입. */
export type VoyageEmbeddingGroup = z.infer<typeof voyageEmbeddingGroupSchema>;

/** Voyage contextualized embeddings response schema. Voyage 컨텍스트 임베딩 응답 스키마. */
export const voyageEmbeddingResponseSchema = z.strictObject({
  data: z.array(voyageEmbeddingGroupSchema),
});
/** Voyage contextualized embeddings response type. Voyage 컨텍스트 임베딩 응답 타입. */
export type VoyageEmbeddingResponse = z.infer<
  typeof voyageEmbeddingResponseSchema
>;

/** OpenAI-shaped text completion choice response schema. OpenAI 형식의 텍스트 완료 선택 응답 스키마. */
export const completionChoiceTextSchema = z.strictObject({
  choices: z.array(z.strictObject({ text: z.string() })),
});
/** OpenAI-shaped text completion choice response type. OpenAI 형식의 텍스트 완료 선택 응답 타입. */
export type CompletionChoiceText = z.infer<typeof completionChoiceTextSchema>;

/** One stored legacy Supa/Hypa memory record schema. 저장된 레거시 Supa/Hypa 메모리 레코드 스키마. */
export const legacyMemoryRecordSchema = z.strictObject({
  id: z.string(),
  supa: z.string(),
  hypa: z.array(z.string()),
});
/** Stored legacy Supa/Hypa memory record type. 저장된 레거시 Supa/Hypa 메모리 레코드 타입. */
export type LegacyMemoryRecord = z.infer<typeof legacyMemoryRecordSchema>;

/** Array of stored legacy Supa/Hypa memory records schema. 저장된 레거시 Supa/Hypa 메모리 레코드 배열 스키마. */
export const legacyMemoryDataSchema = z.array(legacyMemoryRecordSchema);
/** Array of stored legacy Supa/Hypa memory records type. 저장된 레거시 Supa/Hypa 메모리 레코드 배열 타입. */
export type LegacyMemoryData = z.infer<typeof legacyMemoryDataSchema>;
