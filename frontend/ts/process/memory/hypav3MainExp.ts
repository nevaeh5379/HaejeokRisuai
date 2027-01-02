import type { groupChat } from "@risuai/protocol/domain/database.ts";
import type { ChatFields as Chat } from "@risuai/protocol/domain/chat.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { toBoundaryError } from "@risuai/protocol/boundaries/error.ts";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import type { ChatTokenizer } from "src/ts/tokenizer/tokenizer";
import type { HypaV3Settings } from "@risuai/protocol/domain/hypav3Preset.ts";
import type {
  HypaV3Data,
  Summary,
} from "../../../../shared/protocol/domain/hypaV3Data.ts";
import type { HypaGenerationContext } from "./nodeHypaMemory";
import { hypaV3ProgressStore } from "src/ts/core/stores.svelte";
import { TaskRateLimiter } from "./taskRateLimiter";
import {
  type EmbeddingResult,
  type EmbeddingText,
  HypaProcessorV2,
} from "./hypamemoryv2";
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

interface ExpBatchState {
  chats: OpenAIChat[];
  chatTokenCounts: number[];
  data: HypaV3Data;
  settings: HypaV3Settings;
  maxContextTokens: number;
  targetTokens: number;
  tokens: number;
  startIdx: number;
}

interface ExpReservation {
  tokens: number;
  availableMemoryTokens: number;
  memoryTokens: number;
  shouldReserve: boolean;
  summarizationMode: boolean;
}

interface ExpSelectionRun {
  flow: HypaV3FlowOptions;
  settings: HypaV3Settings;
  data: HypaV3Data;
  chats: OpenAIChat[];
  tokenizer: ChatTokenizer;
  tokens: number;
  startIdx: number;
  availableMemoryTokens: number;
  memoryTokens: number;
  shouldReserve: boolean;
}

type ExpBatchCollection =
  | { kind: "batches"; batches: OpenAIChat[][] }
  | { kind: "error"; result: HypaV3Result };

function collectExpBatch(state: ExpBatchState): {
  chats: OpenAIChat[];
  tokens: number;
  nextIdx: number;
} {
  const toSummarize: OpenAIChat[] = [];
  let toSummarizeTokens = 0;
  let currentIndex = state.startIdx;

  console.log(
    logPrefix,
    "Evaluating summarization batch:",
    "\nCurrent Tokens:",
    state.tokens,
    "\nMax Context Tokens:",
    state.maxContextTokens,
    "\nStart Index:",
    state.startIdx,
    "\nMax Chats Per Summary:",
    state.settings.maxChatsPerSummary,
  );

  while (
    toSummarize.length < state.settings.maxChatsPerSummary &&
    currentIndex < state.chats.length - state.settings.queryChatCount
  ) {
    const chat = state.chats[currentIndex];
    const chatTokens = state.chatTokenCounts[currentIndex];

    console.log(
      logPrefix,
      "Evaluating chat:",
      "\nIndex:",
      currentIndex,
      "\nRole:",
      chat.role,
      "\nContent:",
      "\n" + chat.content,
      "\nTokens:",
      chatTokens,
    );

    toSummarizeTokens += chatTokens;

    if (!shouldSkipSummarizableChat(chat, state.settings, currentIndex)) {
      toSummarize.push(chat);
    }

    currentIndex++;
  }

  return {
    chats: toSummarize,
    tokens: toSummarizeTokens,
    nextIdx: currentIndex,
  };
}

function expCannotSummarize(state: ExpBatchState): boolean {
  return (
    state.chats.length - state.startIdx <= state.settings.queryChatCount
  );
}

function shouldStopExpSummarization(
  state: ExpBatchState,
  batchTokens: number,
): boolean {
  return (
    state.tokens <= state.maxContextTokens &&
    state.tokens - batchTokens < state.targetTokens
  );
}

/**
 * Collects summarization batches for the experimental flow until the token
 * target is met, reporting when further summarization is impossible.
 * 토큰 목표에 도달할 때까지 실험적 흐름의 요약 배치를 수집하며, 더 이상
 * 요약할 수 없으면 보고함.
 */
function collectExpSummarizationBatches(
  state: ExpBatchState,
): ExpBatchCollection {
  const toSummarizeArray: OpenAIChat[][] = [];
  const summarizationMode = state.tokens > state.maxContextTokens;

  while (summarizationMode) {
    if (state.tokens <= state.targetTokens) break;

    if (expCannotSummarize(state)) {
      if (state.tokens <= state.maxContextTokens) break;
      return {
        kind: "error",
        result: {
          currentTokens: state.tokens,
          chats: state.chats,
          error: `${logPrefix} Cannot summarize further: input token count (${state.tokens}) exceeds max context size (${state.maxContextTokens}), but minimum ${state.settings.queryChatCount} messages required.`,
          memory: toSerializableHypaV3Data(state.data),
        },
      };
    }

    const batch = collectExpBatch(state);

    // Stop summarization if further reduction would go below target tokens (unless we're over max tokens)
    if (shouldStopExpSummarization(state, batch.tokens)) {
      console.log(
        logPrefix,
        "Stopping summarization:",
        `\ncurrentTokens(${state.tokens}) - toSummarizeTokens(${batch.tokens}) < targetTokens(${state.targetTokens})`,
      );
      break;
    }

    // Collect summarization batch
    if (batch.chats.length > 0) {
      console.log(
        logPrefix,
        "Collecting summarization batch:",
        "\nTarget:",
        batch.chats,
      );

      toSummarizeArray.push(batch.chats.slice());
    }

    state.tokens -= batch.tokens;
    state.startIdx = batch.nextIdx;
  }

  return { kind: "batches", batches: toSummarizeArray };
}

/**
 * Runs all collected summarization batches through the rate limiter and
 * appends successful summaries to the data.
 * 수집된 모든 요약 배치를 레이트 리미터로 실행하고 성공한 요약을 데이터에
 * 추가함.
 */
async function runExpSummarization(
  state: ExpBatchState,
  batches: OpenAIChat[][],
  context: HypaGenerationContext,
): Promise<HypaV3Result | null> {
  if (batches.length === 0) return null;

  const rateLimiter = new TaskRateLimiter({
    tasksPerMinute: state.settings.summarizationRequestsPerMinute,
    maxConcurrentTasks: state.settings.summarizationMaxConcurrent,
  });

  rateLimiter.taskQueueChangeCallback = (queuedCount) => {
    hypaV3ProgressStore.set({
      open: true,
      miniMsg: `${queuedCount}`,
      msg: `${logPrefix} Summarizing...`,
      subMsg: `${queuedCount} queued`,
    });
  };

  const summarizationTasks = batches.map(
    (item) => () => summarize(item, false, context),
  );

  // Start of performance measurement: summarize
  console.log(
    logPrefix,
    `Starting ${batches.length} summarization.`,
  );
  const summarizeStartTime = performance.now();

  const batchResult =
    await rateLimiter.executeBatch<string>(summarizationTasks);

  const summarizeEndTime = performance.now();
  console.debug(
    `${logPrefix} summarization completed in ${
      summarizeEndTime - summarizeStartTime
    }ms`,
  );
  // End of performance measurement: summarize

  hypaV3ProgressStore.set({
    open: false,
    miniMsg: "",
    msg: "",
    subMsg: "",
  });

  // Note:
  // We can't save some successful summaries to the DB temporarily
  // because don't know the actual summarization model name.
  // It is possible that the user can change the summarization model.
  for (let i = 0; i < batchResult.results.length; i++) {
    const result = batchResult.results[i];

    // Push consecutive successes
    if (!result.success || !result.data) {
      const errorMessage = !result.success
        ? result.error
        : "Empty summary returned";

      console.log(logPrefix, "Summarization failed:", `\n${errorMessage}`);

      return {
        currentTokens: state.tokens,
        chats: state.chats,
        error: `${logPrefix} Summarization failed: ${errorMessage}`,
        memory: toSerializableHypaV3Data(state.data),
      };
    }

    appendSummary(state.data, batches[i], result.data);
  }

  return null;
}

function logExpSummarizationPhase(options: {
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
 * Reserves memory tokens for the experimental flow.
 * 실험적 흐름의 메모리 토큰을 예약함.
 */
async function reserveExpMemoryTokens(options: {
  hasSummaries: boolean;
  tokens: number;
  maxContextTokens: number;
  settings: HypaV3Settings;
  tokenizer: ChatTokenizer;
}): Promise<ExpReservation> {
  const emptyMemoryTokens = await options.tokenizer.tokenizeChat({
    role: "system",
    content: wrapWithXml(memoryPromptTag, ""),
  });
  const memoryTokens = Math.floor(
    options.maxContextTokens * options.settings.memoryTokensRatio,
  );
  const shouldReserveMemoryTokens =
    options.hasSummaries || options.tokens > options.maxContextTokens;
  const availableMemoryTokens = shouldReserveMemoryTokens
    ? memoryTokens - emptyMemoryTokens
    : 0;
  let tokens = options.tokens;

  if (shouldReserveMemoryTokens) {
    tokens += memoryTokens;
    console.log(logPrefix, "Reserved memory tokens:", memoryTokens);
  }

  return {
    tokens,
    availableMemoryTokens,
    memoryTokens,
    shouldReserve: shouldReserveMemoryTokens,
    summarizationMode: tokens > options.maxContextTokens,
  };
}

function buildExpEmptyResult(
  chats: OpenAIChat[],
  data: HypaV3Data,
  startIdx: number,
  tokens: number,
): HypaV3Result {
  const newChats: OpenAIChat[] = chats.slice(startIdx);

  logExitingFunction(tokens, newChats, data);

  return {
    currentTokens: tokens,
    chats: newChats,
    memory: toSerializableHypaV3Data(data),
  };
}

function buildExpEbdTexts(
  unusedSummaries: Summary[],
  settings: HypaV3Settings,
): EmbeddingText<Summary>[] {
  return unusedSummaries.flatMap((summary, summaryIndex) => {
    const splitted = splitBySeparator(
      summary.text,
      settings.summaryChunkSeparator,
    ).filter((e) => e.trim().length > 0);

    return splitted.map((chunk, chunkIndex) => ({
      id: `${summaryIndex}-${chunkIndex}`,
      content: chunk.trim(),
      metadata: summary,
    }));
  });
}

/**
 * Builds weighted sub-query groups from the recent non-empty chats.
 * 최근의 비어 있지 않은 채팅으로부터 가중치가 부여된 하위 쿼리 그룹을
 * 생성함.
 */
function buildExpQueries(
  chats: OpenAIChat[],
  settings: HypaV3Settings,
): {
  queries: { content: string; weight: number }[];
  recentChatCount: number;
} {
  const recentChats = chats
    .slice(-settings.queryChatCount)
    .filter((chat) => chat.content.trim().length > 0);

  const queries = recentChats
    .map((chat, index) => {
      const subQueries = chat.content
        .split("\n\n")
        .filter((e) => e.trim().length > 0);
      const weight =
        (index + 1) /
        ((recentChats.length * (recentChats.length + 1)) / 2) /
        subQueries.length;

      return subQueries.map((content) => ({
        content,
        weight,
      }));
    })
    .flat();

  return { queries, recentChatCount: recentChats.length };
}

/**
 * Adds embedding texts to the experimental processor with progress reporting.
 * 진행 상황 보고와 함께 실험적 프로세서에 임베딩 텍스트를 추가함.
 */
async function addExpTexts(
  processor: HypaProcessorV2<Summary>,
  ebdTexts: EmbeddingText<Summary>[],
): Promise<{ ok: true } | { ok: false; error: Error }> {
  try {
    // Start of performance measurement: addTexts
    console.log(
      `${logPrefix} Starting addTexts with ${ebdTexts.length} chunks`,
    );
    const addStartTime = performance.now();

    // Add EmbeddingTexts to processor for similarity search
    await processor.addTexts(ebdTexts);

    const addEndTime = performance.now();
    console.debug(
      `${logPrefix} addTexts completed in ${addEndTime - addStartTime}ms`,
    );
    // End of performance measurement: addTexts
    return { ok: true };
  } catch (error) {
    return { ok: false, error: toBoundaryError(error) };
  } finally {
    hypaV3ProgressStore.set({
      open: false,
      miniMsg: "",
      msg: "",
      subMsg: "",
    });
  }
}

async function runExpSearch(options: {
  processor: HypaProcessorV2<Summary>;
  queries: { content: string; weight: number }[];
  recentChatCount: number;
  context: MemorySelectionContext;
  budget: { reserved: number; consumed: number };
}): Promise<Summary[]> {
  // Start of performance measurement: similarity search
  console.log(
    `${logPrefix} Starting similarity search with ${options.recentChatCount} queries`,
  );
  const searchStartTime = performance.now();

  const batchScoredResults =
    await options.processor.similaritySearchScoredBatch(
      options.queries.map((query) => query.content),
    );

  const searchEndTime = performance.now();
  console.debug(
    `${logPrefix} Similarity search completed in ${
      searchEndTime - searchStartTime
    }ms`,
  );
  // End of performance measurement: similarity search

  const scoredChunks = simpleCC<EmbeddingResult<Summary>>(
    batchScoredResults,
    (listIndex) => options.queries[listIndex].weight,
  );
  const rankedChunks: (EmbeddingResult<Summary> & { metadata: Summary })[] =
    [];
  for (const chunk of scoredChunks) {
    const metadata = chunk.metadata;
    if (metadata !== undefined) {
      rankedChunks.push({ ...chunk, metadata });
    }
  }

  const rankedSummaries = childToParentRRF<
    EmbeddingResult<Summary> & { metadata: Summary },
    Summary
  >(rankedChunks, (chunk) => chunk.metadata);

  const selected = selectSimilarSummaries(
    rankedSummaries,
    options.context,
    options.budget,
  );
  options.context.selectedSummaries.push(...selected);

  return selected;
}

function buildExpProcessor(
  char: character | groupChat,
  room: Chat,
  settings: HypaV3Settings,
): HypaProcessorV2<Summary> {
  return new HypaProcessorV2<Summary>({
    serverIndexId: `hypav3-exp:${char.chaId}:${room.id}`,
    rateLimiter: new TaskRateLimiter({
      tasksPerMinute: settings.embeddingRequestsPerMinute,
      maxConcurrentTasks: settings.embeddingMaxConcurrent,
    }),
  });
}

async function selectSimilarExp(options: {
  context: MemorySelectionContext;
  char: character | groupChat;
  room: Chat;
  chats: OpenAIChat[];
  settings: HypaV3Settings;
  tokens: number;
  budget: { reserved: number; consumed: number };
}): Promise<SimilarSelectionOutcome> {
  const { context, chats, settings, tokens, budget } = options;

  // Target only summaries that haven't been selected yet
  const unusedSummaries = context.data.summaries.filter(
    (e) => !context.selectedSummaries.includes(e),
  );

  // Dynamically generate embedding texts
  const ebdTexts = buildExpEbdTexts(unusedSummaries, settings);

  // Initialize embedding processor
  const processor = buildExpProcessor(options.char, options.room, settings);

  processor.progressCallback = (queuedCount) => {
    hypaV3ProgressStore.set({
      open: true,
      miniMsg: `${queuedCount}`,
      msg: `${logPrefix} Similarity searching...`,
      subMsg: `${queuedCount} queued`,
    });
  };

  const added = await addExpTexts(processor, ebdTexts);
  if (!added.ok) {
    return {
      selected: [],
      errorResult: similaritySearchError(
        tokens,
        added.error,
        context,
        chats,
      ),
    };
  }

  const { queries, recentChatCount } = buildExpQueries(chats, settings);

  if (queries.length === 0) return { selected: [], errorResult: null };

  try {
    const selected = await runExpSearch({
      processor,
      queries,
      recentChatCount,
      context,
      budget,
    });

    return { selected, errorResult: null };
  } catch (error) {
    return {
      selected: [],
      errorResult: similaritySearchError(tokens, toBoundaryError(error), context, chats),
    };
  } finally {
    hypaV3ProgressStore.set({
      open: false,
      miniMsg: "",
      msg: "",
      subMsg: "",
    });
  }
}

/**
 * Runs the memory selection pipeline and finalizes the experimental HypaV3
 * result.
 * 메모리 선택 파이프라인을 실행하고 실험적 HypaV3 결과를 확정함.
 */
async function runExpSelection(
  options: ExpSelectionRun,
): Promise<HypaV3Result> {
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
      selectSimilarExp({
        context: selectionContext,
        char: options.flow.char,
        room: options.flow.room,
        chats: options.chats,
        settings: options.settings,
        tokens: options.tokens,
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
      releasedTokens: options.shouldReserve ? options.memoryTokens : 0,
      tokenizer: options.tokenizer,
      selectedRecentSummaries: selection.recent.selected,
      selectedSimilarSummaries: selection.selectedSimilarSummaries,
      selectedRandomSummaries: selection.selectedRandomSummaries,
    },
  );
}

export async function hypaMemoryV3MainExp(
  options: HypaV3FlowOptions,
): Promise<HypaV3Result> {
  const { chats, tokenizer } = options;
  const presetFields = await readPresetFields(["maxResponse"]);
  const maxResponse = presetFields?.maxResponse ?? 500;
  const settings = (await getCurrentHypaV3Preset()).settings;

  // Validate settings
  if (settings.recentMemoryRatio + settings.similarMemoryRatio > 1) {
    return {
      currentTokens: options.currentTokens,
      chats,
      error: `${logPrefix} The sum of Recent Memory Ratio and Similar Memory Ratio is greater than 1.`,
    };
  }

  // Initial token correction
  const prepared = await prepareHypaV3({
    chats, tokens: options.currentTokens - maxResponse, settings,
    room: options.room, tokenizer,
  });

  // Reserve memory tokens
  const reservation = await reserveExpMemoryTokens({
    hasSummaries: prepared.data.summaries.length > 0, tokens: prepared.tokens,
    maxContextTokens: options.maxContextTokens, settings, tokenizer,
  });

  // If summarization is needed
  const batchState: ExpBatchState = {
    chats, chatTokenCounts: prepared.chatTokenCounts, data: prepared.data,
    settings,
    maxContextTokens: options.maxContextTokens,
    targetTokens: options.maxContextTokens * (1 - settings.extraSummarizationRatio),
    tokens: reservation.tokens, startIdx: prepared.startIdx,
  };
  const collected = collectExpSummarizationBatches(batchState);
  if (collected.kind === "error") return collected.result;

  const summarizeError = await runExpSummarization(
    batchState,
    collected.batches,
    options.context,
  );
  if (summarizeError) return summarizeError;

  logExpSummarizationPhase({
    tokens: batchState.tokens,
    maxContextTokens: options.maxContextTokens,
    availableMemoryTokens: reservation.availableMemoryTokens,
    summarizationMode: reservation.summarizationMode,
  });

  // Early return if no summaries
  if (prepared.data.summaries.length === 0) {
    return buildExpEmptyResult(
      chats,
      prepared.data,
      batchState.startIdx,
      batchState.tokens,
    );
  }

  return await runExpSelection({
    flow: options, settings, data: prepared.data, chats, tokenizer,
    tokens: batchState.tokens, startIdx: batchState.startIdx,
    availableMemoryTokens: reservation.availableMemoryTokens,
    memoryTokens: reservation.memoryTokens, shouldReserve: reservation.shouldReserve,
  });
}