import { z } from "zod";
import {
  hypaMemoListSchema,
  type HypaAction,
  type HypaChatMessage,
  type HypaConfig,
  type HypaExecutionContext,
  type HypaRunResult,
  type HypaStartRequest,
  type HypaTokenizerMessage,
  type HypaV3Settings,
} from "./types.ts";
import { summarizeV3 } from "./summarize.ts";
import { tokenize } from "./tokenize.ts";
import { isSubset } from "./legacyFlow.ts";
import { selectV3Memory } from "./v3Selection.ts";
import type { V3SelectionResult } from "./v3Selection.ts";

const v3SummarySchema = z.strictObject({
  text: z.string().default(""),
  chatMemos: hypaMemoListSchema,
  isImportant: z.boolean().default(false),
  categoryId: z.string().optional(),
  tags: z.array(z.string()).optional(),
});

/** One v3 summary record. v3 요약 레코드 하나. */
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

const v3DataSchema = z.strictObject({
  summaries: z.array(v3SummarySchema).default([]),
  categories: z
    .array(z.strictObject({ id: z.string(), name: z.string() }))
    .optional(),
  lastSelectedSummaries: z.array(z.number()).optional(),
  metrics: v3MetricsSchema.optional(),
  modalSettings: v3ModalSettingsSchema.optional(),
});

/** Normalized v3 memory payload. 정규화된 v3 메모리 페이로드. */
export type V3Data = z.infer<typeof v3DataSchema>;

/** Reservation strategy applied before summarization. 요약 전에 적용되는 예약 전략. */
type ReserveKind = "full" | "empty" | "none";

/** Parameters for the reservation plan. 예약 계획의 매개변수 묶음. */
interface ReserveParams {
  experimental: boolean;
  summariesCount: number;
  currentTokens: number;
  maxContextTokens: number;
  memoryTokens: number;
  emptyTokens: number;
}

/** Reservation plan result. 예약 계획 결과. */
interface ReservePlan {
  availableMemoryTokens: number;
  reserveKind: ReserveKind;
  currentTokens: number;
}

/** Mutable state threaded through the v3 run. v3 실행 전체에 스레드되는 가변 상태. */
export interface V3RunState {
  request: HypaStartRequest;
  context: HypaExecutionContext;
  chats: HypaChatMessage[];
  chatTokenCounts: number[];
  config: HypaConfig;
  settings: HypaV3Settings;
  data: V3Data;
  experimental: boolean;
  summarizationMode: boolean;
  currentTokens: number;
  startIdx: number;
  maxContextTokens: number;
  targetTokens: number;
  emptyMemory: string;
  emptyTokens: number;
  memoryTokens: number;
  availableMemoryTokens: number;
  reserveKind: ReserveKind;
}

/** Outcome of the query-count guard. 쿼리 수 가드의 결과. */
type V3GuardOutcome =
  | { outcome: "proceed" }
  | { outcome: "break" }
  | { outcome: "error"; error: string };

/** Result of one experimental batch scan. 실험적 배치 스캔 한 회수의 결과. */
interface V3BatchScan {
  chats: HypaChatMessage[];
  tokens: number;
  index: number;
}

/** Normalizes the untrusted v3 room payload. 신뢰할 수 없는 v3 방 페이로드를 정규화하는 함수. */
export function normalizeV3Data(raw: unknown): V3Data {
  if (raw === undefined || raw === null) return { summaries: [] };
  const parsed = v3DataSchema.safeParse(raw);
  if (!parsed.success) {
    throw new TypeError("hypaV3Data is invalid");
  }
  return parsed.data;
}

/** Checks whether one chat is eligible for summarization. 한 채팅이 요약 대상인지 확인하는 함수. */
function isSummarizableChat(
  chat: HypaChatMessage,
  settings: HypaV3Settings,
): boolean {
  return (
    chat.name !== "example_user" &&
    chat.name !== "example_assistant" &&
    chat.memo !== "NewChatExample" &&
    chat.memo !== "NewChat" &&
    Boolean(chat.content.trim()) &&
    !(settings.doNotSummarizeUserMessage && chat.role === "user")
  );
}

/** Checks the minimum query-chat guard. 최소 쿼리 채팅 가드를 확인하는 함수. */
function checkV3QueryGuard(state: V3RunState): V3GuardOutcome {
  if (state.chats.length - state.startIdx > state.settings.queryChatCount) {
    return { outcome: "proceed" };
  }
  if (state.currentTokens <= state.maxContextTokens) {
    return { outcome: "break" };
  }
  return {
    outcome: "error",
    error: `[HypaV3] Cannot summarize further: input token count (${state.currentTokens}) exceeds max context size (${state.maxContextTokens}), but minimum ${state.settings.queryChatCount} messages required.`,
  };
}

/** Scans one experimental batch window. 실험적 배치 창 하나를 스캔하는 함수. */
function collectExperimentalBatch(state: V3RunState): V3BatchScan {
  const chats: HypaChatMessage[] = [];
  let tokens = 0;
  let index = state.startIdx;
  while (
    chats.length < state.settings.maxChatsPerSummary &&
    index < state.chats.length - state.settings.queryChatCount
  ) {
    tokens += state.chatTokenCounts[index];
    if (isSummarizableChat(state.chats[index], state.settings)) {
      chats.push(state.chats[index]);
    }
    index += 1;
  }
  return { chats, tokens, index };
}

/** Scans one sequential batch window. 순차 배치 창 하나를 스캔하는 함수. */
function collectSequentialBatch(
  state: V3RunState,
  end: number,
): V3BatchScan {
  const chats: HypaChatMessage[] = [];
  let tokens = 0;
  for (let i = state.startIdx; i < end; i++) {
    tokens += state.chatTokenCounts[i];
    if (isSummarizableChat(state.chats[i], state.settings)) {
      chats.push(state.chats[i]);
    }
  }
  return { chats, tokens, index: end };
}

/** Decides whether a scanned batch should stop the loop. 스캔된 배치가 반복을 중단할지 결정하는 함수. */
function shouldBreakV3Batch(state: V3RunState, tokens: number): boolean {
  return (
    state.currentTokens <= state.maxContextTokens &&
    state.currentTokens - tokens < state.targetTokens
  );
}

/** Summarizes one batch into the v3 summaries. 한 배치를 v3 요약으로 요약하는 제너레이터. */
async function* summarizeV3Batch(
  state: V3RunState,
  batch: HypaChatMessage[],
): AsyncGenerator<HypaAction, string | null, unknown> {
  await Promise.resolve();
  try {
    const text = yield* summarizeV3(batch, state.settings);
    state.data.summaries.push({
      text,
      chatMemos: batch.map((chat) => chat.memo),
      isImportant: false,
      tags: [],
    });
    return null;
  } catch (error) {
    return `[HypaV3] Summarization failed: ${error}`;
  }
}

/** Collects experimental batches first, then summarizes them. 실험 배치를 먼저 모은 뒤 요약하는 제너레이터. */
async function* summarizeV3Experimental(
  state: V3RunState,
): AsyncGenerator<HypaAction, string | null, unknown> {
  await Promise.resolve();
  const batches: HypaChatMessage[][] = [];
  while (state.summarizationMode) {
    if (state.currentTokens <= state.targetTokens) break;
    const guard = checkV3QueryGuard(state);
    if (guard.outcome === "error") return guard.error;
    if (guard.outcome === "break") break;
    const scan = collectExperimentalBatch(state);
    if (shouldBreakV3Batch(state, scan.tokens)) break;
    if (scan.chats.length) batches.push(scan.chats);
    state.currentTokens -= scan.tokens;
    state.startIdx = scan.index;
  }
  return yield* summarizeV3BatchList(state, batches);
}

/** Summarizes a list of collected batches. 모은 배치 목록을 요약하는 제너레이터. */
async function* summarizeV3BatchList(
  state: V3RunState,
  batches: HypaChatMessage[][],
): AsyncGenerator<HypaAction, string | null, unknown> {
  await Promise.resolve();
  for (const batch of batches) {
    const error = yield* summarizeV3Batch(state, batch);
    if (error !== null) return error;
  }
  return null;
}

/** Summarizes each sequential batch inline. 각 순차 배치를 바로 요약하는 제너레이터. */
async function* summarizeV3Sequential(
  state: V3RunState,
): AsyncGenerator<HypaAction, string | null, unknown> {
  await Promise.resolve();
  while (state.summarizationMode) {
    if (state.currentTokens <= state.targetTokens) break;
    const guard = checkV3QueryGuard(state);
    if (guard.outcome === "error") return guard.error;
    if (guard.outcome === "break") break;
    const end = Math.min(
      state.startIdx + state.settings.maxChatsPerSummary,
      state.chats.length - state.settings.queryChatCount,
    );
    const scan = collectSequentialBatch(state, end);
    if (shouldBreakV3Batch(state, scan.tokens)) break;
    const error = yield* summarizeV3BatchIfPresent(state, scan.chats);
    if (error !== null) return error;
    state.currentTokens -= scan.tokens;
    state.startIdx = end;
  }
  return null;
}

/** Summarizes one batch when it is not empty. 배치가 비어 있지 않을 때만 요약하는 제너레이터. */
async function* summarizeV3BatchIfPresent(
  state: V3RunState,
  batch: HypaChatMessage[],
): AsyncGenerator<HypaAction, string | null, unknown> {
  await Promise.resolve();
  if (batch.length === 0) return null;
  return yield* summarizeV3Batch(state, batch);
}

/** Runs batch summarization in the configured mode. 설정된 모드로 배치 요약을 실행하는 함수. */
function summarizeV3Batches(
  state: V3RunState,
): AsyncGenerator<HypaAction, string | null, unknown> {
  if (state.experimental) return summarizeV3Experimental(state);
  return summarizeV3Sequential(state);
}

/** Computes the memory reservation plan. 메모리 예약 계획을 계산하는 함수. */
function computeReserve(params: ReserveParams): ReservePlan {
  const {
    experimental,
    summariesCount,
    currentTokens,
    maxContextTokens,
    memoryTokens,
    emptyTokens,
  } = params;
  if (experimental) {
    const reserve = summariesCount > 0 || currentTokens > maxContextTokens;
    if (reserve) {
      return {
        availableMemoryTokens: memoryTokens - emptyTokens,
        reserveKind: "full",
        currentTokens: currentTokens + memoryTokens,
      };
    }
    return {
      availableMemoryTokens: 0,
      reserveKind: "none",
      currentTokens,
    };
  }
  const reserveEmpty =
    summariesCount === 0 && currentTokens + emptyTokens <= maxContextTokens;
  if (reserveEmpty) {
    return {
      availableMemoryTokens: 0,
      reserveKind: "empty",
      currentTokens: currentTokens + emptyTokens,
    };
  }
  return {
    availableMemoryTokens: memoryTokens - emptyTokens,
    reserveKind: "full",
    currentTokens: currentTokens + memoryTokens,
  };
}

/** Drops summaries whose chat memos disappeared. 채팅 메모리가 사라진 요약을 제거하는 함수. */
function pruneOrphanedSummaries(data: V3Data, chats: HypaChatMessage[]): void {
  const memos = new Set(chats.map((chat) => chat.memo));
  data.summaries = data.summaries.filter((summary) =>
    isSubset(summary.chatMemos, memos),
  );
}

/** Advances the scan start past the last summarized chat. 마지막 요약 채팅 이후로 스캔 시작점을 이동하는 함수. */
function advanceStartIdx(
  data: V3Data,
  chats: HypaChatMessage[],
  chatTokenCounts: number[],
  currentTokens: number,
): { startIdx: number; currentTokens: number } {
  const lastSummary = data.summaries.at(-1);
  if (!lastSummary) return { startIdx: 0, currentTokens };
  const lastMemo = lastSummary.chatMemos.at(-1);
  const lastIndex = chats.findIndex((chat) => chat.memo === lastMemo);
  if (lastIndex < 0) return { startIdx: 0, currentTokens };
  return {
    startIdx: lastIndex + 1,
    currentTokens:
      currentTokens -
      chatTokenCounts
        .slice(0, lastIndex + 1)
        .reduce((sum, value) => sum + value, 0),
  };
}

/** Maps summaries to their indexes in the data. 요약을 데이터 내 인덱스로 변환하는 함수. */
function summaryIndexes(
  summaries: V3Summary[],
  data: V3Data,
): number[] {
  return summaries.map((summary) => data.summaries.indexOf(summary));
}

/** Builds the mutable v3 run state. 가변 v3 실행 상태를 만드는 함수. */
function createV3RunState(params: {
  request: HypaStartRequest;
  context: HypaExecutionContext;
  chats: HypaChatMessage[];
  chatTokenCounts: number[];
  data: V3Data;
  experimental: boolean;
  startIdx: number;
  startTokens: number;
  maxContextTokens: number;
  emptyTokens: number;
  memoryTokens: number;
}): V3RunState {
  const {
    request,
    context,
    chats,
    chatTokenCounts,
    data,
    experimental,
    startIdx,
    startTokens,
    maxContextTokens,
    emptyTokens,
    memoryTokens,
  } = params;
  const settings = request.config.v3Settings;
  const reserve = computeReserve({
    experimental,
    summariesCount: data.summaries.length,
    currentTokens: startTokens,
    maxContextTokens,
    memoryTokens,
    emptyTokens,
  });
  return {
    request,
    context,
    chats,
    chatTokenCounts,
    config: request.config,
    settings,
    data,
    experimental,
    summarizationMode: reserve.currentTokens > maxContextTokens,
    currentTokens: reserve.currentTokens,
    startIdx,
    maxContextTokens,
    targetTokens: maxContextTokens * (1 - settings.extraSummarizationRatio),
    emptyMemory: V3_EMPTY_MEMORY,
    emptyTokens,
    memoryTokens,
    availableMemoryTokens: reserve.availableMemoryTokens,
    reserveKind: reserve.reserveKind,
  };
}

/** Builds a v3 error result. v3 오류 결과를 만드는 함수. */
function v3ErrorResult(
  state: V3RunState,
  chats: HypaChatMessage[],
  error: string,
  data: V3Data,
): HypaRunResult {
  return { currentTokens: state.currentTokens, chats, error, memory: data };
}

/** Finalizes the v3 run after memory tokenization. 메모리 토크나이징 후 v3 실행을 마무리하는 함수. */
function finalizeV3Run(params: {
  state: V3RunState;
  selection: V3SelectionResult;
  data: V3Data;
  maxContextTokens: number;
  realMemoryTokens: number;
}): HypaRunResult {
  const { state, selection, data, maxContextTokens, realMemoryTokens } =
    params;
  let finalTokens = state.currentTokens;
  if (state.reserveKind === "full") finalTokens -= state.memoryTokens;
  else if (state.reserveKind === "empty") finalTokens -= state.emptyTokens;
  finalTokens += realMemoryTokens;
  if (finalTokens > maxContextTokens) {
    throw new Error(
      `Unexpected error: input token count (${finalTokens}) exceeds max context size (${maxContextTokens})`,
    );
  }
  data.metrics = {
    lastImportantSummaries: summaryIndexes(
      selection.important.filter((summary) =>
        selection.selected.includes(summary),
      ),
      data,
    ),
    lastRecentSummaries: summaryIndexes(selection.recentSelected, data),
    lastSimilarSummaries: summaryIndexes(selection.similarSelected, data),
    lastRandomSummaries: summaryIndexes(selection.randomSelected, data),
  };
  return {
    currentTokens: finalTokens,
    chats: [
      { role: "system", content: selection.memoryText, memo: "supaMemory" },
      ...state.chats.slice(state.startIdx),
    ],
    memory: data,
  };
}

/** Constant for the empty past-events memory. 빈 과거 사건 메모리 상수. */
const V3_EMPTY_MEMORY = "<Past Events Summary>\n\n</Past Events Summary>";

/** Prepared v3 data with an optional ratio error. 비율 오류를 포함한 준비된 v3 데이터. */
interface PreparedV3Data {
  data: V3Data;
  error: string | null;
}

/** Validates ratios and prepares the v3 data. 비율을 검증하고 v3 데이터를 준비하는 함수. */
function prepareV3Data(
  settings: HypaV3Settings,
  chats: HypaChatMessage[],
  request: HypaStartRequest,
): PreparedV3Data {
  const data = normalizeV3Data(request.room.hypaV3Data);
  if (settings.recentMemoryRatio + settings.similarMemoryRatio > 1) {
    return {
      data,
      error:
        "[HypaV3] The sum of Recent Memory Ratio and Similar Memory Ratio is greater than 1.",
    };
  }
  if (!settings.preserveOrphanedMemory) pruneOrphanedSummaries(data, chats);
  return { data, error: null };
}

/** Builds chats for the empty-summaries outcome. 빈 요약 결과에 대한 채팅을 만드는 함수. */
function v3EmptyResultChats(
  state: V3RunState,
  chats: HypaChatMessage[],
): HypaChatMessage[] {
  if (state.experimental) return chats.slice(state.startIdx);
  return [
    { role: "system", content: V3_EMPTY_MEMORY, memo: "supaMemory" },
    ...chats.slice(state.startIdx),
  ];
}

/** Runs the v3 memory strategy. v3 메모리 전략을 실행하는 제너레이터. */
export async function* runV3(
  request: HypaStartRequest,
  context: HypaExecutionContext,
): AsyncGenerator<HypaAction, HypaRunResult, unknown> {
  await Promise.resolve();
  const chats = request.chats.map((chat) => ({ ...chat }));
  const settings = request.config.v3Settings;
  const currentTokens = request.currentTokens - request.config.maxResponse;
  const maxContextTokens = request.maxContextTokens;
  const prepared = prepareV3Data(settings, chats, request);
  if (prepared.error !== null) {
    return { currentTokens, chats, error: prepared.error };
  }
  const data = prepared.data;
  const chatTokenCounts = yield* tokenize(chats);
  const advanced = advanceStartIdx(data, chats, chatTokenCounts, currentTokens);
  const [emptyTokens = 0] = yield* tokenize([
    { role: "system", content: V3_EMPTY_MEMORY },
  ]);
  const state = createV3RunState({
    request, context, chats, chatTokenCounts, data,
    experimental: settings.useExperimentalImpl,
    startIdx: advanced.startIdx, startTokens: advanced.currentTokens,
    maxContextTokens, emptyTokens,
    memoryTokens: Math.floor(maxContextTokens * settings.memoryTokensRatio),
  });
  const batchError = yield* summarizeV3Batches(state);
  if (batchError !== null) return v3ErrorResult(state, chats, batchError, data);
  if (data.summaries.length === 0) {
    return {
      currentTokens: state.currentTokens,
      chats: v3EmptyResultChats(state, chats),
      memory: data,
    };
  }
  const summaryCounts = yield* tokenize(
    data.summaries.map(
      (summary): HypaTokenizerMessage => ({
        role: "system",
        content: `${summary.text}\n\n`,
      }),
    ),
  );
  const selection = yield* selectV3Memory(state, summaryCounts);
  if (selection.error !== null) {
    return v3ErrorResult(state, chats, selection.error, data);
  }
  const [realMemoryTokens = 0] = yield* tokenize([
    { role: "system", content: selection.memoryText },
  ]);
  return finalizeV3Run({
    state,
    selection,
    data,
    maxContextTokens,
    realMemoryTokens,
  });
}
