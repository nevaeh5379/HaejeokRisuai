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

type HypaAction =
  | { id: string; type: "tokenize"; messages: OpenAIChat[] }
  | { id: string; type: "tokenize-texts"; texts: string[] }
  | { id: string; type: "distilbart"; text: string }
  | {
      id: string;
      type: "summarize";
      messages: OpenAIChat[];
      parseContents?: boolean;
    };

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
  if (
    response.type === "fail" ||
    response.type === "streaming" ||
    response.type === "multiline"
  ) {
    return { ok: false, error: response.result };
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
 * 발생한 오류가 실은 HTTP 상태 코드를 읽어옵니다.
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
 * 서버측 Hypa 세션을 시작하며, 라우트가 없으면 null을 반환합니다.
 */
async function startHypaSession<T>(
  storage: NodeStorage,
  request: unknown,
): Promise<HypaSessionResponse<T> | null> {
  try {
    return await storage.startHypaMemorySession(request);
  } catch (error) {
    if (isMissingSessionRoute(error)) return null;
    throw error;
  }
}

/**
 * Runs Hypa's state machine on the Node backend. The browser only supplies
 * platform-specific primitives that cannot be reconstructed server-side
 * (custom tokenizers and model runtimes). Once a server session has started,
 * failures are terminal so we never replay summarization locally by accident.
 */
export async function tryRunNodeHypaMemory<T>(
  request: unknown,
  tokenizer: ChatTokenizer,
  context: HypaGenerationContext = {},
): Promise<NodeHypaResult<T>> {
  if (!isNodeServer || !(forageStorage.realStorage instanceof NodeStorage)) {
    return { handled: false };
  }

  const storage = forageStorage.realStorage;
  const initial = await startHypaSession<T>(storage, request);
  if (initial === null) return { handled: false };
  let response: HypaSessionResponse<T> = initial;
  let sessionId = response.status === "action" ? response.sessionId : "";
  try {
    while (response.status === "action") {
      sessionId = response.sessionId;
      const value = await executeAction(response.action, tokenizer, context);
      response = await storage.continueHypaMemorySession(
        response.sessionId,
        response.action.id,
        value,
      );
    }
    return { handled: true, result: response.result };
  } catch (error) {
    if (sessionId) await storage.cancelHypaMemorySession(sessionId);
    throw error;
  }
}