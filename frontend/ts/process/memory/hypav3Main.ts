import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { groupChat } from "@risuai/protocol/domain/database.ts";
import type { ChatFields as Chat } from "@risuai/protocol/domain/chat.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { toBoundaryError } from "@risuai/protocol/boundaries/error.ts";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import type { ChatTokenizer } from "src/ts/tokenizer/tokenizer";
import type { HypaModel } from "@risuai/protocol/domain/hypaModel.ts";
import type { HypaV3Settings } from "@risuai/protocol/domain/hypav3Preset.ts";
import type {
  HypaV3Data,
  Summary,
  SummaryChunk,
} from "../../../../shared/protocol/domain/hypaV3Data.ts";
import type { HypaGenerationContext } from "./nodeHypaMemory";
import { HypaProcesserEx } from "./hypaProcesserEx";
import {
  appendSummary,
  childToParentRRF,
  getCurrentHypaV3Preset,
  logPrefix,
  memoryPromptTag,
  prepareHypaV3,
  readPresetFields,
  shouldSkipSummarizableChat,
  simpleCC,
  splitBySeparator,
  summarize,
  toSerializableHypaV3Data,
  wrapWithXml,
  type HypaV3FlowOptions,
  type HypaV3Result,
} from "./hypav3Shared";
import {
  buildSummaryTokenMap,
  finalizeMemorySelection,
  logExitingFunction,
  selectSummariesCore,
  selectSimilarSummaries,
  similaritySearchError,
  type MemorySelectionContext,
  type SelectionOutcome,
  type SimilarSelectionOutcome,
} from "./hypav3Selection";

interface MainDb {
  hypaModel?: HypaModel;
  supaMemoryKey?: string;
}

interface MainLoopState {
  chats: OpenAIChat[];
  chatTokenCounts: number[];
  data: HypaV3Data;
  settings: HypaV3Settings;
  context: HypaGenerationContext;
  maxContextTokens: number;
  tokens: number;
  startIdx: number;
}

interface MainReservation {
  tokens: number;
  availableMemoryTokens: number;
  emptyMemoryTokens: number;
  memoryTokens: number;
  shouldReserveEmpty: boolean;
  summarizationMode: boolean;
}

interface MainSetup {
  db: MainDb;
  settings: HypaV3Settings;
  maxResponse: number;
  errorResult: HypaV3Result | null;
}

interface MainSelectionRun {
  flow: HypaV3FlowOptions;
  db: MainDb;
  settings: HypaV3Settings;
  data: HypaV3Data;
  chats: OpenAIChat[];
  tokenizer: ChatTokenizer;
  tokens: number;
  startIdx: number;
  availableMemoryTokens: number;
  emptyMemoryTokens: number;
  memoryTokens: number;
  shouldReserveEmpty: boolean;
}

function mainErrorResult(state: MainLoopState, error: string): HypaV3Result {
  return {
    currentTokens: state.tokens,
    chats: state.chats,
    error,
    memory: toSerializableHypaV3Data(state.data),
  };
}

function collectMainBatch(state: MainLoopState): {
  chats: OpenAIChat[];
  tokens: number;
  endIdx: number;
} {
  const toSummarize: OpenAIChat[] = [];
  const endIdx = Math.min(
    state.startIdx + state.settings.maxChatsPerSummary,
    state.chats.length - state.settings.queryChatCount,
  );
  let toSummarizeTokens = 0;

  console.log(
    logPrefix,
    "Evaluating summarization batch:",
    "\nCurrent Tokens:",
    state.tokens,
    "\nMax Context Tokens:",
    state.maxContextTokens,
    "\nStart Index:",
    state.startIdx,
    "\nEnd Index:",
    endIdx,
    "\nChat Count:",
    endIdx - state.startIdx,
    "\nMax Chats Per Summary:",
    state.settings.maxChatsPerSummary,
  );

  for (let i = state.startIdx; i < endIdx; i++) {
    const chat = state.chats[i];
    const chatTokens = state.chatTokenCounts[i];

    console.log(
      logPrefix,
      "Evaluating chat:",
      "\nIndex:",
      i,
      "\nRole:",
      chat.role,
      "\nContent:",
      "\n" + chat.content,
      "\nTokens:",
      chatTokens,
    );

    toSummarizeTokens += chatTokens;

    if (shouldSkipSummarizableChat(chat, state.settings, i)) continue;

    toSummarize.push(chat);
  }

  return { chats: toSummarize, tokens: toSummarizeTokens, endIdx };
}

function mainCannotSummarize(state: MainLoopState): boolean {
  return (
    state.chats.length - state.startIdx <= state.settings.queryChatCount
  );
}

function shouldStopMainSummarization(
  state: MainLoopState,
  batchTokens: number,
  targetTokens: number,
): boolean {
  return (
    state.tokens <= state.maxContextTokens &&
    state.tokens - batchTokens < targetTokens
  );
}

/**
 * Attempts one summarization batch, appending the summary on success and
 * reporting the error result on failure.
 * 요약 배치를 한 번 시도하며, 성공하면 요약을 추가하고 실패하면 오류
 * 결과를 보고함.
 */
async function attemptMainSummarization(
  state: MainLoopState,
  batch: { chats: OpenAIChat[] },
): Promise<HypaV3Result | null> {
  console.log(
    logPrefix,
    "Attempting summarization:",
    "\nTarget:",
    batch.chats,
  );

  try {
    const summarizeResult = await summarize(
      batch.chats,
      false,
      state.context,
    );
    appendSummary(state.data, batch.chats, summarizeResult);
    return null;
  } catch (error) {
    console.log(logPrefix, "Summarization failed:", `\n${String(error)}`);

    return mainErrorResult(
      state,
      `${logPrefix} Summarization failed: ${String(error)}`,
    );
  }
}

type MainLoopExit =
  | { kind: "stop" }
  | { kind: "error"; result: HypaV3Result }
  | { kind: "continue" };

/**
 * Checks the early-exit conditions of the standard summarization loop.
 * 표준 요약 루프의 조기 종료 조건을 확인함.
 */
function checkMainLoopExit(
  state: MainLoopState,
  targetTokens: number,
): MainLoopExit {
  if (state.tokens <= targetTokens) return { kind: "stop" };

  if (mainCannotSummarize(state)) {
    if (state.tokens <= state.maxContextTokens) return { kind: "stop" };
    return {
      kind: "error",
      result: mainErrorResult(
        state,
        `${logPrefix} Cannot summarize further: input token count (${state.tokens}) exceeds max context size (${state.maxContextTokens}), but minimum ${state.settings.queryChatCount} messages required.`,
      ),
    };
  }

  return { kind: "continue" };
}

function logMainStopping(
  state: MainLoopState,
  batchTokens: number,
  targetTokens: number,
): void {
  console.log(
    logPrefix,
    "Stopping summarization:",
    `\ncurrentTokens(${state.tokens}) - toSummarizeTokens(${batchTokens}) < targetTokens(${targetTokens})`,
  );
}

/**
 * Runs one iteration of the standard summarization loop.
 * 표준 요약 루프의 한 반복을 실행함.
 */
async function runMainIteration(
  state: MainLoopState,
  targetTokens: number,
): Promise<MainLoopExit> {
  const exit = checkMainLoopExit(state, targetTokens);
  if (exit.kind !== "continue") return exit;

  const batch = collectMainBatch(state);

  // Stop summarization if further reduction would go below target tokens (unless we're over max tokens)
  if (shouldStopMainSummarization(state, batch.tokens, targetTokens)) {
    logMainStopping(state, batch.tokens, targetTokens);
    return { kind: "stop" };
  }

  // Attempt summarization
  if (batch.chats.length > 0) {
    const errorResult = await attemptMainSummarization(state, batch);
    if (errorResult) return { kind: "error", result: errorResult };
  }

  state.tokens -= batch.tokens;
  state.startIdx = batch.endIdx;
  return { kind: "continue" };
}

/**
 * Runs the sequential summarization loop of the standard HypaV3 flow,
 * appending summaries until the token target is met.
 * 표준 HypaV3 흐름의 순차 요약 루프를 실행하여 토큰 목표를 달성할 때까지
 * 요약을 추가함.
 */
async function runMainSummarizationLoop(
  state: MainLoopState,
): Promise<HypaV3Result | null> {
  const targetTokens =
    state.maxContextTokens * (1 - state.settings.extraSummarizationRatio);
  const summarizationMode = state.tokens > state.maxContextTokens;

  while (summarizationMode) {
    const outcome = await runMainIteration(state, targetTokens);
    if (outcome.kind !== "continue") {
      if (outcome.kind === "stop") break;
      return outcome.result;
    }
  }

  return null;
}

function logMainSummarizationPhase(options: {
  tokens: number;
  maxContextTokens: number;
  availableMemoryTokens: number;
  summarizationMode: boolean;
}): void {
  console.log(
    logPrefix,
    `${options.summarizationMode ? "Completed" : "Skipped"} summarization phase:`,
    "\nCurrent Tokens:",
    options.tokens,
    "\nMax Context Tokens:",
    options.maxContextTokens,
    "\nAvailable Memory Tokens:",
    options.availableMemoryTokens,
  );
}

/**
 * Reserves memory tokens for the standard flow and reports the adjusted
 * token budget.
 * 표준 흐름의 메모리 토큰을 예약하고 조정된 토큰 예산을 보고함.
 */
async function reserveMainMemoryTokens(options: {
  hasSummaries: boolean;
  tokens: number;
  maxContextTokens: number;
  settings: HypaV3Settings;
  tokenizer: ChatTokenizer;
}): Promise<MainReservation> {
  const emptyMemoryTokens = await options.tokenizer.tokenizeChat({
    role: "system",
    content: wrapWithXml(memoryPromptTag, ""),
  });
  const memoryTokens = Math.floor(
    options.maxContextTokens * options.settings.memoryTokensRatio,
  );
  const shouldReserveEmptyMemoryTokens =
    !options.hasSummaries &&
    options.tokens + emptyMemoryTokens <= options.maxContextTokens;
  const availableMemoryTokens = shouldReserveEmptyMemoryTokens
    ? 0
    : memoryTokens - emptyMemoryTokens;
  let tokens = options.tokens;

  if (shouldReserveEmptyMemoryTokens) {
    tokens += emptyMemoryTokens;
    console.log(
      logPrefix,
      "Reserved empty memory tokens:",
      emptyMemoryTokens,
    );
  } else {
    tokens += memoryTokens;
    console.log(logPrefix, "Reserved max memory tokens:", memoryTokens);
  }

  return {
    tokens,
    availableMemoryTokens,
    emptyMemoryTokens,
    memoryTokens,
    shouldReserveEmpty: shouldReserveEmptyMemoryTokens,
    summarizationMode: tokens > options.maxContextTokens,
  };
}

async function loadMainSetup(
  options: HypaV3FlowOptions,
): Promise<MainSetup> {
  const sql = await getSqlStorage();
  const [db, preset] = await Promise.all([
    sql.setting.getMany(["hypaModel", "supaMemoryKey"]),
    readPresetFields(["maxResponse"], sql),
  ]);
  const settings = (await getCurrentHypaV3Preset()).settings;

  // Validate settings
  if (settings.recentMemoryRatio + settings.similarMemoryRatio > 1) {
    return {
      db,
      settings,
      maxResponse: preset?.maxResponse ?? 500,
      errorResult: {
        currentTokens: options.currentTokens,
        chats: options.chats,
        error: `${logPrefix} The sum of Recent Memory Ratio and Similar Memory Ratio is greater than 1.`,
      },
    };
  }

  return {
    db,
    settings,
    maxResponse: preset?.maxResponse ?? 500,
    errorResult: null,
  };
}

function buildMainSummaryChunks(
  unusedSummaries: Summary[],
  settings: HypaV3Settings,
): SummaryChunk[] {
  const summaryChunks: SummaryChunk[] = [];

  for (const summary of unusedSummaries) {
    const splitted = splitBySeparator(
      summary.text,
      settings.summaryChunkSeparator,
    ).filter((e) => e.trim().length > 0);

    for (const chunk of splitted) {
      summaryChunks.push({ text: chunk.trim(), summary });
    }
  }

  return summaryChunks;
}

/**
 * Summarizes recent chats for similarity correction, pushing the result onto
 * the query list.
 * 유사도 보정을 위해 최근 채팅을 요약하여 쿼리 목록에 추가함.
 */
async function appendSimilarityCorrectionSummary(
  queries: string[],
  recentChats: OpenAIChat[],
  options: {
    context: MemorySelectionContext;
    generationContext: HypaGenerationContext;
    chats: OpenAIChat[];
    tokens: number;
  },
): Promise<
  { ok: true } | { ok: false; outcome: SimilarSelectionOutcome }
> {
  // Raw + Summarized recent chat search
  // Summarizing is meaningful when there are more than 2 recent chats
  console.log(
    logPrefix,
    "Attempting summarization for similarity search:",
    "\nTarget:",
    recentChats,
  );

  try {
    const summarizeResult = await summarize(
      recentChats,
      false,
      options.generationContext,
    );

    queries.push(summarizeResult);
    return { ok: true };
  } catch (error) {
    console.log(logPrefix, "Summarization failed:", `\n${String(error)}`);

    return {
      ok: false,
      outcome: {
        selected: [],
        errorResult: similaritySearchError(
          options.tokens,
          toBoundaryError(error),
          options.context,
          options.chats,
        ),
      },
    };
  }
}

async function rankMainSimilarSummaries(options: {
  processor: HypaProcesserEx;
  queries: string[];
  context: MemorySelectionContext;
  budget: { reserved: number; consumed: number };
}): Promise<Summary[]> {
  const scoredLists: [SummaryChunk, number][][] = [];

  for (const query of options.queries) {
    const scoredChunks = await options.processor.similaritySearchScoredEx(
      query,
    );

    scoredLists.push(scoredChunks);
  }

  const rankedChunks = simpleCC<SummaryChunk>(
    scoredLists,
    (listIndex, totalLists) => {
      return (listIndex + 1) / ((totalLists * (totalLists + 1)) / 2);
    },
  );

  const rankedSummaries = childToParentRRF<SummaryChunk, Summary>(
    rankedChunks,
    (chunk) => chunk.summary,
  );

  const selected = selectSimilarSummaries(
    rankedSummaries,
    options.context,
    options.budget,
  );
  options.context.selectedSummaries.push(...selected);

  return selected;
}

async function selectSimilarMain(options: {
  context: MemorySelectionContext;
  generationContext: HypaGenerationContext;
  char: character | groupChat;
  room: Chat;
  chats: OpenAIChat[];
  settings: HypaV3Settings;
  tokens: number;
  db: MainDb;
  budget: { reserved: number; consumed: number };
}): Promise<SimilarSelectionOutcome> {
  const { context, chats, settings, tokens, budget } = options;

  // Target only summaries that haven't been selected yet
  const unusedSummaries = context.data.summaries.filter(
    (e) => !context.selectedSummaries.includes(e),
  );

  // Dynamically generate summary chunks
  const summaryChunks = buildMainSummaryChunks(unusedSummaries, settings);

  // Initialize embedding processor
  const processor = new HypaProcesserEx(
    options.db.hypaModel ?? "openai3small",
    undefined,
    `hypav3:${options.char.chaId}:${options.room.id}`,
  );
  processor.oaikey = options.db.supaMemoryKey ?? "";

  // Add summaryChunks to processor for similarity search
  try {
    await processor.addSummaryChunks(summaryChunks);
  } catch (error) {
    return {
      selected: [],
      errorResult: similaritySearchError(tokens, toBoundaryError(error), context, chats),
    };
  }

  const recentChats = chats
    .slice(-settings.queryChatCount)
    .filter((chat) => chat.content.trim().length > 0);

  if (recentChats.length === 0) return { selected: [], errorResult: null };

  // Raw recent chat search
  const queries = recentChats.map((chat) => chat.content);

  if (settings.enableSimilarityCorrection && recentChats.length > 1) {
    const summarized = await appendSimilarityCorrectionSummary(
      queries,
      recentChats,
      options,
    );
    if (!summarized.ok) return summarized.outcome;
  }

  try {
    const selected = await rankMainSimilarSummaries({
      processor,
      queries,
      context,
      budget,
    });

    return { selected, errorResult: null };
  } catch (error) {
    return {
      selected: [],
      errorResult: similaritySearchError(tokens, toBoundaryError(error), context, chats),
    };
  }
}

function buildMainEmptyResult(
  chats: OpenAIChat[],
  data: HypaV3Data,
  startIdx: number,
  tokens: number,
): HypaV3Result {
  // Generate final memory prompt
  const memory = wrapWithXml(memoryPromptTag, "");

  const newChats: OpenAIChat[] = [
    {
      role: "system",
      content: memory,
      memo: "supaMemory",
    },
    ...chats.slice(startIdx),
  ];

  logExitingFunction(tokens, newChats, data);

  return {
    currentTokens: tokens,
    chats: newChats,
    memory: toSerializableHypaV3Data(data),
  };
}

/**
 * Runs the memory selection pipeline and finalizes the standard HypaV3
 * result.
 * 메모리 선택 파이프라인을 실행하고 표준 HypaV3 결과를 확정함.
 */
async function runMainSelection(options: MainSelectionRun): Promise<HypaV3Result> {
  const summaryTokenMap = await buildSummaryTokenMap(
    options.data,
    options.tokenizer,
  );
  const selectionContext: MemorySelectionContext = {
    data: options.data,
    settings: options.settings,
    summaryTokenMap,
    selectedSummaries: [],
    availableMemoryTokens: options.availableMemoryTokens,
  };
  const selection: SelectionOutcome = await selectSummariesCore({
    selectionContext,
    selectSimilar: (budget) =>
      selectSimilarMain({
        context: selectionContext,
        generationContext: options.flow.context,
        char: options.flow.char,
        room: options.flow.room,
        chats: options.chats,
        settings: options.settings,
        tokens: options.tokens,
        db: options.db,
        budget,
      }),
  });
  if (selection.errorResult) return selection.errorResult;

  return await finalizeMemorySelection(
    selectionContext,
    selection.selectedImportantSummaries,
    {
      chats: options.chats,
      startIdx: options.startIdx,
      tokens: options.tokens,
      maxContextTokens: options.flow.maxContextTokens,
      releasedTokens: options.shouldReserveEmpty
        ? options.emptyMemoryTokens
        : options.memoryTokens,
      tokenizer: options.tokenizer,
      selectedRecentSummaries: selection.recent.selected,
      selectedSimilarSummaries: selection.selectedSimilarSummaries,
      selectedRandomSummaries: selection.selectedRandomSummaries,
    },
  );
}

export async function hypaMemoryV3Main(
  options: HypaV3FlowOptions,
): Promise<HypaV3Result> {
  const { chats, tokenizer } = options;
  const setup = await loadMainSetup(options);
  if (setup.errorResult) return setup.errorResult;
  const { db, settings, maxResponse } = setup;

  // Initial token correction
  const prepared = await prepareHypaV3({
    chats,
    tokens: options.currentTokens - maxResponse,
    settings,
    room: options.room,
    tokenizer,
  });

  // Reserve memory tokens
  const reservation = await reserveMainMemoryTokens({
    hasSummaries: prepared.data.summaries.length > 0,
    tokens: prepared.tokens,
    maxContextTokens: options.maxContextTokens,
    settings,
    tokenizer,
  });

  // If summarization is needed
  const loopState: MainLoopState = {
    chats, chatTokenCounts: prepared.chatTokenCounts, data: prepared.data,
    settings, context: options.context,
    maxContextTokens: options.maxContextTokens,
    tokens: reservation.tokens, startIdx: prepared.startIdx,
  };
  const loopResult = await runMainSummarizationLoop(loopState);
  if (loopResult) return loopResult;

  logMainSummarizationPhase({
    tokens: loopState.tokens,
    maxContextTokens: options.maxContextTokens,
    availableMemoryTokens: reservation.availableMemoryTokens,
    summarizationMode: reservation.summarizationMode,
  });

  // Early return if no summaries
  if (prepared.data.summaries.length === 0) {
    return buildMainEmptyResult(
      chats,
      prepared.data,
      loopState.startIdx,
      loopState.tokens,
    );
  }

  return await runMainSelection({
    flow: options,
    db,
    settings,
    data: prepared.data,
    chats,
    tokenizer,
    tokens: loopState.tokens,
    startIdx: loopState.startIdx,
    availableMemoryTokens: reservation.availableMemoryTokens,
    emptyMemoryTokens: reservation.emptyMemoryTokens,
    memoryTokens: reservation.memoryTokens,
    shouldReserveEmpty: reservation.shouldReserveEmpty,
  });
}