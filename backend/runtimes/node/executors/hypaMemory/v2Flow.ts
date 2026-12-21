import { z } from "zod";
import { parseJsonObject } from "../../../../../shared/protocol/jsonValue.ts";
import type { JsonValue } from "../../../../../shared/protocol/json.ts";
import type {
  HypaAction,
  HypaChatMessage,
  HypaConfig,
  HypaExecutionContext,
  HypaRunResult,
  HypaStartRequest,
} from "./types.ts";
import {
  coerceNumberWithDefault,
  parseMemoList,
  readJson,
  readJsonList,
  readProperty,
  toText,
} from "./parsing.ts";
import { rankDocuments } from "./vectorRanking.ts";
import { summarizeV2 } from "./summarize.ts";
import { tokenize } from "./tokenize.ts";
import { isSubset } from "./legacyFlow.ts";

/** One indexed chunk of a v2 summary. v2 요약의 인덱싱된 청크 하나. */
export interface V2Chunk {
  [key: string]: JsonValue;
  mainChunkID: number;
  text: string;
}

/** One main summary chunk of a v2 memory. v2 메모리의 메인 요약 청크 하나. */
export interface V2MainChunk {
  [key: string]: JsonValue;
  id: number;
  text: string;
  chatMemos: string[];
  lastChatMemo: JsonValue;
}

/** Normalized v2 memory payload. 정규화된 v2 메모리 페이로드. */
export interface V2Data {
  [key: string]: JsonValue;
  lastMainChunkID: number;
  chunks: V2Chunk[];
  mainChunks: V2MainChunk[];
}

/** Mutable state threaded through the v2 run. v2 실행 전체에 스레드되는 가변 상태. */
interface V2RunState {
  scope: string;
  indexId: string;
  chats: HypaChatMessage[];
  chatTokenCounts: number[];
  config: HypaConfig;
  data: V2Data;
  currentTokens: number;
  idx: number;
  maxContextTokens: number;
  allocatedTokens: number;
  chunkSize: number;
}

/** Parses a raw v2 main chunk during migration. 마이그레이션 중 원시 v2 메인 청크를 파싱한다. */
function parseMigrationMainChunk(
  item: unknown,
): { targetId: string; text: string } | null {
  const targetId = readProperty(item, "targetId");
  if (typeof targetId !== "string") return null;
  return { targetId, text: toText(readProperty(item, "text")) };
}

/** Migrates legacy mainChunks/chunks shapes into the current shape. 레거시 mainChunks/chunks 형태를 현재 형태로 마이그레이션한다. */
function migrateV2Data(
  rawMainChunks: JsonValue[],
  rawChunks: JsonValue[],
  chats: HypaChatMessage[],
): V2Data {
  const oldMainChunks: { targetId: string; text: string }[] = [];
  for (const item of rawMainChunks) {
    const parsed = parseMigrationMainChunk(item);
    if (parsed === null) continue;
    oldMainChunks.push(parsed);
  }
  oldMainChunks.reverse();
  const data: V2Data = { lastMainChunkID: 0, chunks: [], mainChunks: [] };
  let previousTarget: string | null = null;
  for (const old of oldMainChunks) {
    const end = chats.findIndex((chat) => chat.memo === old.targetId);
    const start = previousTarget
      ? chats.findIndex((chat) => chat.memo === previousTarget)
      : 0;
    if (end < 0 || start < 0) continue;
    const lo = previousTarget ? Math.min(start, end) : 0;
    const hi = Math.max(start, end);
    const id = data.lastMainChunkID++;
    data.mainChunks.push({
      id,
      text: old.text,
      chatMemos: chats.slice(lo, hi + 1).map((chat) => chat.memo),
      lastChatMemo: old.targetId,
    });
    appendMatchingChunks(data, id, old.targetId, rawChunks);
    previousTarget = old.targetId;
  }
  return data;
}

/** Appends chunks whose targetId matches the migrated main chunk. targetId가 마이그레이션된 메인 청크와 일치하는 청크를 추가한다. */
function appendMatchingChunks(
  data: V2Data,
  id: number,
  targetId: string,
  rawChunks: JsonValue[],
): void {
  for (const chunk of rawChunks) {
    if (readProperty(chunk, "targetId") !== targetId) continue;
    data.chunks.push({
      mainChunkID: id,
      text: toText(readProperty(chunk, "text")),
    });
  }
}

const v2DataEnvelopeSchema = z.object({
  lastMainChunkID: z.unknown().optional(),
});

/** Clones the current v2 data shape and coerces fields. 현재 v2 데이터 형태를 복제하고 필드를 변환한다. */
function cloneV2Data(raw: object): V2Data {
  const envelope = v2DataEnvelopeSchema.safeParse(raw);
  const rawChunks = readJsonList(raw, "chunks");
  const rawMainChunks = readJsonList(raw, "mainChunks");
  return {
    lastMainChunkID: coerceNumberWithDefault(
      envelope.success ? envelope.data.lastMainChunkID : undefined,
      0,
    ),
    chunks: rawChunks.map((chunk) => ({
      ...(parseJsonObject(chunk) ?? {}),
      mainChunkID: coerceNumberWithDefault(
        readProperty(chunk, "mainChunkID"),
        0,
      ),
      text: toText(readProperty(chunk, "text")),
    })),
    mainChunks: rawMainChunks.map((chunk) => ({
      ...(parseJsonObject(chunk) ?? {}),
      id: coerceNumberWithDefault(readProperty(chunk, "id"), 0),
      text: toText(readProperty(chunk, "text")),
      chatMemos: parseMemoList(readProperty(chunk, "chatMemos")),
      lastChatMemo: readJson(chunk, "lastChatMemo"),
    })),
  };
}

/** Normalizes an untrusted v2 room payload. 외부 v2 방 페이로드를 정규화한다. */
export function normalizeV2Data(
  raw: unknown,
  chats: HypaChatMessage[],
): V2Data {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { lastMainChunkID: 0, chunks: [], mainChunks: [] };
  }
  const rawMainChunks = readJsonList(raw, "mainChunks");
  const hasMigrationShape =
    Array.isArray(readProperty(raw, "mainChunks")) &&
    rawMainChunks.every(
      (chunk) => typeof readProperty(chunk, "targetId") === "string",
    );
  if (hasMigrationShape) {
    return migrateV2Data(rawMainChunks, readJsonList(raw, "chunks"), chats);
  }
  return cloneV2Data(raw);
}

/** Drops chunks whose chat memos disappeared. 채팅 메모가 사라진 청크를 제거한다. */
function pruneV2Data(data: V2Data, chats: HypaChatMessage[]): void {
  const memoSet = new Set(chats.map((chat) => chat.memo));
  data.mainChunks = data.mainChunks.filter((chunk) =>
    isSubset(chunk.chatMemos, memoSet),
  );
  const validIds = new Set(data.mainChunks.map((chunk) => chunk.id));
  data.chunks = data.chunks.filter((chunk) =>
    validIds.has(chunk.mainChunkID),
  );
  data.lastMainChunkID = data.mainChunks.at(-1)?.id ?? 0;
}

/** Moves the scan index past the last summarized chat. 마지막 요약 채팅 이후로 스캔 인덱스를 이동한다. */
function adjustIdxToLastMainChunk(state: V2RunState): void {
  const lastMain = state.data.mainChunks.at(-1);
  if (!lastMain) return;
  const lastIndex = state.chats.findIndex(
    (chat) => chat.memo === lastMain.lastChatMemo,
  );
  if (lastIndex < 0) return;
  state.idx = lastIndex + 1;
  state.currentTokens -= state.chatTokenCounts
    .slice(0, lastIndex + 1)
    .reduce((sum, value) => sum + value, 0);
}

/** Builds the error message for an empty batch. 빈 배치의 오류 메시지를 생성한다. */
function v2BatchErrorMessage(state: V2RunState): string {
  if (state.idx >= state.chats.length - 4) {
    return `[HypaV2] Input tokens (${state.currentTokens}) exceeds max context size (${state.maxContextTokens}), but can't summarize last 4 messages. Please increase max context size to at least ${state.currentTokens}.`;
  }
  const tokens = state.chatTokenCounts[state.idx];
  return `[HypaV2] Message tokens (${tokens}) exceeds chunk size (${state.chunkSize}). Please increase chunk size to at least ${tokens}.`;
}

/** Summarizes a batch and records the new chunks. 배치를 요약하고 새 청크를 기록한다. */
async function* summarizeV2Batch(
  state: V2RunState,
  batch: HypaChatMessage[],
): AsyncGenerator<HypaAction, void, unknown> {
  await Promise.resolve();
  const summary = yield* summarizeV2(
    batch.map((chat) => `${chat.role}: ${chat.content}`).join("\n"),
    state.config,
  );
  yield* tokenize([{ role: "system", content: summary }]);
  state.data.lastMainChunkID += 1;
  const id = state.data.lastMainChunkID;
  state.data.mainChunks.push({
    id,
    text: summary,
    chatMemos: batch.map((chat) => chat.memo),
    lastChatMemo: batch.at(-1)?.memo ?? "",
  });
  for (const text of summary
    .split("\n\n")
    .map((value) => value.trim())
    .filter(Boolean)) {
    state.data.chunks.push({ mainChunkID: id, text });
  }
}

/** One scanned v2 batch. 스캔된 v2 배치 하나. */
interface V2BatchScan {
  batch: HypaChatMessage[];
  tokens: number;
}

/** Collects a v2 batch window. v2 배치 창을 수집한다. */
function collectV2Batch(state: V2RunState): V2BatchScan {
  const batch: HypaChatMessage[] = [];
  let tokens = 0;
  while (tokens < state.chunkSize && state.idx < state.chats.length - 4) {
    const chat = state.chats[state.idx];
    const chatTokens = state.chatTokenCounts[state.idx];
    if (state.idx === 0 || !chat.content.trim()) {
      state.idx += 1;
      continue;
    }
    if (tokens + chatTokens > state.chunkSize) break;
    batch.push(chat);
    tokens += chatTokens;
    state.idx += 1;
  }
  return { batch, tokens };
}

/** Loops v2 batch summarization until the context fits. 컨텍스트 한도에 맞을 때까지 v2 배치 요약을 반복한다. */
async function* summarizeV2Batches(
  state: V2RunState,
): AsyncGenerator<HypaAction, string | null, unknown> {
  await Promise.resolve();
  let failures = 0;
  while (state.currentTokens > state.maxContextTokens) {
    const scan = collectV2Batch(state);
    if (scan.batch.length === 0) return v2BatchErrorMessage(state);
    try {
      yield* summarizeV2Batch(state, scan.batch);
      failures = 0;
      state.currentTokens -= scan.tokens;
    } catch {
      failures += 1;
      if (failures >= 3) {
        return "[HypaV2] Summarization failed multiple times. Aborting to prevent infinite loop.";
      }
    }
  }
  return null;
}

/** Builds the final v2 result after batching. 배치 요약 후 최종 v2 결과를 생성한다. */
async function* buildV2FinalResult(
  state: V2RunState,
  lastTwoChats: HypaChatMessage[],
): AsyncGenerator<HypaAction, HypaRunResult, unknown> {
  await Promise.resolve();
  const prompt = yield* selectV2MainPrompt(state);
  const candidateTexts = await buildV2Candidates(state);
  const candidateCounts = yield* tokenize(
    candidateTexts.map((content) => ({ role: "system", content })),
  );
  const details = selectV2Details(
    candidateTexts,
    candidateCounts,
    prompt.tokens,
    state.allocatedTokens,
  );
  const fullResult = `<Past Events Summary>${prompt.text}</Past Events Summary>\n<Past Events Details>${details}</Past Events Details>`;
  const [fullResultTokens = 0] = yield* tokenize([
    { role: "system", content: fullResult },
  ]);
  state.currentTokens += fullResultTokens;
  const resultChats: HypaChatMessage[] = [
    { role: "system", content: fullResult, memo: "supaMemory" },
    ...state.chats.slice(state.idx),
  ];
  for (const chat of lastTwoChats) {
    if (!resultChats.some((item) => item.memo === chat.memo)) {
      resultChats.push(chat);
    }
  }
  state.currentTokens -= state.allocatedTokens;
  return {
    currentTokens: state.currentTokens,
    chats: resultChats,
    memory: state.data,
  };
}

/** Selects main-chunk text within half the allocated budget. 할당 예산 절반 이내로 메인 청크 텍스트를 선택한다. */
async function* selectV2MainPrompt(
  state: V2RunState,
): AsyncGenerator<HypaAction, { text: string; tokens: number }, unknown> {
  await Promise.resolve();
  const mainCandidates: JsonValue[] = state.data.mainChunks.map((chunk) => ({
    role: "system",
    content: chunk.text,
  }));
  const mainCounts = yield* tokenize(mainCandidates);
  let mainPrompt = "";
  let mainPromptTokens = 0;
  for (let i = 0; i < state.data.mainChunks.length; i++) {
    if (mainPromptTokens + mainCounts[i] > state.allocatedTokens / 2) break;
    mainPrompt += `\n\n${state.data.mainChunks[i].text}`;
    mainPromptTokens += mainCounts[i];
  }
  return { text: mainPrompt, tokens: mainPromptTokens };
}

/** Ranks chunks against recent queries and returns candidate texts. 최근 쿼리로 청크 순위를 매겨 후보 텍스트를 반환한다. */
async function buildV2Candidates(state: V2RunState): Promise<string[]> {
  const prefix = "search_document: ";
  const documents = state.data.chunks
    .filter((chunk) => chunk.text.trim())
    .map((chunk) => prefix + chunk.text.trim());
  const recentQueries: string[] = [];
  for (let i = 0; i < 3; i++) {
    const chat = state.chats.at(state.chats.length - i - 1);
    if (chat) recentQueries.push(`search_query: ${chat.content}`);
  }
  const rankedLists = await rankDocuments({
    scope: state.scope,
    indexId: state.indexId,
    documents,
    queries: recentQueries,
    config: state.config,
    metric: "dot",
  });
  const scoreMap = new Map<number, number>();
  rankedLists.forEach((rows, listIndex) =>
    rows.forEach(([docIndex, score]) =>
      scoreMap.set(
        docIndex,
        (scoreMap.get(docIndex) || 0) + score / (listIndex + 1),
      ),
    ),
  );
  return Array.from(scoreMap.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([index]) => documents[index].substring(prefix.length));
}

/** Appends candidate texts within the remaining detail budget. 남은 상세 예산 이내로 후보 텍스트를 추가한다. */
function selectV2Details(
  candidateTexts: string[],
  candidateCounts: number[],
  mainPromptTokens: number,
  allocatedTokens: number,
): string {
  let details = "";
  let detailTokens = 0;
  for (let i = 0; i < candidateTexts.length; i++) {
    if (
      candidateCounts[i] > allocatedTokens - mainPromptTokens - detailTokens
    ) {
      break;
    }
    details += candidateTexts[i] + "\n\n";
    detailTokens += candidateCounts[i];
  }
  return details;
}

/** Runs the v2 memory strategy. v2 메모리 전략을 실행한다. */
export async function* runV2(
  request: HypaStartRequest,
  context: HypaExecutionContext,
): AsyncGenerator<HypaAction, HypaRunResult, unknown> {
  await Promise.resolve();
  const chats = request.chats.map((chat) => ({ ...chat }));
  const config = request.config;
  const maxContextTokens = request.maxContextTokens;
  let currentTokens = request.currentTokens - config.maxResponse;
  const data = normalizeV2Data(request.room.hypaV2Data, chats);
  pruneV2Data(data, chats);
  const chatTokenCounts = yield* tokenize(chats);
  const allocatedTokens = config.hypaAllocatedTokens;
  const chunkSize = config.hypaChunkSize;
  currentTokens += allocatedTokens;
  const lastTwoChats = chats.slice(-2);
  const state: V2RunState = {
    scope: context.scope,
    indexId: `hypav2:${request.character.id}:${request.room.id}`,
    chats,
    chatTokenCounts,
    config,
    data,
    currentTokens,
    idx: 0,
    maxContextTokens,
    allocatedTokens,
    chunkSize,
  };
  adjustIdxToLastMainChunk(state);

  const loopError = yield* summarizeV2Batches(state);
  if (loopError !== null) {
    return {
      currentTokens: state.currentTokens,
      chats,
      error: loopError,
    };
  }
  return yield* buildV2FinalResult(state, lastTwoChats);
}