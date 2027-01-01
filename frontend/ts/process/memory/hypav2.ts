import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { z } from "zod";
import type { groupChat } from "@risuai/protocol/domain/database.ts";
import type { ChatFields as Chat } from "@risuai/protocol/domain/chat.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { HypaModel } from "@risuai/protocol/domain/hypaModel.ts";

import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import type { ChatTokenizer } from "src/ts/tokenizer/tokenizer";
import { HypaProcesser } from "./hypamemory";
import {
  tryRunNodeHypaV2Memory,
  type HypaGenerationContext,
  type NodeHypaV2Request,
} from "./nodeHypaMemory";
import { readPresetFields, summary } from "./hypav2Summary";

import type {
  HypaV2Data,
  SerializableHypaV2Data,
  OldHypaV2Data,
} from "../../../../shared/protocol/domain/hypaV2Data.ts";

interface TextTarget {
  text: string;
  targetId: string;
}

interface V2DbSettings {
  hypaAllocatedTokens: number;
  hypaChunkSize: number;
  hypaModel: HypaModel;
  supaModelType: string;
  supaMemoryPrompt: string;
  supaMemoryKey: string;
  hypaCustomSettings:
    | { url?: string; key?: string; model?: string }
    | undefined;
  voyageApiKey: string;
  maxResponse: number;
}

interface V2RunOptions {
  chats: OpenAIChat[];
  currentTokens: number;
  maxContextTokens: number;
  room: Chat;
  char: character | groupChat;
  tokenizer: ChatTokenizer;
  context: HypaGenerationContext;
  db: V2DbSettings;
}

interface V2MemoryState {
  chats: OpenAIChat[];
  tokens: number;
  data: HypaV2Data;
  idx: number;
  chatTokenCounts: number[];
  options: V2RunOptions;
}

interface SummaryBatch {
  chats: OpenAIChat[];
  tokens: number;
}

type HypaMemoryV2Args = [
  chats: OpenAIChat[],
  currentTokens: number,
  maxContextTokens: number,
  room: Chat,
  char: character | groupChat,
  tokenizer: ChatTokenizer,
  context?: HypaGenerationContext,
];

interface MemoryResult {
  currentTokens: number;
  chats: OpenAIChat[];
  error?: string;
  memory?: SerializableHypaV2Data;
}

const DOCUMENT_PREFIX = "search_document: ";
const SEARCH_QUERY_PREFIX = "search_query: ";

async function loadV2Db(): Promise<V2DbSettings> {
  const sql = await getSqlStorage();
  const [settings, preset] = await Promise.all([
    sql.setting.getMany([
      "hypaAllocatedTokens",
      "hypaChunkSize",
      "hypaModel",
      "supaModelType",
      "supaMemoryPrompt",
      "supaMemoryKey",
      "hypaCustomSettings",
      "voyageApiKey",
    ]),
    readPresetFields(["maxResponse"], sql),
  ]);

  return {
    hypaAllocatedTokens: settings.hypaAllocatedTokens ?? 3000,
    hypaChunkSize: settings.hypaChunkSize ?? 3000,
    hypaModel: settings.hypaModel ?? "openai3small",
    supaModelType: settings.supaModelType ?? "none",
    supaMemoryPrompt: settings.supaMemoryPrompt ?? "",
    supaMemoryKey: settings.supaMemoryKey ?? "",
    hypaCustomSettings: settings.hypaCustomSettings,
    voyageApiKey: settings.voyageApiKey ?? "",
    maxResponse: preset?.maxResponse ?? 500,
  };
}

// Helper function start

function isSubset<T>(subset: Set<T>, superset: Set<T | undefined>): boolean {
  for (const item of subset) if (!superset.has(item)) return false;

  return true;
}

const textTargetSchema = z.strictObject({ text: z.string(), targetId: z.string() });
const oldHypaV2DataSchema = z.strictObject({
  chunks: z.array(textTargetSchema),
  mainChunks: z.array(textTargetSchema),
});

/**
 * Validates legacy HypaV2 storage data at the system boundary, returning null
 * when the stored shape is invalid.
 * 시스템 경계에서 레거시 HypaV2 저장 데이터를 검증하며, 저장 구조가
 * 잘못되면 null을 반환함.
 */
function parseOldHypaV2Data(
  obj: SerializableHypaV2Data,
): OldHypaV2Data | null {
  const parsed = oldHypaV2DataSchema.safeParse(obj);
  if (!parsed.success) return null;

  return parsed.data;
}
// Helper function end

function buildChatMemoIndex(
  oldMainChunks: TextTarget[],
  chats: OpenAIChat[],
): Map<string, number> {
  const mainChunkTargetIds = new Set<string>();
  for (const mc of oldMainChunks) {
    if (mc.targetId) mainChunkTargetIds.add(mc.targetId);
  }

  // map chat memo to index, efficiency issues
  const chatMemoToIndex = new Map<string, number>();
  for (const tid of mainChunkTargetIds) {
    const idx = chats.findIndex((c) => c.memo === tid);
    chatMemoToIndex.set(tid, idx);
  }

  return chatMemoToIndex;
}

function collectMemosInRange(
  lowerIndex: number,
  upperIndex: number,
  chats: OpenAIChat[],
): Set<string | null> {
  const chatMemos = new Set<string | null>();
  for (let j = lowerIndex; j <= upperIndex; j++) {
    const memo = chats[j].memo;
    if (memo !== undefined) chatMemos.add(memo);
  }

  return chatMemos;
}

/**
 * Collects the chat memos belonging to a converted legacy main chunk, or
 * null when the chunk must be discarded.
 * 변환된 레거시 메인 청크에 속한 채팅 메모리를 수집하며, 청크를 버려야
 * 하면 null을 반환함.
 */
function collectChunkMemos(
  targetId: string,
  previousTarget: string | null,
  chatMemoToIndex: Map<string, number>,
  chats: OpenAIChat[],
): Set<string | null> | null {
  if (previousTarget && targetId) {
    const startIndex = chatMemoToIndex.get(previousTarget) ?? -1;
    const endIndex = chatMemoToIndex.get(targetId) ?? -1;
    if (startIndex === -1 || endIndex === -1) return null;

    return collectMemosInRange(
      Math.min(startIndex, endIndex),
      Math.max(startIndex, endIndex),
      chats,
    );
  }

  if (!targetId) return new Set<string | null>();
  const targetIndex = chatMemoToIndex.get(targetId) ?? -1;
  if (targetIndex === -1) return null;

  return collectMemosInRange(0, targetIndex, chats);
}

function appendMainChunk(
  newData: HypaV2Data,
  oldMainChunk: TextTarget,
  chatMemos: Set<string | null>,
): void {
  newData.mainChunks.push({
    id: newData.lastMainChunkID,
    text: oldMainChunk.text,
    chatMemos: chatMemos,
    lastChatMemo: oldMainChunk.targetId,
  });
  newData.lastMainChunkID++;
}

function appendMatchingChunks(
  newData: HypaV2Data,
  oldChunks: TextTarget[],
  targetId: string,
): void {
  // Adding chunks accordingly, matching MainChunkID by leveraging same targetId
  const newMainChunkId = newData.lastMainChunkID - 1;
  for (const oldChunk of oldChunks) {
    if (oldChunk.targetId !== targetId) continue;
    newData.chunks.push({
      mainChunkID: newMainChunkId,
      text: oldChunk.text,
    });
  }
}

function convertOldToNewHypaV2Data(
  oldData: OldHypaV2Data,
  chats: OpenAIChat[],
): HypaV2Data {
  // Inversed order, old mainchunk is done by unshift instead of push
  const oldMainChunks = oldData.mainChunks.slice().reverse();
  const oldChunks = oldData.chunks.slice();
  const newData: HypaV2Data = {
    lastMainChunkID: 0,
    mainChunks: [],
    chunks: [],
  };
  const chatMemoToIndex = buildChatMemoIndex(oldMainChunks, chats);

  for (let i = 0; i < oldMainChunks.length; i++) {
    const oldMainChunk = oldMainChunks[i];
    // Can't identify the chats correctly, so discard this main chunk at all
    const previousTarget = i > 0 ? oldMainChunks[i - 1].targetId : null;
    const chatMemos = collectChunkMemos(
      oldMainChunk.targetId,
      previousTarget,
      chatMemoToIndex,
      chats,
    );
    if (chatMemos === null) continue;

    appendMainChunk(newData, oldMainChunk, chatMemos);
    appendMatchingChunks(newData, oldChunks, oldMainChunk.targetId);
  }

  return newData; // updated HypaV2Data
}

function cleanInvalidChunks(chats: OpenAIChat[], data: HypaV2Data): void {
  const currentChatMemos = new Set<string | null | undefined>(
    chats.map((chat) => chat.memo),
  );

  // mainChunks filtering
  data.mainChunks = data.mainChunks.filter((mainChunk) => {
    return isSubset(mainChunk.chatMemos, currentChatMemos);
  });

  // chunk filtering based on mainChunk's id
  const validMainChunkIds = new Set(
    data.mainChunks.map((mainChunk) => mainChunk.id),
  );
  data.chunks = data.chunks.filter((chunk) =>
    validMainChunkIds.has(chunk.mainChunkID),
  );
  // Update lastMainChunkID
  if (data.mainChunks.length > 0) {
    data.lastMainChunkID = data.mainChunks[data.mainChunks.length - 1].id;
  } else data.lastMainChunkID = 0;
}

export function regenerateSummary(
  chats: OpenAIChat[],
  data: HypaV2Data,
  mainChunkIndex: number,
): void {
  // Legacy no-op hook kept for export compatibility.
  void chats;
  void data;
  void mainChunkIndex;
}

function toSerializableHypaV2Data(data: HypaV2Data): SerializableHypaV2Data {
  return {
    ...data,
    mainChunks: data.mainChunks.map((mainChunk) => ({
      ...mainChunk,
      chatMemos: Array.from(mainChunk.chatMemos),
    })),
  };
}

function toHypaV2Data(data: SerializableHypaV2Data): HypaV2Data {
  // Handle corrupted data due to invalid json serialization
  data.mainChunks.forEach((mainChunk) => {
    if (!Array.isArray(mainChunk.chatMemos)) mainChunk.chatMemos = [];
  });

  return {
    ...data,
    mainChunks: data.mainChunks.map((mainChunk) => ({
      ...mainChunk,
      chatMemos: new Set(mainChunk.chatMemos),
    })),
  };
}

/**
 * Loads persisted HypaV2 data, converting legacy storage shapes when found.
 * 저장된 HypaV2 데이터를 로드하며, 레거시 형태를 찾으면 변환함.
 */
function loadV2Data(
  hypaV2Data: SerializableHypaV2Data | undefined,
  chats: OpenAIChat[],
): HypaV2Data {
  if (!hypaV2Data) {
    return {
      lastMainChunkID: 0,
      chunks: [],
      mainChunks: [],
    };
  }

  const oldData = parseOldHypaV2Data(hypaV2Data);
  if (oldData) {
    console.log("Old HypaV2 data detected. Converting to new format...");
    return convertOldToNewHypaV2Data(oldData, chats);
  }

  return toHypaV2Data(hypaV2Data);
}

function buildNodeHypaRequest(options: {
  chats: OpenAIChat[];
  currentTokens: number;
  maxContextTokens: number;
  room: Chat;
  char: character | groupChat;
  db: V2DbSettings;
}): NodeHypaV2Request {
  const { chats, currentTokens, maxContextTokens, room, char, db } = options;
  return {
    mode: "v2",
    chats,
    currentTokens,
    maxContextTokens,
    room: { id: room.id, hypaV2Data: room.hypaV2Data },
    character: { id: char.chaId, name: char.name, type: char.type },
    config: {
      maxResponse: db.maxResponse,
      hypaAllocatedTokens: db.hypaAllocatedTokens,
      hypaChunkSize: db.hypaChunkSize,
      hypaModel: db.hypaModel,
      supaModelType: db.supaModelType,
      supaMemoryPrompt: db.supaMemoryPrompt,
      supaMemoryKey: db.supaMemoryKey,
      customEmbedding: {
        url: db.hypaCustomSettings?.url ?? "",
        key: db.hypaCustomSettings?.key ?? "",
        model: db.hypaCustomSettings?.model ?? "",
      },
      voyageApiKey: db.voyageApiKey,
    },
  };
}

function createV2State(options: V2RunOptions): V2MemoryState {
  return {
    chats: options.chats,
    // Subtract maxResponse from currentTokens to fix the token calculation issue.
    // This is not a fundamental solution but rather a temporary fix.
    // It is designed to minimize impact on other code.
    tokens: options.currentTokens - options.db.maxResponse,
    data: loadV2Data(options.room.hypaV2Data, options.chats),
    idx: 0,
    chatTokenCounts: [],
    options,
  };
}

function applyStartIndex(state: V2MemoryState): void {
  if (state.data.mainChunks.length === 0) return;
  const lastMainChunk =
    state.data.mainChunks[state.data.mainChunks.length - 1];
  const lastChatIndex = state.chats.findIndex(
    (chat) => chat.memo === lastMainChunk.lastChatMemo,
  );
  if (lastChatIndex === -1) return;

  state.idx = lastChatIndex + 1;

  // Subtract tokens of summarized chats
  let summarizedTokens = 0;
  for (let i = 0; i <= lastChatIndex; i++) {
    summarizedTokens += state.chatTokenCounts[i] ?? 0;
  }
  state.tokens -= summarizedTokens;
}

function logSummaryBatchStart(
  state: V2MemoryState,
  startIdx: number,
  chunkSize: number,
): void {
  console.log(
    "[HypaV2] Starting summarization iteration:",
    "\nCurrent Tokens (before):",
    state.tokens,
    "\nMax Context Tokens:",
    state.options.maxContextTokens,
    "\nStartIdx:",
    startIdx,
    "\nchunkSize:",
    chunkSize,
  );
}

function logChatEvaluation(
  state: V2MemoryState,
  chat: OpenAIChat,
  chatTokens: number,
  halfDataTokens: number,
): void {
  const chunkSize = state.options.db.hypaChunkSize;
  console.log(
    "[HypaV2] Evaluating chat for summarization:",
    "\nIndex:",
    state.idx,
    "\nRole:",
    chat.role,
    "\nContent:",
    chat.content,
    "\nchatTokens:",
    chatTokens,
    "\nhalfDataTokens so far:",
    halfDataTokens,
    "\nWould adding this exceed chunkSize?",
    halfDataTokens + chatTokens > chunkSize,
  );
}

function collectSummaryBatch(state: V2MemoryState): SummaryBatch {
  const halfData: OpenAIChat[] = [];
  let halfDataTokens = 0;
  const startIdx = state.idx;
  const chunkSize = state.options.db.hypaChunkSize;

  logSummaryBatchStart(state, startIdx, chunkSize);

  // Accumulate chats to summarize; keep the last two chats from summarizing
  // (else, the roles will be fucked up)
  while (
    halfDataTokens < chunkSize &&
    state.idx < state.chats.length - 4
  ) {
    const chat = state.chats[state.idx];
    const chatTokens = state.chatTokenCounts[state.idx];

    logChatEvaluation(state, chat, chatTokens, halfDataTokens);

    // Skip index 0 ([Start a new chat])
    if (state.idx === 0) {
      console.log("[HypaV2] Skipping index 0");
      state.idx++;
      continue;
    }

    // Skip if the content of this chat is empty
    if (!chat.content.trim()) {
      console.log(`[HypaV2] Skipping empty content of index ${state.idx}`);
      state.idx++;
      continue;
    }

    // Can't add this chat without going over chunkSize: break out, and
    // summarize what we have so far.
    if (halfDataTokens + chatTokens > chunkSize) {
      break;
    }

    // Add this chat to the halfData batch
    halfData.push(chat);
    halfDataTokens += chatTokens;
    state.idx++;
  }

  const endIdx = state.idx - 1;
  console.log(
    "[HypaV2] Summarization batch chosen with this:",
    "\nStartIdx:",
    startIdx,
    "\nEndIdx:",
    endIdx,
    "\nNumber of chats in halfData:",
    halfData.length,
    "\nTotal tokens in halfData:",
    halfDataTokens,
    "\nChats selected:",
    halfData.map((h) => ({ role: h.role, content: h.content })),
  );

  return { chats: halfData, tokens: halfDataTokens };
}

function summarizeBatchError(state: V2MemoryState): MemoryResult {
  // Case 1: Can't summarize the last 4 chats
  if (state.idx >= state.chats.length - 4) {
    return {
      currentTokens: state.tokens,
      chats: state.chats,
      error: `[HypaV2] Input tokens (${state.tokens}) exceeds max context size (${state.options.maxContextTokens}), but can't summarize last 4 messages. Please increase max context size to at least ${state.tokens}.`,
    };
  }

  // Case 2: Chat too large for chunk size
  const chatTokens = state.chatTokenCounts[state.idx];
  return {
    currentTokens: state.tokens,
    chats: state.chats,
    error: `[HypaV2] Message tokens (${chatTokens}) exceeds chunk size (${state.options.db.hypaChunkSize}). Please increase chunk size to at least ${chatTokens}.`,
  };
}

async function summarizeBatch(
  state: V2MemoryState,
  batch: SummaryBatch,
): Promise<{ text: string; tokens: number } | null> {
  const stringlizedChat = batch.chats
    .map((e) => `${e.role}: ${e.content}`)
    .join("\n");

  // Summarize the accumulated chunk
  const summaryData = await summary(stringlizedChat, state.options.context);

  if (!summaryData.success) {
    console.log("Summarization failed:", summaryData.data);
    return null;
  }

  const summaryDataToken = await state.options.tokenizer.tokenizeChat({
    role: "system",
    content: summaryData.data,
  });

  console.log(
    "[HypaV2] Summarization success:",
    "\nSummary Data:",
    summaryData.data,
    "\nSummary Token Count:",
    summaryDataToken,
  );

  return { text: summaryData.data, tokens: summaryDataToken };
}

function applySummaryToData(
  state: V2MemoryState,
  batch: SummaryBatch,
  summaryText: string,
): void {
  // Update lastMainChunkID and create a new mainChunk
  state.data.lastMainChunkID++;
  const newMainChunkId = state.data.lastMainChunkID;

  const chatMemos = new Set<string | null>();
  for (const chat of batch.chats) {
    if (chat.memo !== undefined) chatMemos.add(chat.memo);
  }
  const lastChat = batch.chats[batch.chats.length - 1];
  const lastChatMemo = lastChat.memo ?? "";

  state.data.mainChunks.push({
    id: newMainChunkId,
    text: summaryText,
    chatMemos: chatMemos,
    lastChatMemo: lastChatMemo,
  });

  // Split the summary into chunks
  const splitted = summaryText
    .split("\n\n")
    .map((e) => e.trim())
    .filter((e) => e.length > 0);

  state.data.chunks.push(
    ...splitted.map((e) => ({
      mainChunkID: newMainChunkId,
      text: e,
    })),
  );

  console.log(
    "[HypaV2] Chunks added:",
    splitted,
    "\nUpdated mainChunks count:",
    state.data.mainChunks.length,
    "\nUpdated chunks count:",
    state.data.chunks.length,
  );
}

/**
 * Runs the summarization token-reduction loop; returns an error result when
 * the loop cannot continue, or null when it finished successfully.
 * 요약 토큰 감소 루프를 실행하며, 계속할 수 없으면 오류 결과를,
 * 성공적으로 끝났으면 null을 반환함.
 */
async function runSummarizationLoop(
  state: V2MemoryState,
): Promise<MemoryResult | null> {
  // Error handling for failed summarization
  let summarizationFailures = 0;
  const maxSummarizationFailures = 3;

  // Token management loop (If current token usage exceeds allowed amount)
  while (state.tokens > state.options.maxContextTokens) {
    const batch = collectSummaryBatch(state);

    // If no chats were added, break to avoid infinite loop
    if (batch.chats.length === 0) {
      return summarizeBatchError(state);
    }

    const summarized = await summarizeBatch(state, batch);
    if (summarized === null) {
      summarizationFailures++;
      if (summarizationFailures >= maxSummarizationFailures) {
        console.error(
          "[HypaV2] Summarization failed multiple times. Aborting...",
        );
        return {
          currentTokens: state.tokens,
          chats: state.chats,
          error:
            "[HypaV2] Summarization failed multiple times. Aborting to prevent infinite loop.",
        };
      }
      // If summarization fails, try again in next iteration
      continue;
    }

    summarizationFailures = 0; // Reset on success

    applySummaryToData(state, batch, summarized.text);

    state.tokens -= batch.tokens;
    console.log(
      "[HypaV2] tokens after summarization deduction:",
      state.tokens,
    );
  }

  return null;
}

/**
 * Builds the main memory prompt from main chunks within half the allocation.
 * 할당의 절반 이내에 메인 청크로부터 메인 메모리 프롬프트를 생성함.
 */
async function buildMemoryPrompt(state: V2MemoryState): Promise<{
  mainPrompt: string;
  mainPromptTokens: number;
}> {
  let mainPrompt = "";
  let mainPromptTokens = 0;
  const allocatedTokens = state.options.db.hypaAllocatedTokens;
  for (const chunk of state.data.mainChunks) {
    const chunkTokens = await state.options.tokenizer.tokenizeChat({
      role: "system",
      content: chunk.text,
    });
    if (mainPromptTokens + chunkTokens > allocatedTokens / 2) break;
    mainPrompt += `\n\n${chunk.text}`;
    mainPromptTokens += chunkTokens;
  }

  return { mainPrompt, mainPromptTokens };
}

async function scoreRecentChats(
  processor: HypaProcesser,
  chats: OpenAIChat[],
): Promise<{ [key: string]: number }> {
  const scoredResults: { [key: string]: number } = {};
  for (let i = 0; i < 3; i++) {
    // Should parameterize this, fixed length 3 is a magic number without explanation
    const chatIndex = chats.length - i - 1;
    if (chatIndex < 0) break;
    const pop = chats[chatIndex];
    const searched = await processor.similaritySearchScored(
      `${SEARCH_QUERY_PREFIX}${pop.content}`,
    );
    for (const result of searched) {
      const score = result[1] / (i + 1);
      scoredResults[result[0]] = (scoredResults[result[0]] || 0) + score;
    }
  }

  return scoredResults;
}

async function collectChunkResults(
  scoredArray: [string, number][],
  state: V2MemoryState,
  mainPromptTokens: number,
): Promise<string> {
  const allocatedTokens = state.options.db.hypaAllocatedTokens;
  const prefixLength = DOCUMENT_PREFIX.length;
  let chunkResultPrompts = "";
  let chunkResultTokens = 0;
  while (
    allocatedTokens - mainPromptTokens - chunkResultTokens > 0 &&
    scoredArray.length > 0
  ) {
    const entry = scoredArray.shift();
    if (!entry) break;
    const [text] = entry;
    const content = text.substring(prefixLength);
    const tokenized = await state.options.tokenizer.tokenizeChat({
      role: "system",
      content: content,
    });
    if (tokenized > allocatedTokens - mainPromptTokens - chunkResultTokens) {
      break;
    }
    chunkResultPrompts += content + "\n\n";
    chunkResultTokens += tokenized;
  }

  return chunkResultPrompts;
}

/**
 * Adds retrieval chunks to the processor and scores the recent chats.
 * 검색 청크를 프로세서에 추가하고 최근 채팅에 대한 점수를 계산함.
 */
async function retrieveChunkPrompts(
  state: V2MemoryState,
  mainPromptTokens: number,
): Promise<string> {
  const { room, char } = state.options;
  const processor = new HypaProcesser(
    state.options.db.hypaModel,
    undefined,
    room.id ? `hypav2:${char.chaId}:${room.id}` : undefined,
  );
  processor.oaikey = state.options.db.supaMemoryKey;

  const retrievalTexts = state.data.chunks
    .filter((v) => v.text.trim().length > 0)
    .map((v) => DOCUMENT_PREFIX + v.text.trim());

  // Add chunks to processor for similarity search. Node deployments can keep
  // the full retrieval vectors server-side and load only missing embeddings.
  if (!(await processor.prepareServerTextIndex(retrievalTexts))) {
    await processor.addText(retrievalTexts);
  }

  const scoredResults = await scoreRecentChats(processor, state.chats);
  const scoredArray = Object.entries(scoredResults).sort(
    (a, b) => b[1] - a[1],
  );

  return await collectChunkResults(scoredArray, state, mainPromptTokens);
}

/**
 * Assembles the final chat list with the memory prompt prepended.
 * 메모리 프롬프트를 앞에 붙인 최종 채팅 목록을 조립함.
 */
async function assembleFinalResult(
  state: V2MemoryState,
  mainPrompt: string,
  chunkResultPrompts: string,
  lastTwoChats: OpenAIChat[],
): Promise<MemoryResult> {
  const { db, tokenizer, chats } = state.options;
  const fullResult = `<Past Events Summary>${mainPrompt}</Past Events Summary>\n<Past Events Details>${chunkResultPrompts}</Past Events Details>`;
  const fullResultTokens = await tokenizer.tokenizeChat({
    role: "system",
    content: fullResult,
  });
  state.tokens += fullResultTokens;

  // Filter out summarized chats and prepend the memory prompt
  const unsummarizedChats: OpenAIChat[] = [
    {
      role: "system",
      content: fullResult,
      memo: "supaMemory",
    },
    ...chats.slice(state.idx), // Use the idx to slice out the summarized chats
  ];

  // Remove this later, as this is already done by the index
  for (const chat of lastTwoChats) {
    if (!unsummarizedChats.find((c) => c.memo === chat.memo)) {
      unsummarizedChats.push(chat);
    }
  }

  state.tokens -= db.hypaAllocatedTokens; // Virtually added memory tokens got removed. Bad way, but had no choice.

  console.log(
    "[HypaV2] Model being used: ",
    db.hypaModel,
    db.supaModelType,
    "\nCurrent session tokens: ",
    state.tokens,
    "\nAll chats, including memory system prompt: ",
    unsummarizedChats,
    "\nMemory data, with all the chunks: ",
    state.data,
  );

  return {
    currentTokens: state.tokens,
    chats: unsummarizedChats,
    memory: toSerializableHypaV2Data(state.data),
  };
}

export async function hypaMemoryV2(
  ...args: HypaMemoryV2Args
): Promise<MemoryResult> {
  const [chats, currentTokens, maxContextTokens, room, char, tokenizer, context = {}] = args;
  const db = await loadV2Db();
  const nodeResult = await tryRunNodeHypaV2Memory(
    buildNodeHypaRequest({ chats, currentTokens, maxContextTokens, room, char, db }),
    tokenizer,
    context,
  );
  if (nodeResult.handled) return nodeResult.result;

  const state = createV2State({
    chats,
    currentTokens,
    maxContextTokens,
    room,
    char,
    tokenizer,
    context,
    db,
  });

  // Clean invalid HypaV2 data
  cleanInvalidChunks(state.chats, state.data);

  // HypaV2 never mutates the source chat history. Keep one batched token-count
  // snapshot and reuse it across summarized-prefix and chunk-selection loops.
  state.chatTokenCounts = await tokenizer.tokenizeChatsDetailed(chats);

  state.tokens += db.hypaAllocatedTokens; // WARNING: VIRTUAL VALUE. This token is NOT real. This is a placeholder appended to calculate the maximum amount of HypaV2 memory retrieved data.
  const lastTwoChats = chats.slice(-2);

  // Find the index to start summarizing from
  applyStartIndex(state);

  const loopResult = await runSummarizationLoop(state);
  if (loopResult) return loopResult;

  // Construct the mainPrompt from mainChunks
  const prompt = await buildMemoryPrompt(state);

  // Fetch additional memory from chunks
  const chunkResultPrompts = await retrieveChunkPrompts(
    state,
    prompt.mainPromptTokens,
  );

  return await assembleFinalResult(
    state,
    prompt.mainPrompt,
    chunkResultPrompts,
    lastTwoChats,
  );
}