import { z } from "zod";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import { risuChatParser } from "../../parser/parser.svelte";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { groupChat } from "@risuai/protocol/domain/database.ts";
import type { HypaV3Settings } from "@risuai/protocol/domain/hypav3Preset.ts";
import { forageStorage } from "../../core/globalApi.svelte";
import { isNodeServer } from "../../core/platform";
import { NodeStorage } from "../../storage/files/nodeStorage";
import {
  tokenize as countPlainTokens,
  type ChatTokenizer,
} from "../../tokenizer/tokenizer";
import { requestChatData } from "../request/chatRequestOrchestrator";
import { runSummarizer } from "../models/transformers";

const multiModalSchema = z.strictObject({
  type: z.enum(["image", "video", "audio", "signature"]),
  base64: z.string(),
  height: z.number().optional(),
  width: z.number().optional(),
});

const openAIChatSchema = z.strictObject({
  role: z.enum(["system", "user", "assistant", "function"]),
  content: z.string(),
  memo: z.string().optional(),
  name: z.string().optional(),
  removable: z.boolean().optional(),
  attr: z.array(z.string()).optional(),
  multimodals: z.array(multiModalSchema).optional(),
  thoughts: z.array(z.string()).optional(),
  cachePoint: z.boolean().optional(),
});

const hypaActionSchema = z.discriminatedUnion("type", [
  z.strictObject({
    id: z.string(),
    type: z.literal("tokenize"),
    messages: z.array(openAIChatSchema),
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
    messages: z.array(openAIChatSchema),
    parseContents: z.boolean().optional(),
  }),
]);

type HypaAction = z.infer<typeof hypaActionSchema>;

const supaNodeResultSchema = z.strictObject({
  currentTokens: z.number(),
  chats: z.array(openAIChatSchema),
  error: z.string().optional(),
  memory: z.string().optional(),
  lastId: z.string().optional(),
});

const v2MemorySchema = z.strictObject({
  lastMainChunkID: z.number(),
  mainChunks: z.array(
    z.strictObject({
      id: z.number(),
      text: z.string(),
      chatMemos: z.array(z.string().nullable()),
      lastChatMemo: z.string().nullable(),
    }),
  ),
  chunks: z.array(
    z.strictObject({
      mainChunkID: z.number(),
      text: z.string(),
    }),
  ),
});

const v2NodeResultSchema = z.strictObject({
  currentTokens: z.number(),
  chats: z.array(openAIChatSchema),
  error: z.string().optional(),
  memory: v2MemorySchema.optional(),
});

const serializableSummarySchema = z.strictObject({
  text: z.string(),
  chatMemos: z.array(z.string().nullable()),
  isImportant: z.boolean(),
  categoryId: z.string().optional(),
  tags: z.array(z.string()).optional(),
});

const v3DataSchema = z.strictObject({
  summaries: z.array(serializableSummarySchema),
  categories: z
    .array(z.strictObject({ id: z.string(), name: z.string() }))
    .optional(),
  lastSelectedSummaries: z.array(z.number()).optional(),
  metrics: z
    .strictObject({
      lastImportantSummaries: z.array(z.number()),
      lastRecentSummaries: z.array(z.number()),
      lastSimilarSummaries: z.array(z.number()),
      lastRandomSummaries: z.array(z.number()),
    })
    .optional(),
  modalSettings: z
    .strictObject({
      displayMode: z.enum(["All", "Range", "Recent"]),
      displayRangeFrom: z.number(),
      displayRangeTo: z.number(),
      displayRecentCount: z.number(),
      displayImportant: z.boolean(),
      displaySelected: z.boolean(),
    })
    .optional(),
});

const v3NodeResultSchema = z.strictObject({
  currentTokens: z.number(),
  chats: z.array(openAIChatSchema),
  error: z.string().optional(),
  memory: v3DataSchema.optional(),
});

export type NodeSupaResult = z.infer<typeof supaNodeResultSchema>;
export type NodeV2Result = z.infer<typeof v2NodeResultSchema>;
export type NodeV3Result = z.infer<typeof v3NodeResultSchema>;

/**
 * Custom embedding endpoint settings sent with Node Hypa memory requests.
 * Node Hypa 메모리 요청에 포함되는 사용자 정의 임베딩 엔드포인트 설정.
 */
export interface NodeHypaCustomEmbeddingConfig {
  url: string;
  key: string;
  model: string;
}

/**
 * Minimal character descriptor sent with Node Hypa memory requests.
 * Node Hypa 메모리 요청에 포함되는 최소 캐릭터 설명자.
 */
export interface NodeHypaCharacterRef {
  id: string;
  name: string;
  type: (character | groupChat)["type"];
}

/**
 * Request payload for executing legacy SupaMemory on the Node backend.
 * Node 백엔드에서 레거시 SupaMemory를 실행하기 위한 요청 페이로드.
 */
export interface NodeSupaRequest {
  mode: "legacy";
  chats: OpenAIChat[];
  currentTokens: number;
  maxContextTokens: number;
  room: { id: string | undefined; supaMemoryData: string };
  character: NodeHypaCharacterRef;
  config: {
    hypaModel: string;
    supaModelType: string;
    supaMemoryPrompt: string;
    supaMemoryKey: string;
    maxSupaChunkSize: number;
    removePunctuationHypa: boolean;
    userName: string;
    customEmbedding: NodeHypaCustomEmbeddingConfig;
    voyageApiKey: string;
  };
}

/**
 * Request payload for executing HypaV2 on the Node backend.
 * Node 백엔드에서 HypaV2를 실행하기 위한 요청 페이로드.
 */
export interface NodeHypaV2Request {
  mode: "v2";
  chats: OpenAIChat[];
  currentTokens: number;
  maxContextTokens: number;
  room: { id: string | undefined; hypaV2Data: ChatFields["hypaV2Data"] };
  character: NodeHypaCharacterRef;
  config: {
    maxResponse: number;
    hypaAllocatedTokens: number;
    hypaChunkSize: number;
    hypaModel: string;
    supaModelType: string;
    supaMemoryPrompt: string;
    supaMemoryKey: string;
    customEmbedding: NodeHypaCustomEmbeddingConfig;
    voyageApiKey: string;
  };
}

/**
 * Request payload for executing HypaV3 on the Node backend.
 * Node 백엔드에서 HypaV3를 실행하기 위한 요청 페이로드.
 */
export interface NodeHypaV3Request {
  mode: "v3";
  chats: OpenAIChat[];
  currentTokens: number;
  maxContextTokens: number;
  room: { id: string | undefined; hypaV3Data: ChatFields["hypaV3Data"] };
  character: NodeHypaCharacterRef;
  config: {
    maxResponse: number;
    hypaModel: string | undefined;
    supaMemoryKey: string | undefined;
    customEmbedding: NodeHypaCustomEmbeddingConfig;
    voyageApiKey: string;
    v3Settings: HypaV3Settings;
  };
}

/**
 * Union of all Node backend Hypa memory request payloads.
 * 모든 Node 백엔드 Hypa 메모리 요청 페이로드의 유니온.
 */
export type NodeHypaMemoryRequest =
  | NodeSupaRequest
  | NodeHypaV2Request
  | NodeHypaV3Request;

type HypaActionOutput =
  | Awaited<ReturnType<ChatTokenizer["tokenizeChatsDetailed"]>>
  | number[]
  | ActionOutcome;

type HypaSessionWireResponse = Awaited<
  ReturnType<NodeStorage["startHypaMemorySession"]>
>;

type HypaSessionResponse<T> =
  | { status: "done"; result: T }
  | { status: "action"; sessionId: string; action: HypaAction };

type ActionOutcome =
  | { ok: true; text: string }
  | { ok: false; error: string };

export type NodeHypaResult<T> =
  { handled: false } | { handled: true; result: T };

export type HypaGenerationContext = {
  currentChar?: character;
  chatTarget?: ChatExecutionTarget;
};

const actionResponseSchema = z.strictObject({
  status: z.literal("action"),
  sessionId: z.string(),
  action: hypaActionSchema,
});

/**
 * Validates a server response as either an action or a completed result.
 * 서버 응답을 동작 또는 완료된 결과로 검증함.
 */
function parseHypaSessionResponse<T>(
  raw: HypaSessionWireResponse,
  resultSchema: z.ZodType<T>,
): HypaSessionResponse<T> {
  const actionParsed = actionResponseSchema.safeParse(raw);
  if (actionParsed.success) {
    return {
      status: "action",
      sessionId: actionParsed.data.sessionId,
      action: actionParsed.data.action,
    };
  }

  const doneParsed = z
    .strictObject({ status: z.literal("done"), result: resultSchema })
    .safeParse(raw);
  if (doneParsed.success) {
    return { status: "done", result: doneParsed.data.result };
  }

  throw new Error("Invalid Hypa memory session response");
}

function parseActionMessages(
  messages: OpenAIChat[],
  parseContents: boolean | undefined,
  context: HypaGenerationContext,
): OpenAIChat[] {
  if (!parseContents) return messages;
  return messages.map((message) => ({
    ...message,
    content: risuChatParser(message.content, {
      chara: context.currentChar,
      chatTarget: context.chatTarget,
    }),
  }));
}

async function runTokenizeTexts(texts: string[]): Promise<number[]> {
  const counts: number[] = [];
  for (const text of texts) counts.push(await countPlainTokens(text));
  return counts;
}

async function runDistilbart(text: string): Promise<ActionOutcome> {
  try {
    return { ok: true, text: await runSummarizer(text) };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
}

async function runSummarizeAction(
  action: Extract<HypaAction, { type: "summarize" }>,
  context: HypaGenerationContext,
): Promise<ActionOutcome> {
  const messages = parseActionMessages(
    action.messages,
    action.parseContents,
    context,
  );
  const response = await requestChatData(
    {
      formated: messages,
      bias: {},
      useStreaming: false,
      noMultiGen: true,
      currentChar: context.currentChar,
      triggerTarget: context.chatTarget,
    },
    "memory",
  );
  if (response.type === "fail") {
    return { ok: false, error: response.result };
  }
  if (response.type === "streaming" || response.type === "multiline") {
    return { ok: false, error: `Unexpected ${response.type} response` };
  }

  return response.result.trim()
    ? { ok: true, text: response.result }
    : { ok: false, error: "Empty summary returned" };
}

async function executeAction(
  action: HypaAction,
  tokenizer: ChatTokenizer,
  context: HypaGenerationContext,
): Promise<HypaActionOutput> {
  if (action.type === "tokenize") {
    return await tokenizer.tokenizeChatsDetailed(action.messages);
  }

  if (action.type === "tokenize-texts") {
    return await runTokenizeTexts(action.texts);
  }

  if (action.type === "distilbart") {
    return await runDistilbart(action.text);
  }

  return await runSummarizeAction(action, context);
}

/**
 * Reads the HTTP status carried by a thrown error, if any.
 * 발생한 오류가 포함한 HTTP 상태 코드를 읽어옴.
 */
function readErrorStatus(error: unknown): number {
  if (typeof error !== "object" || error === null) return Number.NaN;
  const status = "status" in error ? error.status : undefined;
  return Number(status);
}

function isMissingSessionRoute(error: unknown): boolean {
  const status = readErrorStatus(error);
  return status === 404 || status === 405;
}

/**
 * Starts a server-side Hypa session; returns null when the route is missing.
 * 서버측 Hypa 세션을 시작하며, 라우트가 없으면 null을 반환함.
 */
async function startHypaSession<TResult>(
  storage: NodeStorage,
  request: NodeHypaMemoryRequest,
  resultSchema: z.ZodType<TResult>,
): Promise<HypaSessionResponse<TResult> | null> {
  try {
    const raw = await storage.startHypaMemorySession(request);
    return parseHypaSessionResponse(raw, resultSchema);
  } catch (error) {
    if (isMissingSessionRoute(error)) return null;
    throw error;
  }
}

/**
 * Drives a started server session until it produces a validated result.
 * 시작된 서버 세션을 검증된 결과가 나올 때까지 진행함.
 */
async function runHypaSession<TResult>(options: {
  storage: NodeStorage;
  request: NodeHypaMemoryRequest;
  tokenizer: ChatTokenizer;
  context: HypaGenerationContext;
  resultSchema: z.ZodType<TResult>;
}): Promise<NodeHypaResult<TResult>> {
  const { storage, request, tokenizer, context, resultSchema } = options;
  const initial = await startHypaSession(storage, request, resultSchema);
  if (initial === null) return { handled: false };
  let response: HypaSessionResponse<TResult> = initial;
  let sessionId = response.status === "action" ? response.sessionId : "";
  try {
    while (response.status === "action") {
      sessionId = response.sessionId;
      const value = await executeAction(response.action, tokenizer, context);
      const raw = await storage.continueHypaMemorySession(
        response.sessionId,
        response.action.id,
        value,
      );
      response = parseHypaSessionResponse(raw, resultSchema);
    }
    return { handled: true, result: response.result };
  } catch (error) {
    if (sessionId) await storage.cancelHypaMemorySession(sessionId);
    throw error;
  }
}

/**
 * Executes a Node backend Hypa session and validates its final payload against the provided schema.
 * Node 백엔드 Hypa 세션을 실행하고 최종 응답을 주어진 스키마로 검증함.
 */
async function runNodeHypaWithSchema<T>(
  request: NodeHypaMemoryRequest,
  tokenizer: ChatTokenizer,
  context: HypaGenerationContext,
  resultSchema: z.ZodType<T>,
): Promise<NodeHypaResult<T>> {
  if (!isNodeServer || !(forageStorage.realStorage instanceof NodeStorage)) {
    return { handled: false };
  }
  return await runHypaSession({
    storage: forageStorage.realStorage,
    request,
    tokenizer,
    context,
    resultSchema,
  });
}

/**
 * Runs HypaV3 on the Node backend when server-side execution is active.
 * 서버 측 실행이 활성화된 경우 Node 백엔드에서 HypaV3를 실행함.
 */
export function tryRunNodeHypaV3Memory(
  request: NodeHypaV3Request,
  tokenizer: ChatTokenizer,
  context: HypaGenerationContext = {},
): Promise<NodeHypaResult<NodeV3Result>> {
  return runNodeHypaWithSchema(
    request,
    tokenizer,
    context,
    v3NodeResultSchema,
  );
}

/**
 * Runs HypaV2 on the Node backend when server-side execution is active.
 * 서버 측 실행이 활성화된 경우 Node 백엔드에서 HypaV2를 실행함.
 */
export function tryRunNodeHypaV2Memory(
  request: NodeHypaV2Request,
  tokenizer: ChatTokenizer,
  context: HypaGenerationContext = {},
): Promise<NodeHypaResult<NodeV2Result>> {
  return runNodeHypaWithSchema(
    request,
    tokenizer,
    context,
    v2NodeResultSchema,
  );
}

/**
 * Runs legacy SupaMemory on the Node backend when server-side execution is active.
 * 서버 측 실행이 활성화된 경우 Node 백엔드에서 레거시 SupaMemory를 실행함.
 */
export function tryRunNodeSupaMemory(
  request: NodeSupaRequest,
  tokenizer: ChatTokenizer,
  context: HypaGenerationContext = {},
): Promise<NodeHypaResult<NodeSupaResult>> {
  return runNodeHypaWithSchema(
    request,
    tokenizer,
    context,
    supaNodeResultSchema,
  );
}
