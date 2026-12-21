import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import type { ChatTokenizer } from "src/ts/tokenizer/tokenizer";
import type { HypaV3Settings } from "@risuai/protocol/domain/hypav3Preset.ts";
import type {
  HypaV3Data,
  Summary,
} from "../../../../shared/protocol/domain/hypaV3Data.ts";
import {
  logPrefix,
  memoryPromptTag,
  summarySeparator,
  toSerializableHypaV3Data,
  wrapWithXml,
  type HypaV3Result,
} from "./hypav3Shared";

export interface SimilarSelectionOutcome {
  selected: Summary[];
  errorResult: HypaV3Result | null;
}

export interface SelectionOutcome {
  errorResult: HypaV3Result | null;
  selectedImportantSummaries: Summary[];
  recent: RecentSelectionOutcome;
  selectedSimilarSummaries: Summary[];
  selectedRandomSummaries: Summary[];
}

interface SimilarCoreOutcome {
  selected: Summary[];
  errorResult: HypaV3Result | null;
  budget: { reserved: number; consumed: number };
}

/**
 * Runs the similar-summary selection step against a shared token budget.
 * 공유 토큰 예산에 대해 유사 요약 선택 단계를 실행합니다.
 */
async function selectCoreSimilarSummaries(options: {
  selectionContext: MemorySelectionContext;
  recent: RecentSelectionOutcome;
  randomMemoryRatio: number;
  selectSimilar: (
    budget: { reserved: number; consumed: number },
  ) => Promise<SimilarSelectionOutcome>;
}): Promise<SimilarCoreOutcome> {
  const settings = options.selectionContext.settings;
  const budget = {
    reserved: Math.floor(
      options.selectionContext.availableMemoryTokens * settings.similarMemoryRatio,
    ),
    consumed: 0,
  };
  const selected: Summary[] = [];

  if (settings.similarMemoryRatio <= 0) {
    return { selected, errorResult: null, budget };
  }

  if (options.randomMemoryRatio <= 0) {
    const unusedRecentTokens = options.recent.reserved - options.recent.consumed;
    budget.reserved += unusedRecentTokens;
    console.log(
      logPrefix,
      "Additional available token space for similar memory:",
      "\nFrom recent:",
      unusedRecentTokens,
    );
  }

  const outcome = await options.selectSimilar(budget);
  if (outcome.errorResult) {
    return { selected, errorResult: outcome.errorResult, budget };
  }
  selected.push(...outcome.selected);

  console.log(
    logPrefix,
    "After similar memory selection:",
    "\nSummary Count:",
    selected.length,
    "\nSummaries:",
    selected,
    "\nReserved Tokens:",
    budget.reserved,
    "\nConsumed Tokens:",
    budget.consumed,
  );

  return { selected, errorResult: null, budget };
}

/**
 * Runs the important/recent/similar/random selection pipeline with a
 * pluggable similar-search step.
 * 플러그인 가능한 유사 검색 단계를 받아 중요/최근/유사/무작위 선택 파이프라인을
 * 실행합니다.
 */
export async function selectSummariesCore(options: {
  selectionContext: MemorySelectionContext;
  selectSimilar: (
    budget: { reserved: number; consumed: number },
  ) => Promise<SimilarSelectionOutcome>;
}): Promise<SelectionOutcome> {
  const { selectionContext } = options;
  const settings = selectionContext.settings;
  const randomMemoryRatio =
    1 - settings.recentMemoryRatio - settings.similarMemoryRatio;

  const selectedImportantSummaries =
    selectImportantSummaries(selectionContext);
  const recent = selectRecentSummaries(selectionContext);
  const similar = await selectCoreSimilarSummaries({
    selectionContext,
    recent,
    randomMemoryRatio,
    selectSimilar: options.selectSimilar,
  });
  if (similar.errorResult) {
    return {
      errorResult: similar.errorResult,
      selectedImportantSummaries,
      recent,
      selectedSimilarSummaries: similar.selected,
      selectedRandomSummaries: [],
    };
  }

  const selectedRandomSummaries = selectRandomSummaries(selectionContext, {
    reservedRecentMemoryTokens: recent.reserved,
    consumedRecentMemoryTokens: recent.consumed,
    reservedSimilarMemoryTokens: similar.budget.reserved,
    consumedSimilarMemoryTokens: similar.budget.consumed,
  });

  return {
    errorResult: null,
    selectedImportantSummaries,
    recent,
    selectedSimilarSummaries: similar.selected,
    selectedRandomSummaries,
  };
}
/**
 * Builds the error result used when a similarity search phase fails.
 * 유사도 검색 단계가 실패했을 때 사용하는 오류 결과를 만듭니다.
 */
export function similaritySearchError(
  tokens: number,
  error: unknown,
  context: MemorySelectionContext,
  chats: OpenAIChat[],
): HypaV3Result {
  return {
    currentTokens: tokens,
    chats,
    error: `${logPrefix} Similarity search failed: ${error}`,
    memory: toSerializableHypaV3Data(context.data),
  };
}

/**
 * Tokenizes each summary and builds a lookup map for selection budgets.
 * 각 요약을 토크나이즈하고 선택 예산용 조회 맵을 만듭니다.
 */
export async function buildSummaryTokenMap(
  data: HypaV3Data,
  tokenizer: ChatTokenizer,
): Promise<Map<Summary, number>> {
  const summaryTokenCounts = await tokenizer.tokenizeChatsDetailed(
    data.summaries.map((summary) => ({
      role: "system",
      content: summary.text + summarySeparator,
    })),
  );

  return new Map(
    data.summaries.map((summary, index) => [
      summary,
      summaryTokenCounts[index] ?? 0,
    ]),
  );
}

export interface MemorySelectionContext {
  data: HypaV3Data;
  settings: HypaV3Settings;
  summaryTokenMap: Map<Summary, number>;
  selectedSummaries: Summary[];
  availableMemoryTokens: number;
}

export interface RecentSelectionOutcome {
  selected: Summary[];
  reserved: number;
  consumed: number;
}

export interface RandomSelectionInput {
  reservedRecentMemoryTokens: number;
  consumedRecentMemoryTokens: number;
  reservedSimilarMemoryTokens: number;
  consumedSimilarMemoryTokens: number;
}

/**
 * Selects important summaries while the available memory budget allows.
 * 사용 가능한 메모리 예산이 허용하는 한 중요한 요약을 선택합니다.
 */
export function selectImportantSummaries(
  context: MemorySelectionContext,
): Summary[] {
  const selectedImportantSummaries: Summary[] = [];

  for (const summary of context.data.summaries) {
    if (!summary.isImportant) continue;
    const summaryTokens = context.summaryTokenMap.get(summary) ?? 0;

    if (summaryTokens > context.availableMemoryTokens) break;

    selectedImportantSummaries.push(summary);

    context.availableMemoryTokens -= summaryTokens;
  }

  context.selectedSummaries.push(...selectedImportantSummaries);

  console.log(
    logPrefix,
    "After important memory selection:",
    "\nSummary Count:",
    selectedImportantSummaries.length,
    "\nSummaries:",
    selectedImportantSummaries,
    "\nAvailable Memory Tokens:",
    context.availableMemoryTokens,
  );

  return selectedImportantSummaries;
}

/**
 * Selects recent summaries from the end until the reserved budget is used.
 * 예약된 예산이 사용할 때까지 최근 요약을 뒤에서부터 선택합니다.
 */
export function selectRecentSummaries(
  context: MemorySelectionContext,
): RecentSelectionOutcome {
  const reservedRecentMemoryTokens = Math.floor(
    context.availableMemoryTokens * context.settings.recentMemoryRatio,
  );
  let consumedRecentMemoryTokens = 0;
  const selectedRecentSummaries: Summary[] = [];

  if (context.settings.recentMemoryRatio > 0) {
    // Target only summaries that haven't been selected yet
    const unusedSummaries = context.data.summaries.filter(
      (e) => !context.selectedSummaries.includes(e),
    );

    // Add one by one from the end
    for (let i = unusedSummaries.length - 1; i >= 0; i--) {
      const summary = unusedSummaries[i];
      const summaryTokens = context.summaryTokenMap.get(summary) ?? 0;

      if (
        summaryTokens + consumedRecentMemoryTokens >
        reservedRecentMemoryTokens
      ) {
        break;
      }

      selectedRecentSummaries.push(summary);
      consumedRecentMemoryTokens += summaryTokens;
    }

    context.selectedSummaries.push(...selectedRecentSummaries);

    console.log(
      logPrefix,
      "After recent memory selection:",
      "\nSummary Count:",
      selectedRecentSummaries.length,
      "\nSummaries:",
      selectedRecentSummaries,
      "\nReserved Tokens:",
      reservedRecentMemoryTokens,
      "\nConsumed Tokens:",
      consumedRecentMemoryTokens,
    );
  }

  return {
    selected: selectedRecentSummaries,
    reserved: reservedRecentMemoryTokens,
    consumed: consumedRecentMemoryTokens,
  };
}

/**
 * Selects random summaries, reusing token space unused by recent/similar
 * selection.
 * 최근/유사 선택에서 사용되지 않은 토큰 공간을 재사용하여 무작위 요약을
 * 선택합니다.
 */
export function selectRandomSummaries(
  context: MemorySelectionContext,
  input: RandomSelectionInput,
): Summary[] {
  const randomMemoryRatio =
    1 -
    context.settings.recentMemoryRatio -
    context.settings.similarMemoryRatio;
  let reservedRandomMemoryTokens = Math.floor(
    context.availableMemoryTokens * randomMemoryRatio,
  );
  let consumedRandomMemoryTokens = 0;
  const selectedRandomSummaries: Summary[] = [];

  if (randomMemoryRatio > 0) {
    // Utilize unused token space from recent and similar selection
    const unusedRecentTokens =
      input.reservedRecentMemoryTokens - input.consumedRecentMemoryTokens;
    const unusedSimilarTokens =
      input.reservedSimilarMemoryTokens - input.consumedSimilarMemoryTokens;

    reservedRandomMemoryTokens += unusedRecentTokens + unusedSimilarTokens;
    console.log(
      logPrefix,
      "Additional available token space for random memory:",
      "\nFrom recent:",
      unusedRecentTokens,
      "\nFrom similar:",
      unusedSimilarTokens,
      "\nTotal added:",
      unusedRecentTokens + unusedSimilarTokens,
    );

    // Target only summaries that haven't been selected yet
    const unusedSummaries = context.data.summaries
      .filter((e) => !context.selectedSummaries.includes(e))
      .sort(() => Math.random() - 0.5); // Random shuffle

    for (const summary of unusedSummaries) {
      const summaryTokens = context.summaryTokenMap.get(summary) ?? 0;

      // Trying to select more random memory
      if (
        summaryTokens + consumedRandomMemoryTokens >
        reservedRandomMemoryTokens
      ) {
        continue;
      }

      selectedRandomSummaries.push(summary);
      consumedRandomMemoryTokens += summaryTokens;
    }

    context.selectedSummaries.push(...selectedRandomSummaries);

    console.log(
      logPrefix,
      "After random memory selection:",
      "\nSummary Count:",
      selectedRandomSummaries.length,
      "\nSummaries:",
      selectedRandomSummaries,
      "\nReserved Tokens:",
      reservedRandomMemoryTokens,
      "\nConsumed Tokens:",
      consumedRandomMemoryTokens,
    );
  }

  return selectedRandomSummaries;
}

/**
 * Selects similar summaries within the reserved budget, in ranked order.
 * 예약된 예산 내에서 순위에 따라 유사 요약을 선택합니다.
 */
export function selectSimilarSummaries(
  rankedSummaries: Summary[],
  context: MemorySelectionContext,
  budget: { reserved: number; consumed: number },
): Summary[] {
  const selectedSimilarSummaries: Summary[] = [];

  while (rankedSummaries.length > 0) {
    const summary = rankedSummaries.shift();
    if (summary === undefined) break;
    const summaryTokens = context.summaryTokenMap.get(summary) ?? 0;

    if (summaryTokens + budget.consumed > budget.reserved) {
      console.log(
        logPrefix,
        "Stopping similar memory selection:",
        `\nconsumedSimilarMemoryTokens(${budget.consumed}) + summaryTokens(${summaryTokens}) > reservedSimilarMemoryTokens(${budget.reserved})`,
      );
      break;
    }

    selectedSimilarSummaries.push(summary);
    budget.consumed += summaryTokens;
  }

  return selectedSimilarSummaries;
}

export interface FinalizeSelectionInput {
  chats: OpenAIChat[];
  startIdx: number;
  tokens: number;
  maxContextTokens: number;
  releasedTokens: number;
  tokenizer: ChatTokenizer;
  selectedRecentSummaries: Summary[];
  selectedSimilarSummaries: Summary[];
  selectedRandomSummaries: Summary[];
}

/**
 * Builds the metrics recording the indices of the last selected summaries.
 * 마지막으로 선택된 요약들의 인덱스를 기록하는 메트릭을 만듭니다.
 */
function buildSelectionMetrics(
  context: MemorySelectionContext,
  selectedImportantSummaries: Summary[],
  input: FinalizeSelectionInput,
): HypaV3Data["metrics"] {
  const indexOf = (sum: Summary) =>
    context.data.summaries.findIndex((candidate) => candidate === sum);

  return {
    lastImportantSummaries: selectedImportantSummaries.map(indexOf),
    lastRecentSummaries: input.selectedRecentSummaries.map(indexOf),
    lastSimilarSummaries: input.selectedSimilarSummaries.map(indexOf),
    lastRandomSummaries: input.selectedRandomSummaries.map(indexOf),
  };
}

/**
 * Logs the exiting-function summary of a completed HypaV3 run.
 * 완료된 HypaV3 실행의 종료 시점 요약을 로그에 남깁니다.
 */
export function logExitingFunction(
  tokens: number,
  newChats: OpenAIChat[],
  data: HypaV3Data,
): void {
  console.log(
    logPrefix,
    "Exiting function:",
    "\nCurrent Tokens:",
    tokens,
    "\nAll chats, including memory prompt:",
    newChats,
    "\nMemory Data:",
    data,
  );
}

/**
 * Sorts the selected summaries, builds the memory prompt, and assembles the
 * final HypaV3 result with metrics.
 * 선택된 요약을 정렬하고 메모리 프롬프트를 만든 뒤 메트릭을 포함한 최종
 * HypaV3 결과를 조립합니다.
 */
export async function finalizeMemorySelection(
  context: MemorySelectionContext,
  selectedImportantSummaries: Summary[],
  input: FinalizeSelectionInput,
): Promise<HypaV3Result> {
  const { data } = context;

  // Sort selected summaries chronologically (by index)
  context.selectedSummaries.sort(
    (a, b) => data.summaries.indexOf(a) - data.summaries.indexOf(b),
  );

  // Generate final memory prompt
  const memory = wrapWithXml(
    memoryPromptTag,
    context.selectedSummaries.map((e) => e.text).join(summarySeparator),
  );
  const realMemoryTokens = await input.tokenizer.tokenizeChat({
    role: "system",
    content: memory,
  });

  // Release reserved memory tokens
  let tokens = input.tokens - input.releasedTokens;

  tokens += realMemoryTokens;

  console.log(
    logPrefix,
    "Final memory selection:",
    "\nSummary Count:",
    context.selectedSummaries.length,
    "\nSummaries:",
    context.selectedSummaries,
    "\nReal Memory Tokens:",
    realMemoryTokens,
    "\nAvailable Memory Tokens:",
    context.availableMemoryTokens,
  );

  if (tokens > input.maxContextTokens) {
    throw new Error(
      `Unexpected error: input token count (${tokens}) exceeds max context size (${input.maxContextTokens})`,
    );
  }

  // Save last selected summaries
  data.metrics = buildSelectionMetrics(
    context,
    selectedImportantSummaries,
    input,
  );

  const newChats: OpenAIChat[] = [
    {
      role: "system",
      content: memory,
      memo: "supaMemory",
    },
    ...input.chats.slice(input.startIdx),
  ];

  logExitingFunction(tokens, newChats, data);

  return {
    currentTokens: tokens,
    chats: newChats,
    memory: toSerializableHypaV3Data(data),
  };
}