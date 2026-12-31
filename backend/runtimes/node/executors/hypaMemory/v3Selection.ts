/**
 * Summary-selection helpers for the v3 memory strategy: budget-aware
 * important/recent/similar/random picking and similarity ranking.
 * v3 메모리 전략의 요약 선택 도우미: 예산 기반 중요·최근·유사·무작위 선택 및 유사도 순위 계산.
 */
import { randomInt } from "node:crypto";
import type { HypaAction, HypaActionReply, HypaChatMessage } from "./types.ts";
import type { V3Data, V3RunState, V3Summary } from "./v3Flow.ts";
import { describeBoundaryError } from "../../boundaries/error.ts";
import { rankDocuments } from "./vectorRanking.ts";
import { summarizeV3 } from "./summarize.ts";

/** Splits text by a plain or regex-like separator. 일반 또는 정규식 유사 구분자로 텍스트를 나누는 함수. */
export function splitBySeparator(text: string, separator: string): string[] {
  try {
    const match = separator.match(/^\/(.+)\/([gimuy]*)$/);
    return text.split(
      match ? new RegExp(match[1], match[2]) : new RegExp(separator),
    );
  } catch {
    return text.split("\n\n");
  }
}

/** Ranks items across weighted lists. 가중치가 적용된 목록들 간에 항목을 순위 매기는 함수. */
export function weightedRank(
  lists: number[][][],
  weightFn: (index: number, total: number) => number,
): number[] {
  const scores = new Map<number, number>();
  lists.forEach((list, listIndex) =>
    list.forEach(([item, score]) =>
      scores.set(
        item,
        (scores.get(item) || 0) + score * weightFn(listIndex, lists.length),
      ),
    ),
  );
  return Array.from(scores.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([item]) => item);
}

/** Maps child ranks to parent ranks with reciprocal rank fusion. 역순위 융합으로 자식 순위를 부모 순위로 매핑하는 함수. */
export function childToParentRRF(
  children: number[],
  parentFor: (child: number) => number,
  k = 60,
): number[] {
  const scores = new Map<number, number>();
  children.forEach((child, index) => {
    const parent = parentFor(child);
    scores.set(parent, (scores.get(parent) || 0) + 1 / (k + index + 1));
  });
  return Array.from(scores.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([parent]) => parent);
}

/** One chunked document built from a summary. 요약에서 만든 청크 문서 하나. */
interface V3Doc {
  text: string;
  summaryIndex: number;
}

/** Prepared query bundle for similarity ranking. 유사도 순위 계산을 위한 준비된 쿼리 묶음. */
interface V3SimilarPrep {
  docs: V3Doc[];
  groups: number[][] | null;
  queryTexts: string[];
  recent: HypaChatMessage[];
}


/** Selected-memory bundle returned by the selection step. 선택 단계가 반환하는 선택 메모리 묶음. */
export interface V3SelectionResult {
  memoryText: string;
  selected: V3Summary[];
  important: V3Summary[];
  recentSelected: V3Summary[];
  similarSelected: V3Summary[];
  randomSelected: V3Summary[];
  error: string | null;
}

/** Similarity ranking result with budget usage. 예산 사용량을 포함한 유사도 순위 결과. */
interface V3SimilarResult {
  ranked: V3Summary[];
  error: string | null;
}


/** Adds candidates within a token budget into the output list. 토큰 예산 내에서 후보를 출력 목록에 추가하는 함수. */
function addWithinBudget(
  candidates: V3Summary[],
  tokenMap: Map<V3Summary, number>,
  budget: number,
  output: V3Summary[],
): number {
  let used = 0;
  for (const item of candidates) {
    const tokens = tokenMap.get(item) || 0;
    if (tokens + used > budget) break;
    output.push(item);
    used += tokens;
  }
  return used;
}


/** Builds chunked documents from unused summaries. 미사용 요약에서 청크 문서를 만드는 함수. */
function buildV3Docs(
  state: V3RunState,
  selected: V3Summary[],
): { docs: V3Doc[]; groups: number[][] | null } | null {
  const unused = state.data.summaries
    .map((summary, index) => ({ summary, index }))
    .filter(({ summary }) => !selected.includes(summary));
  const docs: V3Doc[] = [];
  const contextualGroups: number[][] = [];
  for (const { summary, index } of unused) {
    const group: number[] = [];
    for (const chunk of splitBySeparator(
      summary.text,
      state.settings.summaryChunkSeparator,
    )
      .map((value) => value.trim())
      .filter(Boolean)) {
      group.push(docs.length);
      docs.push({ text: chunk, summaryIndex: index });
    }
    if (group.length) contextualGroups.push(group);
  }
  if (docs.length === 0) return null;
  const groups =
    state.config.hypaModel === "voyageContext3" ? contextualGroups : null;
  return { docs, groups };
}

/** Ranks similar summaries with the experimental weighting. 실험적 가중치로 유사 요약을 순위 매기는 함수. */
async function rankV3Experimental(
  state: V3RunState,
  selected: V3Summary[],
): Promise<V3Summary[]> {
  const built = buildV3Docs(state, selected);
  if (built === null) return [];
  const recent = state.chats
    .slice(-state.settings.queryChatCount)
    .filter((chat) => Boolean(chat.content.trim()));
  const queries = recent.flatMap((chat, index) => {
    const parts = chat.content
      .split("\n\n")
      .filter((value) => Boolean(value.trim()));
    const base = (index + 1) / ((recent.length * (recent.length + 1)) / 2);
    return parts.map((content) => ({ content, weight: base / parts.length }));
  });
  if (queries.length === 0) return [];
  const lists = await rankDocuments({
    scope: state.context.scope,
    indexId: `hypav3-exp:${state.request.character.id}:${state.request.room.id}`,
    documents: built.docs.map((doc) => doc.text),
    queries: queries.map((query) => query.content),
    config: state.config,
    metric: "cosine",
    contextualGroups: built.groups,
  });
  const rankedChildren = weightedRank(lists, (index) => queries[index].weight);
  return childToParentRRF(
    rankedChildren,
    (docIndex) => built.docs[docIndex].summaryIndex,
  ).map((index) => state.data.summaries[index]);
}

/** Prepares the standard similarity query bundle. 표준 유사도 쿼리 묶음을 준비하는 함수. */
function prepareV3SimilarQuery(
  state: V3RunState,
  selected: V3Summary[],
): V3Summary[] | V3SimilarPrep {
  const built = buildV3Docs(state, selected);
  if (built === null) return [];
  const recent = state.chats
    .slice(-state.settings.queryChatCount)
    .filter((chat) => Boolean(chat.content.trim()));
  if (recent.length === 0) return [];
  return {
    docs: built.docs,
    groups: built.groups,
    queryTexts: recent.map((chat) => chat.content),
    recent,
  };
}

/** Ranks similar summaries within budget. 예산 내에서 유사 요약을 순위 매기는 제너레이터. */
async function* rankV3Similar(
  state: V3RunState,
  selected: V3Summary[],
): AsyncGenerator<HypaAction, V3SimilarResult, HypaActionReply | undefined> {
  if (state.experimental) {
    return { ranked: await rankV3Experimental(state, selected), error: null };
  }
  const prep = prepareV3SimilarQuery(state, selected);
  if (Array.isArray(prep)) return { ranked: prep, error: null };
  const queryTexts = prep.queryTexts.slice();
  if (state.settings.enableSimilarityCorrection && prep.recent.length > 1) {
    try {
      queryTexts.push(yield* summarizeV3(prep.recent, state.settings));
    } catch (error) {
      return {
        ranked: [],
        error: `[HypaV3] Summarization failed: ${describeBoundaryError(error)}`,
      };
    }
  }
  const lists = await rankDocuments({
    scope: state.context.scope,
    indexId: `hypav3:${state.request.character.id}:${state.request.room.id}`,
    documents: prep.docs.map((doc) => doc.text),
    queries: queryTexts,
    config: state.config,
    metric: "dot",
    contextualGroups: prep.groups,
  });
  const rankedChildren = weightedRank(lists, (index, total) =>
    (index + 1) / ((total * (total + 1)) / 2),
  );
  const ranked = childToParentRRF(
    rankedChildren,
    (docIndex) => prep.docs[docIndex].summaryIndex,
  ).map((index) => state.data.summaries[index]);
  return { ranked, error: null };
}

/** Adds ranked summaries within the similar budget. 유사 예산 내에서 순위 매겨진 요약을 추가하는 함수. */
function addRankedWithinBudget(
  ranked: V3Summary[],
  tokenMap: Map<V3Summary, number>,
  reserved: number,
  used: number,
): { list: V3Summary[]; used: number } {
  const list: V3Summary[] = [];
  let total = used;
  for (const summary of ranked) {
    const tokens = tokenMap.get(summary) || 0;
    if (tokens + total > reserved) break;
    list.push(summary);
    total += tokens;
  }
  return { list, used: total };
}

/**
 * Shuffles an array copy using a cryptographically strong Fisher-Yates shuffle.
 * 암호학적으로 안전한 Fisher-Yates 셔플로 배열 복사본을 섞는 함수.
 */
function shuffleCandidates<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

/** Selects random summaries within the random budget. 무작위 예산 내에서 무작위 요약을 선택하는 함수. */
function selectV3RandomSummaries(
  data: V3Data,
  selected: V3Summary[],
  tokenMap: Map<V3Summary, number>,
  reservedRandom: number,
): V3Summary[] {
  const candidates = shuffleCandidates(
    data.summaries.filter((summary) => !selected.includes(summary)),
  );
  const randomSelected: V3Summary[] = [];
  let used = 0;
  for (const summary of candidates) {
    const tokens = tokenMap.get(summary) || 0;
    if (tokens + used > reservedRandom) continue;
    selected.push(summary);
    randomSelected.push(summary);
    used += tokens;
  }
  return randomSelected;
}

/** Core selection state after important and recent picks. 중요·최근 선택 이후의 핵심 선택 상태. */
interface V3SelectionCore {
  tokenMap: Map<V3Summary, number>;
  selected: V3Summary[];
  important: V3Summary[];
  recentSelected: V3Summary[];
  availableMemoryTokens: number;
  reservedRecent: number;
  usedRecent: number;
  reservedSimilar: number;
  randomRatio: number;
}

/** Selects important and recent summaries within budget. 예산 내에서 중요·최근 요약을 선택하는 함수. */
function selectV3ImportantRecent(
  state: V3RunState,
  summaryCounts: number[],
): V3SelectionCore {
  const tokenMap = new Map(
    state.data.summaries.map((summary, index) => [
      summary,
      summaryCounts[index] || 0,
    ]),
  );
  const selected: V3Summary[] = [];
  let availableMemoryTokens = state.availableMemoryTokens;
  const important = state.data.summaries.filter(
    (summary) => summary.isImportant,
  );
  availableMemoryTokens -= addWithinBudget(
    important,
    tokenMap,
    availableMemoryTokens,
    selected,
  );
  const recentRatio = state.settings.recentMemoryRatio;
  const similarRatio = state.settings.similarMemoryRatio;
  const randomRatio = 1 - recentRatio - similarRatio;
  const reservedRecent = Math.floor(availableMemoryTokens * recentRatio);
  const recentSelected: V3Summary[] = [];
  let usedRecent = 0;
  if (recentRatio > 0) {
    const unused = state.data.summaries
      .filter((summary) => !selected.includes(summary))
      .reverse();
    usedRecent = addWithinBudget(
      unused,
      tokenMap,
      reservedRecent,
      recentSelected,
    );
    selected.push(...recentSelected);
  }
  let reservedSimilar = Math.floor(availableMemoryTokens * similarRatio);
  if (randomRatio <= 0) reservedSimilar += reservedRecent - usedRecent;
  return {
    tokenMap,
    selected,
    important,
    recentSelected,
    availableMemoryTokens,
    reservedRecent,
    usedRecent,
    reservedSimilar,
    randomRatio,
  };
}

/** Builds an empty selection result carrying an error. 오류를 담는 빈 선택 결과를 만드는 함수. */
function emptyV3Selection(
  core: V3SelectionCore,
  error: string,
): V3SelectionResult {
  return {
    memoryText: "",
    selected: core.selected,
    important: core.important,
    recentSelected: core.recentSelected,
    similarSelected: [],
    randomSelected: [],
    error,
  };
}

/** Builds the past-events memory text. 과거 사건 메모리 텍스트를 만드는 함수. */
function buildV3MemoryText(selected: V3Summary[]): string {
  return `<Past Events Summary>\n${selected
    .map((summary) => summary.text)
    .join("\n\n")}\n</Past Events Summary>`;
}

/** Selects important, recent, similar and random summaries. 중요·최근·유사·무작위 요약을 선택하는 제너레이터. */
export async function* selectV3Memory(
  state: V3RunState,
  summaryCounts: number[],
): AsyncGenerator<HypaAction, V3SelectionResult, HypaActionReply | undefined> {
  await Promise.resolve();
  const core = selectV3ImportantRecent(state, summaryCounts);
  const similarSelected: V3Summary[] = [];
  let usedSimilar = 0;
  if (state.settings.similarMemoryRatio > 0) {
    const similar = yield* rankV3Similar(state, core.selected);
    if (similar.error !== null) {
      return emptyV3Selection(core, similar.error);
    }
    const budget = addRankedWithinBudget(
      similar.ranked,
      core.tokenMap,
      core.reservedSimilar,
      usedSimilar,
    );
    similarSelected.push(...budget.list);
    usedSimilar = budget.used;
    core.selected.push(...similarSelected);
  }
  const randomSelected: V3Summary[] = [];
  if (core.randomRatio > 0) {
    const reservedRandom =
      Math.floor(core.availableMemoryTokens * core.randomRatio) +
      core.reservedRecent -
      core.usedRecent +
      (core.reservedSimilar - usedSimilar);
    randomSelected.push(
      ...selectV3RandomSummaries(
        state.data,
        core.selected,
        core.tokenMap,
        reservedRandom,
      ),
    );
  }
  core.selected.sort(
    (a, b) =>
      state.data.summaries.indexOf(a) - state.data.summaries.indexOf(b),
  );
  return {
    memoryText: buildV3MemoryText(core.selected),
    selected: core.selected,
    important: core.important,
    recentSelected: core.recentSelected,
    similarSelected,
    randomSelected,
    error: null,
  };
}
