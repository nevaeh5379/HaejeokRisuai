import type { JsonValue, JsonObject } from "../../../../../shared/protocol/json.ts";

/** Roles accepted in normalized Hypa chat history. 정규화된 Hypa 채팅 기록에서 허용되는 역할. */
export type HypaRole = "system" | "user" | "assistant" | "function";

/** Supported Hypa embedding models. 지원되는 Hypa 임베딩 모델. */
export type HypaModel =
  | "custom"
  | "ada"
  | "openai3small"
  | "openai3large"
  | "voyageContext3"
  | "voyageContext4";

/** Execution modes accepted by the start endpoint. 시작 엔드포인트가 받는 실행 모드. */
export type HypaMode = "legacy" | "v2" | "v3";

/** Normalized chat message with JSON-safe extra fields. JSON 안전 추가 필드를 가진 정규화 채팅 메시지. */
export interface HypaChatMessage {
  [key: string]: JsonValue;
  role: HypaRole;
  content: string;
  memo: string;
}


/** Custom embedding endpoint settings. 사용자 정의 임베딩 엔드포인트 설정. */
export interface HypaCustomEmbedding {
  url: string;
  model: string;
  key: string;
}

/** v3 summarization settings normalized from untrusted input. 신뢰할 수 없는 입력에서 정규화된 v3 요약 설정. */
export interface HypaV3Settings {
  reSummarizationPrompt: string;
  summarizationPrompt: string;
  summaryChunkSeparator: unknown;
  useExperimentalImpl: boolean;
  queryChatCount: number;
  maxChatsPerSummary: number;
  doNotSummarizeUserMessage: boolean;
  recentMemoryRatio: number;
  similarMemoryRatio: number;
  memoryTokensRatio: number;
  extraSummarizationRatio: number;
  preserveOrphanedMemory: boolean;
  enableSimilarityCorrection: boolean;
}

/** Executor configuration normalized from the untrusted request. 신뢰할 수 없는 요청에서 정규화된 실행기 설정. */
export interface HypaConfig {
  hypaModel: HypaModel;
  customEmbedding: HypaCustomEmbedding;
  voyageApiKey: string;
  supaMemoryKey: string;
  supaModelType: string;
  supaMemoryPrompt: string;
  maxSupaChunkSize: number;
  removePunctuationHypa: boolean;
  userName: string;
  maxResponse: number;
  hypaAllocatedTokens: number;
  hypaChunkSize: number;
  v3Settings: HypaV3Settings;
}

/** Room fields consumed by the memory runs. 메모리 실행이 사용하는 방 필드. */
export interface HypaRoom {
  id: string;
  supaMemoryData: string;
  hypaV2Data: unknown;
  hypaV3Data: unknown;
}

/** Character fields consumed by the memory runs. 메모리 실행이 사용하는 캐릭터 필드. */
export interface HypaCharacter {
  id: string;
  name: string;
  type: string;
}

/** Fully parsed and validated start request. 완전히 파싱되고 검증된 시작 요청. */
export interface HypaStartRequest {
  mode: HypaMode;
  chats: HypaChatMessage[];
  currentTokens: number;
  maxContextTokens: number;
  config: HypaConfig;
  room: HypaRoom;
  character: HypaCharacter;
}

/** Per-request execution context. 요청별 실행 컨텍스트. */
export interface HypaExecutionContext {
  scope: string;
}

/** Client-facing action yielded by a memory run. 메모리 실행이 클라이언트에 내보내는 동작. */
export type HypaAction = JsonObject;

/** Final result returned by a finished memory run. 종료된 메모리 실행이 반환하는 최종 결과. */
export interface HypaRunResult {
  currentTokens: number;
  chats: HypaChatMessage[];
  error?: string;
  memory?: JsonValue;
  lastId?: JsonValue;
}

/** Legacy hypa memory record persisted in `supaMemoryData`. `supaMemoryData`에 저장되는 레거시 hypa 메모리 레코드. */
export interface HypaMemoryRecord {
  [key: string]: JsonValue;
}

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
  | { status: "action"; sessionId: string; action: { id: string } & JsonObject };