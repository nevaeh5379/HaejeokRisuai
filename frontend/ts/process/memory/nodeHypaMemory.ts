import { z } from "zod";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import { risuChatParser } from "../../parser/parser.svelte";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { forageStorage } from "../../core/globalApi.svelte";
import { isNodeServer } from "../../core/platform";
import { NodeStorage } from "../../storage/files/nodeStorage";
import {
  tokenize as countPlainTokens,
  type ChatTokenizer,
} from "../../tokenizer/tokenizer";
import { requestChatData } from "../request/chatRequestOrchestrator";
import { runSummarizer } from "../models/transformers";

const multiModalSchema = z.object({
  type: z.enum(["image", "video", "audio", "signature"]),
  base64: z.string(),
  height: z.number().optional(),
  width: z.number().optional(),
});

const openAIChatSchema = z.object({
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
  z.object({
    id: z.string(),
    type: z.literal("tokenize"),
    messages: z.array(openAIChatSchema),
  }),
  z.object({
    id: z.string(),
    type: z.literal("tokenize-texts"),
    texts: z.array(z.string()),
  }),
  z.object({
    id: z.string(),
    type: z.literal("distilbart"),
    text: z.string(),
  }),
  z.object({
    id: z.string(),
    type: z.literal("summarize"),
    messages: z.array(openAIChatSchema),
    parseContents: z.boolean().optional(),
  }),
]);

type HypaAction = z.infer<typeof hypaActionSchema>;

const supaNodeResultSchema = z.object({
  currentTokens: z.number(),
  chats: z.array(openAIChatSchema),
  error: z.string().optional(),
  memory: z.string().optional(),
  lastId: z.string().optional(),
});

const v2MemorySchema = z.object({
  lastMainChunkID: z.number(),
  mainChunks: z.array(
    z.object({
      id: z.number(),
      text: z.string(),
      chatMemos: z.array(z.string().nullable()),
      lastChatMemo: z.string().nullable(),
    }),
  ),
  chunks: z.array(
    z.object({
      mainChunkID: z.number(),
      text: z.string(),
    }),
  ),
});

const v2NodeResultSchema = z.object({
  currentTokens: z.number(),
  chats: z.array(openAIChatSchema),
  error: z.string().optional(),
  memory: v2MemorySchema.optional(),
});

const serializableSummarySchema = z.object({
  text: z.string(),
  chatMemos: z.array(z.string().nullable()),
  isImportant: z.boolean(),
  categoryId: z.string().optional(),
  tags: z.array(z.string()).optional(),
});

const v3DataSchema = z.object({
  summaries: z.array(serializableSummarySchema),
  categories: z
    .array(z.object({ id: z.string(), name: z.string() }))
    .optional(),
  lastSelectedSummaries: z.array(z.number()).optional(),
  metrics: z
    .object({
      lastImportantSummaries: z.array(z.number()),
      lastRecentSummaries: z.array(z.number()),
      lastSimilarSummaries: z.array(z.number()),
      lastRandomSummaries: z.array(z.number()),
    })
    .optional(),
  modalSettings: z
    .object({
      displayMode: z.enum(["All", "Range", "Recent"]),
      displayRangeFrom: z.number(),
      displayRangeTo: z.number(),
      displayRecentCount: z.number(),
      displayImportant: z.boolean(),
      displaySelected: z.boolean(),
    })
    .optional(),
});

const v3NodeResultSchema = z.object({
  currentTokens: z.number(),
  chats: z.array(openAIChatSchema),
  error: z.string().optional(),
  memory: v3DataSchema.optional(),
});

type NodeSupaResult = z.infer<typeof supaNodeResultSchema>;
type NodeV2Result = z.infer<typeof v2NodeResultSchema>;
type NodeV3Result = z.infer<typeof v3NodeResultSchema>;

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

const actionResponseSchema = z.object({
  status: z.literal("action"),
  sessionId: z.string(),
  action: hypaActionSchema,
});

const requestModeSchema = z.object({
  mode: z.enum(["legacy", "v2", "v3"]),
});

/**
 * Reads the memory mode from a start request payload.
 * 시작 요청 페이로드에서 메모리 모드를 읽음.
 */
function parseRequestMode(request: unknown): "legacy" | "v2" | "v3" {
  const parsed = requestModeSchema.safeParse(request);
  if (!parsed.success) {
    throw new Error("Invalid Hypa memory request");
  }
  return parsed.data.mode;
}

/**
 * Validates a server response as either an action or a completed result.
 * 서버 응답을 동작 또는 완료된 결과로 검증함.
 */
function parseHypaSessionResponse<T>(
  raw: unknown,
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
    .object({ status: z.literal("done"), result: resultSchema })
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
): Promise<unknown> {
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
  request: unknown,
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
  request: unknown;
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
 * Runs Hypa's state machine on the Node backend. The browser only supplies
 * platform-specific primitives that cannot be reconstructed server-side
 * (custom tokenizers and model runtimes). Once a server session has started,
 * failures are terminal so we never replay summarization locally by accident.
 * Node 백엔드에서 Hypa 상태 머신을 실행함. 브라우저는 서버 측에서 재구성할 수 없는
 * 플랫폼별 프리미티브(커스텀 토크나이저, 모델 런타임)만 제공함. 서버 세션이
 * 시작된 후 실패하면 종료 상태로 처리해 로컬에서 요약을 실수로 재실행하지 않음.
 */
export function tryRunNodeHypaMemory<T extends NodeV3Result>(
  request: unknown,
  tokenizer: ChatTokenizer,
  context?: HypaGenerationContext,
): Promise<NodeHypaResult<T & NodeV3Result>>;
export function tryRunNodeHypaMemory<T extends NodeV2Result>(
  request: unknown,
  tokenizer: ChatTokenizer,
  context?: HypaGenerationContext,
): Promise<NodeHypaResult<T & NodeV2Result>>;
export function tryRunNodeHypaMemory<T extends NodeSupaResult>(
  request: unknown,
  tokenizer: ChatTokenizer,
  context?: HypaGenerationContext,
): Promise<NodeHypaResult<T & NodeSupaResult>>;
export async function tryRunNodeHypaMemory(
  request: unknown,
  tokenizer: ChatTokenizer,
  context: HypaGenerationContext = {},
): Promise<
  | NodeHypaResult<NodeV3Result>
  | NodeHypaResult<NodeV2Result>
  | NodeHypaResult<NodeSupaResult>
> {
  if (!isNodeServer || !(forageStorage.realStorage instanceof NodeStorage)) {
    return { handled: false };
  }

  const storage = forageStorage.realStorage;
  const mode = parseRequestMode(request);
  if (mode === "legacy") {
    return await runHypaSession({
      storage,
      request,
      tokenizer,
      context,
      resultSchema: supaNodeResultSchema,
    });
  }
  if (mode === "v2") {
    return await runHypaSession({
      storage,
      request,
      tokenizer,
      context,
      resultSchema: v2NodeResultSchema,
    });
  }
  return await runHypaSession({
    storage,
    request,
    tokenizer,
    context,
    resultSchema: v3NodeResultSchema,
  });
}
