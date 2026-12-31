import { z } from "zod";
import { describeBoundaryError } from "../../boundaries/error.ts";
import { parseLegacyJsonArray } from "../../boundaries/json.ts";
import type {
  HypaAction,
  HypaActionReply,
  HypaCharacter,
  HypaChatMessage,
  HypaConfig,
  HypaExecutionContext,
  HypaRunResult,
  HypaStartRequest,
} from "./types.ts";
import { rankDocuments } from "./vectorRanking.ts";
import { summarizeLegacy } from "./summarize.ts";
import { tokenize, tokenizeTexts } from "./tokenize.ts";

const legacyMemoryRecordSchema = z.strictObject({
  id: z.string(),
  supa: z.string(),
  hypa: z.array(z.string()),
});

const legacyMemoryDataSchema = z.array(legacyMemoryRecordSchema);

type HypaMemoryRecord = z.infer<typeof legacyMemoryRecordSchema>;

/** Signature of the plain token-count helper used inside the runs. 실행 내부에서 쓰는 평문 토큰 계산 도우미 시그니처. */
type PlainCountFn = (
  text: string,
) => AsyncGenerator<HypaAction, number, HypaActionReply | undefined>;

/** Accumulator for one chunk-building pass. 청크 구성 한 패스의 누적 상태. */
interface LegacyChunkAccumulator {
  text: string;
  tokens: number;
  consumed: number;
}

/** Mutable state threaded through one chunk pass. 한 청크 패스를 통과하는 가변 상태. */
interface LegacyChunkPassState {
  chunk: LegacyChunkAccumulator;
  summarized: boolean;
  maxChunkSize: number;
  error: string | null;
}

/** Mutable state shared by the legacy summarization helpers. 레거시 요약 도우미들이 공유하는 가변 상태. */
interface LegacySummarizeState {
  request: HypaStartRequest;
  chats: HypaChatMessage[];
  chatTokenCounts: number[];
  config: HypaConfig;
  character: HypaCharacter;
  maxContextTokens: number;
  currentTokens: number;
  supaMemory: string;
  hypaChunks: string[];
  lastId: string;
}

/** Parameters for the hypa chunk retrieval step. hypa 청크 검색 단계의 매개변수. */
interface LegacyRetrievalParams {
  request: HypaStartRequest;
  context: HypaExecutionContext;
  chats: HypaChatMessage[];
  config: HypaConfig;
  hypaChunks: string[];
  supaMemory: string;
}

/** Stored legacy memory loaded from `supaMemoryData`. `supaMemoryData`에서 불러온 저장된 레거시 메모리. */
interface StoredLegacyMemory {
  supaMemory: string;
  hypaChunks: string[];
  lastId: string;
  hypaData: HypaMemoryRecord[];
  error: string | null;
}

/** Joins chats into the legacy retrieval prompt. 레거시 검색 프롬프트로 채팅을 이어 붙이는 함수. */
function legacyStringlizeChat(
  chats: HypaChatMessage[],
  characterName: string,
): string {
  const parts: string[] = [];
  for (const chat of chats) {
    if (chat.memo.startsWith("inlayImage")) continue;
    if (chat.role === "system") parts.push(`system: ${chat.content}`);
    else if (chat.name) parts.push(`${chat.name}: ${chat.content}`);
    else parts.push(chat.content);
  }
  return `${parts.join("\n\n")}\n\n${characterName}:`;
}

/** Removes punctuation characters used for subset comparison. 부분 문자열 비교에 쓰는 문장 부호를 제거하는 함수. */
function stripHypaPunctuation(text: string): string {
  return text.replace(/[.,/#!$%^&*;:{}=\-_`~()]/g, "");
}

/** Checks that every list item exists in the available set. 목록 항목 전체가 사용 가능 집합에 있는지 확인하는 함수. */
export function isSubset(
  list: readonly string[],
  available: ReadonlySet<string>,
): boolean {
  for (const item of list) if (!available.has(item)) return false;
  return true;
}

/** Picks the speaker label for one chat message. 채팅 메시지 하나의 화자 레이블을 고르는 함수. */
function legacySpeakerLabel(
  chat: HypaChatMessage,
  character: HypaCharacter,
  userName: string,
): string {
  if (chat.role !== "assistant") return userName;
  return character.type === "character" ? character.name : "";
}

/** Appends one chat to the chunk accumulator. 채팅 하나를 청크 누적기에 추가하는 함수. */
function appendChatToChunk(
  state: LegacySummarizeState,
  chunk: LegacyChunkAccumulator,
  chat: HypaChatMessage,
  tokens: number,
): void {
  const speaker = legacySpeakerLabel(chat, state.character, state.config.userName);
  chunk.text += `${speaker}: ${chat.content}\n\n`;
  chunk.consumed += 1;
  state.currentTokens -= tokens;
  chunk.tokens += tokens;
}

/** Adds chats to the chunk until it overflows; returns overflow state. 청크가 넘칠 때까지 채팅을 추가하고 넘침 여부를 반환하는 함수. */
function collectChunkChat(
  state: LegacySummarizeState,
  chunk: LegacyChunkAccumulator,
  chat: HypaChatMessage,
  maxChunkSize: number,
): boolean {
  const tokens = state.chatTokenCounts[chunk.consumed];
  if (chunk.tokens + tokens <= maxChunkSize) {
    appendChatToChunk(state, chunk, chat, tokens);
    return false;
  }
  if (
    chunk.text === "" &&
    chat.role !== "function" &&
    chat.role !== "system"
  ) {
    appendChatToChunk(state, chunk, chat, tokens);
  }
  return true;
}

/** Resets the chunk accumulator between passes. 패스 사이에 청크 누적기를 초기화하는 함수. */
function resetChunk(chunk: LegacyChunkAccumulator): void {
  chunk.text = "";
  chunk.tokens = 0;
  chunk.consumed = 0;
}

/** Summarizes `supaMemory` in place when chats run out. 채팅이 소진되면 `supaMemory`를 제자리에서 요약하는 함수. */
async function* summarizeSupaMemory(
  state: LegacySummarizeState,
  plainCount: PlainCountFn,
): AsyncGenerator<HypaAction, string | null, HypaActionReply | undefined> {
  await Promise.resolve();
  let result: string;
  try {
    result = yield* summarizeLegacy(state.supaMemory, state.config);
  } catch (error) {
    return `SupaMemory: HTTP: ${describeBoundaryError(error)}`;
  }
  state.currentTokens -= yield* plainCount(state.supaMemory);
  state.currentTokens += yield* plainCount(`${result}\n\n`);
  state.supaMemory = `${result}\n\n`;
  return null;
}

/** Handles the exhausted-chats path of a chunk pass. 청크 패스의 채팅 소진 경로를 처리하는 함수. */
async function* handleExhaustedChats(
  state: LegacySummarizeState,
  plainCount: PlainCountFn,
  beforeToken: number,
  pass: LegacyChunkPassState,
): AsyncGenerator<HypaAction, "continue" | "break" | "error", HypaActionReply | undefined> {
  await Promise.resolve();
  state.currentTokens = beforeToken;
  resetChunk(pass.chunk);
  if (pass.summarized) {
    if (pass.maxChunkSize < 500) return "error";
    pass.maxChunkSize *= 0.7;
    return "continue";
  }
  const summaryError = yield* summarizeSupaMemory(state, plainCount);
  if (summaryError !== null) {
    pass.error = summaryError;
    return "error";
  }
  pass.summarized = true;
  if (state.currentTokens <= state.maxContextTokens) return "break";
  return "continue";
}

/** Runs one chunk-building pass until overflow or exhaustion. 넘침 또는 소진까지 청크 구성 패스를 실행하는 제너레이터. */
async function* runChunkPass(
  state: LegacySummarizeState,
  plainCount: PlainCountFn,
  beforeToken: number,
  pass: LegacyChunkPassState,
): AsyncGenerator<HypaAction, string | null, HypaActionReply | undefined> {
  await Promise.resolve();
  for (;;) {
    const cont = state.chats.at(pass.chunk.consumed);
    if (cont === undefined) {
      const decision = yield* handleExhaustedChats(
        state,
        plainCount,
        beforeToken,
        pass,
      );
      if (decision === "error") return pass.error;
      if (decision === "break") return null;
      continue;
    }
    if (collectChunkChat(state, pass.chunk, cont, pass.maxChunkSize)) {
      state.lastId = cont.memo;
      return null;
    }
  }
}

/** Splits supa memory into paragraphs longer than one character. 한 글자보다 긴 단락으로 supa 메모리를 나누는 함수. */
function splitSupaParagraphs(text: string): string[] {
  return text.split("\n\n").filter((value) => value.length > 1);
}

/** Summarizes the chunk text and merges it into supa memory. 청크 텍스트를 요약해 supa 메모리에 병합하는 제너레이터. */
async function* mergeChunkSummary(
  state: LegacySummarizeState,
  chunkText: string,
  plainCount: PlainCountFn,
): AsyncGenerator<HypaAction, string | null, HypaActionReply | undefined> {
  await Promise.resolve();
  let result: string;
  try {
    result = yield* summarizeLegacy(chunkText, state.config);
  } catch (error) {
    return `SupaMemory: HTTP: ${describeBoundaryError(error)}`;
  }
  const resultTokens = yield* plainCount(`${result}\n\n`);
  const summaryLine = result.replace(/\n+/g, "\n");
  state.hypaChunks.push(summaryLine);
  let supaList = splitSupaParagraphs(state.supaMemory);
  if (supaList.length >= 3) {
    const oldSupa = state.supaMemory;
    try {
      state.supaMemory = yield* summarizeLegacy(state.supaMemory, state.config);
    } catch (error) {
      return `SupaMemory: HTTP: ${describeBoundaryError(error)}`;
    }
    state.currentTokens -= yield* plainCount(oldSupa);
    state.currentTokens += yield* plainCount(state.supaMemory);
  }
  supaList = splitSupaParagraphs(state.supaMemory);
  supaList.push(summaryLine);
  state.currentTokens += resultTokens;
  state.supaMemory = supaList.join("\n\n");
  return null;
}

/** Loops summarization until the chat fits the context window. 채팅이 컨텍스트 창에 맞을 때까지 요약 반복문. */
async function* summarizeLegacyChats(
  state: LegacySummarizeState,
): AsyncGenerator<HypaAction, string | null, HypaActionReply | undefined> {
  await Promise.resolve();
  const plainCount: PlainCountFn = async function* (
    text: string,
  ): AsyncGenerator<HypaAction, number, HypaActionReply | undefined> {
    return (yield* tokenizeTexts([text]))[0];
  };
  while (state.currentTokens > state.maxContextTokens) {
    const beforeToken = state.currentTokens;
    let maxChunkSize = Math.floor(state.maxContextTokens / 3);
    if (state.config.maxSupaChunkSize < maxChunkSize) {
      maxChunkSize = state.config.maxSupaChunkSize;
    }
    const pass: LegacyChunkPassState = {
      chunk: { text: "", tokens: 0, consumed: 0 },
      summarized: false,
      maxChunkSize,
      error: null,
    };
    const passError = yield* runChunkPass(state, plainCount, beforeToken, pass);
    if (passError !== null) return passError;
    state.chats.splice(0, pass.chunk.consumed);
    state.chatTokenCounts.splice(0, pass.chunk.consumed);
    if (pass.chunk.text === "") continue;
    const mergeError = yield* mergeChunkSummary(
      state,
      pass.chunk.text,
      plainCount,
    );
    if (mergeError !== null) return mergeError;
  }
  return null;
}

/** Loads stored legacy hypa memory from the room payload. 방 페이로드에서 저장된 레거시 hypa 메모리를 불러오는 함수. */
function loadStoredLegacyMemory(
  request: HypaStartRequest,
  chats: HypaChatMessage[],
  discardPrefix: (count: number) => void,
): StoredLegacyMemory {
  const result: StoredLegacyMemory = {
    supaMemory: "",
    hypaChunks: [],
    lastId: "",
    hypaData: [],
    error: null,
  };
  const raw = request.room.supaMemoryData;
  if (raw.length <= 4) return result;
  const parts = raw.split("\n");
  const id = parts.shift() ?? "";
  const storedData = parts.join("\n");
  if (!id.startsWith("hypa:")) return result;
  // When legacy SupaMemory data is opened with Hypa enabled, the browser
  // implementation deliberately starts a fresh Hypa memory instead of
  // treating the old Supa blob as a Hypa record.
  const parsedRecords = parseLegacyJsonArray(
    storedData.trim(),
    legacyMemoryDataSchema,
  );
  if (!parsedRecords.ok) {
    if (parsedRecords.reason === "invalid_json") {
      return { ...result, error: "hypaMemory: hypaMemory is not valid JSON" };
    }
    if (parsedRecords.reason === "not_array") {
      return { ...result, error: "hypaMemory: hypaMemory isn't Array" };
    }
    return { ...result, error: "hypaMemory: hypaMemory has invalid records" };
  }
  const records = parsedRecords.data;
  let selected = -1;
  for (const [index, record] of records.entries()) {
    const chatIndex = chats.findIndex((chat) => chat.memo === record.id);
    if (chatIndex === -1) continue;
    result.lastId = record.id;
    discardPrefix(chatIndex);
    selected = index;
    break;
  }
  if (selected === -1) {
    return { ...result, error: "hypaMemory: chat ID not found" };
  }
  const selectedRecord = records[selected];
  result.supaMemory = selectedRecord.supa;
  result.hypaChunks = selectedRecord.hypa.filter(
    (value) => value.length > 1,
  );
  result.hypaData = records;
  return result;
}

/** Deduplicates retrieval chunks against the current supa memory. 현재 supa 메모리와 대조해 검색 청크를 중복 제거하는 함수. */
function dedupeRetrieveChunks(
  hypaChunks: string[],
  config: HypaConfig,
  supaMemory: string,
): string[] {
  const seen = new Set<string>();
  const retrievalTexts: string[] = [];
  for (const value of hypaChunks) {
    if (seen.has(value)) continue;
    seen.add(value);
    const normalized = config.removePunctuationHypa
      ? stripHypaPunctuation(value)
      : value;
    if (
      stripHypaPunctuation(supaMemory).includes(
        stripHypaPunctuation(normalized),
      )
    ) {
      continue;
    }
    retrievalTexts.push(normalized);
  }
  return retrievalTexts;
}

/** Retrieves relevant past events for the hypa chunks. hypa 청크에 관한 관련 과거 사건을 검색하는 제너레이터. */
async function* retrieveHypaResult(
  params: LegacyRetrievalParams,
): AsyncGenerator<HypaAction, { text: string; tokens: number }, HypaActionReply | undefined> {
  const chunks = dedupeRetrieveChunks(
    params.hypaChunks,
    params.config,
    params.supaMemory,
  );
  if (chunks.length === 0) return { text: "", tokens: 0 };
  const filteredChat = params.chats.filter(
    (chat) => chat.role !== "system" && chat.role !== "function",
  );
  const query = legacyStringlizeChat(
    filteredChat.slice(0, 4),
    params.request.character.name,
  );
  const ranked = await rankDocuments({
    scope: params.context.scope,
    indexId: `legacy:${params.request.character.id}:${params.request.room.id}`,
    documents: chunks,
    queries: [query],
    config: params.config,
    metric: "dot",
    topK: 3,
  });
  const selectedTexts = (ranked.at(0) ?? [])
    .map(([index]) => chunks[index])
    .slice(0, 3);
  if (selectedTexts.length === 0) return { text: "", tokens: 0 };
  const hypaResult = `past events: ${selectedTexts.join(",")}`;
  const [addedTokens = 0] = yield* tokenize([
    { role: "assistant", content: hypaResult, memo: "hypaMemory" },
  ]);
  return { text: hypaResult, tokens: addedTokens + 10 };
}

/** Runs the legacy memory strategy. 레거시 메모리 전략을 실행하는 제너레이터. */
export async function* runLegacy(
  request: HypaStartRequest,
  context: HypaExecutionContext,
): AsyncGenerator<HypaAction, HypaRunResult, HypaActionReply | undefined> {
  await Promise.resolve();
  const chats = request.chats.map((chat) => ({ ...chat }));
  const config = request.config;
  const maxContextTokens = request.maxContextTokens;
  let currentTokens = request.currentTokens + 10;
  if (currentTokens <= maxContextTokens) return { currentTokens, chats };

  const chatTokenCounts = yield* tokenize(chats);
  const discardPrefix = (count: number): void => {
    if (count <= 0) return;
    currentTokens -= chatTokenCounts
      .slice(0, count)
      .reduce((sum, value) => sum + value, 0);
    chats.splice(0, count);
    chatTokenCounts.splice(0, count);
  };
  const newChatIndex = chats.findIndex((chat) => chat.memo === "NewChat");
  if (newChatIndex !== -1) discardPrefix(newChatIndex);

  const stored = loadStoredLegacyMemory(request, chats, discardPrefix);
  if (stored.error !== null) return { currentTokens, chats, error: stored.error };

  const retrieved = yield* retrieveHypaResult({
    request,
    context,
    chats,
    config,
    hypaChunks: stored.hypaChunks,
    supaMemory: stored.supaMemory,
  });
  currentTokens += retrieved.tokens;
  const hypaResult = retrieved.text;

  if (currentTokens < maxContextTokens) {
    chats.unshift({
      role: "system",
      content: `${stored.supaMemory}\n\n${hypaResult}`,
      memo: "supaMemory",
    });
    return { currentTokens, chats };
  }

  const state: LegacySummarizeState = {
    request,
    chats,
    chatTokenCounts,
    config,
    character: request.character,
    maxContextTokens,
    currentTokens,
    supaMemory: stored.supaMemory,
    hypaChunks: stored.hypaChunks,
    lastId: stored.lastId,
  };
  const summarizeError = yield* summarizeLegacyChats(state);
  if (summarizeError !== null) {
    return { currentTokens: state.currentTokens, chats, error: summarizeError };
  }
  return finalizeLegacyRun(state, stored.hypaData, hypaResult);
}

/** Finalizes the legacy run after summarization. 요약 후 레거시 실행을 마무리하는 함수. */
function finalizeLegacyRun(
  state: LegacySummarizeState,
  hypaData: HypaMemoryRecord[],
  hypaResult: string,
): HypaRunResult {
  state.chats.unshift({
    role: "system",
    content: state.supaMemory,
    memo: "supaMemory",
  });
  if (hypaResult !== "") {
    state.chats.unshift({
      role: "system",
      content: hypaResult,
      memo: "hypaMemory",
    });
  }
  const first = hypaData.at(0);
  if (first && first.id === state.lastId) {
    first.hypa = state.hypaChunks;
    first.supa = state.supaMemory;
  } else {
    hypaData.unshift({
      id: state.lastId,
      hypa: state.hypaChunks,
      supa: state.supaMemory,
    });
  }
  return {
    currentTokens: state.currentTokens,
    chats: state.chats,
    memory: `hypa:\n${JSON.stringify(hypaData, null, 2)}`,
    lastId: state.lastId,
  };
}