import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { parseChatML } from "src/ts/parser/chatML";
import type { groupChat } from "@risuai/protocol/domain/database.ts";
import type { ChatFields as Chat } from "@risuai/protocol/domain/chat.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import { requestChatData } from "../request/chatRequestOrchestrator";
import { inlayTokenRegex } from "src/ts/util/inlayTokens";
import type { ChatTokenizer } from "src/ts/tokenizer/tokenizer";
import type { requestDataResponse } from "src/ts/process/request/requestContracts";
import type {
  HypaV3Preset,
  HypaV3Settings,
} from "@risuai/protocol/domain/hypav3Preset.ts";
import type { HypaGenerationContext } from "./nodeHypaMemory";
import type {
  HypaV3Data,
  SerializableHypaV3Data,
  Summary,
} from "../../../../shared/protocol/domain/hypaV3Data.ts";

export const logPrefix = "[HypaV3]";
export const memoryPromptTag = "Past Events Summary";
export const summarySeparator = "\n\n";

export interface HypaV3Result {
  currentTokens: number;
  chats: OpenAIChat[];
  error?: string;
  memory?: SerializableHypaV3Data;
}

export interface HypaV3FlowOptions {
  chats: OpenAIChat[];
  currentTokens: number;
  maxContextTokens: number;
  room: Chat;
  char: character | groupChat;
  tokenizer: ChatTokenizer;
  context: HypaGenerationContext;
}

export async function readPresetFields<K extends keyof PresetFields>(
  keys: readonly [K, ...K[]],
  storage?: ISqlStorage,
): Promise<(Pick<PresetFields, K> & { id: string }) | null> {
  const sql = storage ?? (await getSqlStorage());
  const active = await sql.preset.active.get();
  if (active) {
    const fields = await active.get(...keys);
    return { ...fields, id: active.id };
  }
  const first = await sql.preset.list({ offset: 0, limit: 1 });
  if (first.length === 0) return null;
  const fields = await sql.preset.read(first[0].id, ...keys);
  return { ...fields, id: first[0].id };
}

export function splitBySeparator(text: string, separator: string): string[] {
  try {
    const regexMatch = separator.match(/^\/(.+)\/([gimuy]*)$/);
    if (regexMatch) {
      const [, pattern, flags] = regexMatch;
      return text.split(new RegExp(pattern, flags));
    }
    return text.split(new RegExp(separator));
  } catch {
    return text.split("\n\n");
  }
}

/**
 * Index of the chat a summary ended on, or -1 when it cannot be located.
 * 요약이 끝난 채팅의 인덱스, 찾을 수 없으면 -1.
 */
/**
 * Finds the highest chat index that is still covered by any existing summary,
 * walking summaries and their chat memos backwards so deleting the latest messages
 * does not force a full re-summarization from index 0.
 * 기존 요약에 여전히 포함된 가장 마지막 채팅 인덱스를 뒤에서부터 탐색하여,
 * 최근 메시지 삭제 시 인덱스 0부터 전체 재요약되는 현상을 방지합니다.
 *
 * @param chats - Current chat message list. 현재 채팅 메시지 목록.
 * @param summaries - Existing HypaV3 summaries in chronological order. 시간순 기존 HypaV3 요약 목록.
 * @returns Index of the latest summarized chat still present, or `-1`. 여전히 존재하는 마지막 요약 채팅 인덱스, 없으면 `-1`.
 */
export function lastSummarizedChatIndex(
  chats: OpenAIChat[],
  summaries: readonly Summary[],
): number {
  for (let i = summaries.length - 1; i >= 0; i--) {
    const memos = Array.from(summaries[i].chatMemos);
    for (let j = memos.length - 1; j >= 0; j--) {
      const memo = memos[j];
      if (memo == null) continue;
      const idx = chats.findIndex((chat) => chat.memo === memo);
      if (idx !== -1) return idx;
    }
  }
  return -1;
}

/**
 * Sum of per-chat token costs up to and including `uptoInclusive`.
 * `uptoInclusive`까지 포함한 채팅별 토큰 비용 합계.
 */
export function sumTokenCounts(counts: number[], uptoInclusive: number): number {
  let total = 0;
  for (let i = 0; i <= uptoInclusive; i++) total += counts[i] ?? 0;

  return total;
}

export function isSubset(
  subset: Set<string | null>,
  superset: Set<string | null>,
): boolean {
  for (const elem of subset) if (!superset.has(elem)) return false;

  return true;
}

export function cleanOrphanedSummary(
  chats: OpenAIChat[],
  data: HypaV3Data,
): void {
  // Collect all memos from current chats
  const currentChatMemos = new Set<string | null>();
  for (const chat of chats) {
    if (chat.memo !== undefined) currentChatMemos.add(chat.memo);
  }
  const originalLength = data.summaries.length;

  // Filter summaries - keep only those whose chatMemos are subset of current chat memos
  data.summaries = data.summaries.filter((summary) => {
    return isSubset(summary.chatMemos, currentChatMemos);
  });

  const removedCount = originalLength - data.summaries.length;

  if (removedCount > 0) {
    console.log(logPrefix, `Cleaned ${removedCount} orphaned summaries.`);
  }
}

export function toHypaV3Data(serialData: SerializableHypaV3Data): HypaV3Data {
  // Remove legacy property
  const { lastSelectedSummaries, ...restData } = serialData;
  void lastSelectedSummaries;

  return {
    ...restData,
    summaries: serialData.summaries.map((summary) => ({
      ...summary,
      chatMemos: new Set(summary.chatMemos),
    })),
  };
}

export function toSerializableHypaV3Data(
  data: HypaV3Data,
): SerializableHypaV3Data {
  return {
    ...data,
    summaries: data.summaries.map((summary) => ({
      ...summary,
      chatMemos: Array.from(summary.chatMemos),
    })),
  };
}

export function wrapWithXml(tag: string, content: string): string {
  return `<${tag}>\n${content}\n</${tag}>`;
}

export function sanitizeSummaryContent(content: string): string {
  return content.replace(inlayTokenRegex, "[Image]");
}

/**
 * Collects the defined chat memos of the given chats into a set.
 * 주어진 채팅들의 정의된 메모리를 집합으로 모음.
 */
export function toMemoSet(chats: OpenAIChat[]): Set<string | null> {
  const memos = new Set<string | null>();
  for (const chat of chats) {
    if (chat.memo !== undefined) memos.add(chat.memo);
  }

  return memos;
}

function resolveSummarizationPrompt(
  settings: HypaV3Settings,
  isResummarize: boolean,
): string {
  const prompt = isResummarize
    ? settings.reSummarizationPrompt
    : settings.summarizationPrompt;
  if (prompt.trim() !== "") return prompt;

  return isResummarize
    ? "Re-summarize this summaries."
    : "[Summarize the ongoing role story, It must also remove redundancy and unnecessary text and content from the output.]";
}

/**
 * Extracts the summary text from a chat response, throwing on invalid types.
 * 채팅 응답에서 요약 텍스트를 추출하며, 잘못된 종류면 오류를 발생시킴.
 */
function requireSummaryText(response: requestDataResponse): string {
  if (response.type === "streaming" || response.type === "multiline") {
    throw new Error("Unexpected response type");
  }

  if (response.type === "fail") throw new Error(response.result);

  if (!response.result || response.result.trim().length === 0) {
    throw new Error("Empty summary returned");
  }

  return response.result;
}

export async function summarize(
  oaiMessages: OpenAIChat[],
  isResummarize: boolean = false,
  context: HypaGenerationContext = {},
): Promise<string> {
  const settings = (await getCurrentHypaV3Preset()).settings;

  const strMessages = oaiMessages
    .map((chat) => `${chat.role}: ${sanitizeSummaryContent(chat.content)}`)
    .join("\n");

  const summarizationPrompt = resolveSummarizationPrompt(
    settings,
    isResummarize,
  );

  const parsedPrompt = parseChatML(
    summarizationPrompt.replaceAll("{{slot}}", strMessages),
  );
  const fallback: OpenAIChat[] = [
    {
      role: "user",
      content: strMessages,
    },
    {
      role: "system",
      content: summarizationPrompt,
    },
  ];
  const formated: OpenAIChat[] = parsedPrompt ?? fallback;

  const preset = await readPresetFields(["subModel"]);
  console.log(
    logPrefix,
    `Using ax model ${preset?.subModel ?? ""} for summarization.`,
  );

  const response = await requestChatData(
    {
      formated,
      bias: {},
      useStreaming: false,
      noMultiGen: true,
      currentChar: context.currentChar,
      triggerTarget: context.chatTarget,
    },
    "memory",
  );

  const resultText = requireSummaryText(response);

  const thoughtsRegex = /<Thoughts>[\s\S]*?<\/Thoughts>/g;
  const result = resultText.replace(thoughtsRegex, "").trim();

  if (result.length === 0) {
    throw new Error("Empty summary after removing thoughts content");
  }

  return result;
}

export async function getCurrentHypaV3Preset(): Promise<HypaV3Preset> {
  const sql = await getSqlStorage();
  const { hypaV3Presets, hypaV3PresetId } = await sql.setting.getMany([
    "hypaV3Presets",
    "hypaV3PresetId",
  ]);
  const preset = hypaV3Presets?.[hypaV3PresetId ?? 0];

  if (!preset) {
    throw new Error("Preset not found. Please select a valid preset.");
  }

  return preset;
}

export function simpleCC<T>(
  scoredLists: [T, number][][],
  weightFunc?: (listIndex: number, totalLists: number) => number,
): T[] {
  const scores = new Map<T, number>();

  for (let listIndex = 0; listIndex < scoredLists.length; listIndex++) {
    const list = scoredLists[listIndex];
    const weight = weightFunc
      ? weightFunc(listIndex, scoredLists.length)
      : 1 / scoredLists.length;

    for (const [item, score] of list) {
      scores.set(item, (scores.get(item) || 0) + score * weight);
    }
  }

  return Array.from(scores.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([item]) => item);
}

export function childToParentRRF<C, P>(
  rankedChildren: C[],
  parentFunc: (child: C) => P,
  k: number = 60,
): P[] {
  const scores = new Map<P, number>();

  for (let childIndex = 0; childIndex < rankedChildren.length; childIndex++) {
    const child = rankedChildren[childIndex];
    const parent = parentFunc(child);
    const rank = childIndex + 1;
    const rrfTerm = 1 / (k + rank);

    scores.set(parent, (scores.get(parent) || 0) + rrfTerm);
  }

  return Array.from(scores.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([parent]) => parent);
}

export function normalizeScores<T>(scoredList: [T, number][]): [T, number][] {
  if (scoredList.length === 0) return [];

  let minScore = scoredList[0][1];
  let maxScore = minScore;
  for (let i = 1; i < scoredList.length; i++) {
    const score = scoredList[i][1];
    if (score < minScore) minScore = score;
    if (score > maxScore) maxScore = score;
  }

  const range = maxScore - minScore;
  if (range === 0) {
    const fallback = minScore === 0 ? 0 : 1;
    return scoredList.map(([item]) => [item, fallback]);
  }

  return scoredList.map(([item, score]) => [item, (score - minScore) / range]);
}

/**
 * Skips chats that must not be summarized, logging the reason when skipping.
 * 요약에서 제외해야 할 채팅을 건너뛰며, 건너뛰는 이유를 로그에 남김.
 */
export function shouldSkipSummarizableChat(
  chat: OpenAIChat,
  settings: HypaV3Settings,
  index: number,
): boolean {
  if (
    chat.name === "example_user" ||
    chat.name === "example_assistant" ||
    chat.memo === "NewChatExample"
  ) {
    console.log(logPrefix, `Skipping example chat at index ${index}`);
    return true;
  }

  if (chat.memo === "NewChat") {
    console.log(logPrefix, `Skipping new chat at index ${index}`);
    return true;
  }

  if (chat.content.trim().length === 0) {
    console.log(logPrefix, `Skipping empty chat at index ${index}`);
    return true;
  }

  if (settings.doNotSummarizeUserMessage && chat.role === "user") {
    console.log(logPrefix, `Skipping user role at index ${index}`);
    return true;
  }

  return false;
}

/**
 * Summarizes a batch of chats and appends it to the HypaV3 data summaries.
 * 채팅 배치를 요약하여 HypaV3 데이터의 요약 목록에 추가함.
 */
export function appendSummary(
  data: HypaV3Data,
  chats: OpenAIChat[],
  text: string,
): void {
  data.summaries.push({
    text,
    chatMemos: toMemoSet(chats),
    isImportant: false,
    categoryId: undefined,
    tags: [],
  });
}

export interface PreparedHypaV3State {
  data: HypaV3Data;
  chatTokenCounts: number[];
  startIdx: number;
  tokens: number;
}

/**
 * Loads persisted summaries, cleans orphans, and computes the starting index
 * and adjusted token count for a HypaV3 run.
 * 저장된 요약을 로드하고 고아 요약을 정리한 뒤 HypaV3 실행의 시작 인덱스와
 * 조정된 토큰 수를 계산함.
 */
export async function prepareHypaV3(options: {
  chats: OpenAIChat[];
  tokens: number;
  settings: HypaV3Settings;
  room: Chat;
  tokenizer: ChatTokenizer;
}): Promise<PreparedHypaV3State> {
  // Load existing hypa data if available
  const data: HypaV3Data = options.room.hypaV3Data
    ? toHypaV3Data(options.room.hypaV3Data)
    : {
        summaries: [],
      };

  // Clean orphaned summaries
  if (!options.settings.preserveOrphanedMemory) {
    cleanOrphanedSummary(options.chats, data);
  }

  // Chat history is immutable throughout HypaV3 processing. Tokenize it once so
  // all summary-window calculations reuse the same batched per-message costs.
  const chatTokenCounts = await options.tokenizer.tokenizeChatsDetailed(
    options.chats,
  );

  // Determine starting index
  let startIdx = 0;
  let tokens = options.tokens;

  if (data.summaries.length > 0) {
    const lastChatIndex = lastSummarizedChatIndex(
      options.chats,
      data.summaries,
    );

    if (lastChatIndex !== -1) {
      startIdx = lastChatIndex + 1;

      // Exclude tokens from summarized chats
      tokens -= sumTokenCounts(chatTokenCounts, lastChatIndex);
    }
  }

  console.log(logPrefix, "Starting index:", startIdx);

  return { data, chatTokenCounts, startIdx, tokens };
}