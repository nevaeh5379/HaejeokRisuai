import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { z } from "zod";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import type { groupChat } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { HypaModel } from "@risuai/protocol/domain/hypaModel.ts";

import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import { tokenize, type ChatTokenizer } from "../../tokenizer/tokenizer";
import { requestChatData } from "../request/chatRequestOrchestrator";
import { HypaProcesser } from "./hypamemory";
import { stringlizeChat } from "../chat/stringlize";
import { globalFetch } from "src/ts/core/globalApi.svelte";
import { parseChoiceText } from "./apiResponse";
import { runSummarizer } from "../models/transformers";
import { parseChatML } from "src/ts/parser/chatML";
import { getUserName } from "src/ts/util/util";
import {
  tryRunNodeSupaMemory,
  type NodeSupaRequest,
} from "./nodeHypaMemory";

type SupaMemoryArgs = [
  chats: OpenAIChat[],
  currentTokens: number,
  maxContextTokens: number,
  room: SupaRoom,
  char: character | groupChat,
  tokenizer: ChatTokenizer,
  arg?: SupaArg,
];

interface SupaRoom {
  id?: string;
  supaMemoryData?: string;
}

interface SupaArg {
  asHyper?: boolean;
  chatTarget?: ChatExecutionTarget;
  currentChar?: character;
}

interface SupaMemoryResult {
  currentTokens: number;
  chats: OpenAIChat[];
  error?: string;
  memory?: string;
  lastId?: string;
}

interface SupaDb {
  hypaModel: HypaModel;
  supaModelType: string;
  supaMemoryPrompt: string;
  supaMemoryKey: string;
  maxSupaChunkSize: number;
  removePunctuationHypa: boolean;
  hypaCustomSettings: { url?: string; key?: string; model?: string };
  voyageApiKey: string;
}

interface SupaState {
  chats: OpenAIChat[];
  chatTokenCounts: number[];
  tokens: number;
  db: SupaDb;
  room: SupaRoom;
  char: character | groupChat;
  tokenizer: ChatTokenizer;
  arg: SupaArg;
  userName: string;
  supaMemory: string;
  hypaChunks: string[];
  lastId: string;
  HypaData: HypaData[];
  hypaResult: string;
}

type HypaData = z.infer<typeof hypaEntrySchema>;

type SummarizeOutcome = string | SupaMemoryResult;

type ChunkFillOutcome =
  | { kind: "filled"; stringlizedChat: string; spiceLen: number }
  | { kind: "fits" }
  | { kind: "error"; result: SupaMemoryResult };

const DEFAULT_SUPA_PROMPT =
  "[Summarize the ongoing role story, It must also remove redundancy and unnecessary text and content from the output to reduce tokens for gpt3 and other sublanguage models]\n";
const PUNCTUATION_REGEX = /[.,/#$%^&*;:{}=\-_`~()]/g;

const hypaEntrySchema = z.strictObject({
  id: z.string(),
  supa: z.string(),
  hypa: z.array(z.string()),
});

async function loadSupaDb(): Promise<SupaDb> {
  const sql = await getSqlStorage();
  const storedSettings = await sql.setting.getMany([
    "hypaModel",
    "supaModelType",
    "supaMemoryPrompt",
    "supaMemoryKey",
    "maxSupaChunkSize",
    "removePunctuationHypa",
    "hypaCustomSettings",
    "voyageApiKey",
  ]);

  return {
    hypaModel: storedSettings.hypaModel ?? "openai3small",
    supaModelType: storedSettings.supaModelType ?? "none",
    supaMemoryPrompt: storedSettings.supaMemoryPrompt ?? "",
    supaMemoryKey: storedSettings.supaMemoryKey ?? "",
    maxSupaChunkSize: storedSettings.maxSupaChunkSize ?? 1200,
    removePunctuationHypa: storedSettings.removePunctuationHypa ?? true,
    hypaCustomSettings:
      storedSettings.hypaCustomSettings ?? { url: "", key: "", model: "" },
    voyageApiKey: storedSettings.voyageApiKey ?? "",
  };
}

function buildSupaNodeRequest(options: {
  chats: OpenAIChat[];
  currentTokens: number;
  maxContextTokens: number;
  room: SupaRoom;
  char: character | groupChat;
  db: SupaDb;
  userName: string;
}): NodeSupaRequest {
  const { chats, currentTokens, maxContextTokens, room, char, db, userName } =
    options;

  return {
    mode: "legacy",
    chats,
    currentTokens,
    maxContextTokens,
    room: { id: room.id, supaMemoryData: room.supaMemoryData },
    character: { id: char.chaId, name: char.name, type: char.type },
    config: {
      hypaModel: db.hypaModel,
      supaModelType: db.supaModelType,
      supaMemoryPrompt: db.supaMemoryPrompt,
      supaMemoryKey: db.supaMemoryKey,
      maxSupaChunkSize: db.maxSupaChunkSize,
      removePunctuationHypa: db.removePunctuationHypa,
      userName,
      customEmbedding: {
        url: db.hypaCustomSettings.url,
        key: db.hypaCustomSettings.key,
        model: db.hypaCustomSettings.model,
      },
      voyageApiKey: db.voyageApiKey,
    },
  };
}

function supaError(state: SupaState, error: string): SupaMemoryResult {
  return { currentTokens: state.tokens, chats: state.chats, error };
}

function findNewChatIndex(chats: OpenAIChat[]): number {
  for (let i = 0; i < chats.length; i++) {
    if (chats[i].memo === "NewChat") return i;
  }

  return -1;
}

/**
 * Discards the leading `count` chats, subtracting their token costs from the
 * running budget.
 * 앞쪽 `count`개의 채팅을 버리고 진행 중인 토큰 예산에서 해당 토큰을 뺌.
 */
function discardSupaPrefix(state: SupaState, count: number): void {
  if (count <= 0) return;

  let prefixTokens = 0;
  for (let i = 0; i < count; i++) {
    prefixTokens += state.chatTokenCounts[i];
  }
  state.tokens -= prefixTokens;
  state.chats.splice(0, count);
  state.chatTokenCounts.splice(0, count);
}

function stripPunctuation(value: string): string {
  return value.replace(PUNCTUATION_REGEX, "");
}

/**
 * Validates stored hypa memory data at the system boundary.
 * 시스템 경계에서 저장된 hypa 메모리 데이터를 검증함.
 */
function parseHypaData(data: string): HypaData[] | null {
  const parsed = z.array(hypaEntrySchema).safeParse(JSON.parse(data.trim()));

  return parsed.success ? parsed.data : null;
}

async function loadLegacySupaMemory(
  state: SupaState,
  id: string,
  data: string,
): Promise<SupaMemoryResult | null> {
  const chatIndex = state.chats.findIndex((chat) => chat.memo === id);
  if (chatIndex === -1) {
    return supaError(state, "SupaMemory: chat ID not found");
  }

  discardSupaPrefix(state, chatIndex);
  state.lastId = id;

  state.supaMemory = data;
  if (state.db.removePunctuationHypa) {
    state.supaMemory = stripPunctuation(state.supaMemory);
  }

  state.tokens += await tokenize(state.supaMemory);

  return null;
}

function loadHypaMemoryData(
  state: SupaState,
  data: string,
): SupaMemoryResult | null {
  if (!state.arg.asHyper) {
    return supaError(
      state,
      "SupaMemory: Data saved in hypaMemory, loaded as SupaMemory.",
    );
  }

  const hypaData = parseHypaData(data);
  if (!hypaData) {
    return supaError(state, "hypaMemory: hypaMemory isn't Array");
  }
  state.HypaData = hypaData;

  let indexSelected = -1;
  for (let j = 0; j < state.HypaData.length; j++) {
    const chatIndex = state.chats.findIndex(
      (chat) => chat.memo === state.HypaData[j].id,
    );
    if (chatIndex === -1) continue;
    state.lastId = state.HypaData[j].id;
    discardSupaPrefix(state, chatIndex);
    indexSelected = j;
    break;
  }
  if (indexSelected === -1) {
    return supaError(state, "hypaMemory: chat ID not found");
  }

  state.supaMemory = state.HypaData[indexSelected].supa;
  state.hypaChunks = state.HypaData[indexSelected].hypa;

  return null;
}

/**
 * Loads the persisted supa memory payload into the run state.
 * 저장된 supa 메모리 페이로드를 실행 상태에 로드함.
 */
async function loadSupaMemoryData(
  state: SupaState,
): Promise<SupaMemoryResult | null> {
  const { supaMemoryData } = state.room;
  if (!supaMemoryData || supaMemoryData.length <= 4) return null;

  const splited = supaMemoryData.split("\n");
  const id = splited.splice(0, 1)[0];
  const data = splited.join("\n");

  if (state.arg.asHyper && !id.startsWith("hypa:")) {
    state.supaMemory = "";
    return null;
  }

  if (id.startsWith("hypa:")) {
    return loadHypaMemoryData(state, data);
  }

  return await loadLegacySupaMemory(state, id, data);
}

function buildHypaRetrievalTexts(state: SupaState): string[] {
  return state.hypaChunks
    .filter((value, index, self) => self.indexOf(value) === index)
    .map((value) => {
      if (state.db.removePunctuationHypa) {
        return stripPunctuation(value);
      }

      return value;
    })
    .filter((value) => {
      return !stripPunctuation(state.supaMemory).includes(
        stripPunctuation(value),
      );
    });
}

/**
 * Runs the hypa similarity search for asHyper runs and records the result.
 * asHyper 실행에 대한 hypa 유사도 검색을 실행하고 결과를 기록함.
 */
async function runHypaSimilarity(
  state: SupaState,
): Promise<SupaMemoryResult | null> {
  const hypa = new HypaProcesser(
    state.db.hypaModel,
    undefined,
    state.room.id
      ? `supa-hypa:${state.char.chaId}:${state.room.id}`
      : undefined,
  );
  hypa.oaikey = state.db.supaMemoryKey;
  state.hypaChunks = state.hypaChunks.filter((value) => value.length > 1);
  if (state.hypaChunks.length === 0) return null;

  const retrievalTexts = buildHypaRetrievalTexts(state);
  if (!(await hypa.prepareServerTextIndex(retrievalTexts))) {
    await hypa.addText(retrievalTexts);
  }

  const filteredChat = state.chats.filter(
    (r) => r.role !== "system" && r.role !== "function",
  );
  const s = await hypa.similaritySearch(
    stringlizeChat(filteredChat.slice(0, 4), state.char.name, false),
    3,
  );
  state.hypaResult = "";
  if (s.length > 0) {
    state.hypaResult = "past events: " + s.slice(0, 3);
    state.tokens += await state.tokenizer.tokenizeChat({
      role: "assistant",
      content: state.hypaResult,
      memo: "hypaMemory",
    });
    state.tokens += 10;
  }

  return null;
}

function resolveSupaCompletionModel(supaModelType: string): string {
  if (supaModelType === "curie") return "text-curie-001";
  if (supaModelType === "instruct35") return "gpt-3.5-turbo-instruct";
  return "text-davinci-003";
}

async function runSupaOpenAISummary(
  stringlizedChat: string,
  state: SupaState,
  supaPrompt: string,
): Promise<SummarizeOutcome> {
  const promptbody = stringlizedChat + "\n\n" + supaPrompt + "\n\nOutput:";

  const da = await globalFetch("https://api.openai.com/v1/completions", {
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + state.db.supaMemoryKey,
    },
    method: "POST",
    body: {
      model: resolveSupaCompletionModel(state.db.supaModelType),
      prompt: promptbody,
      max_tokens: 600,
      temperature: 0,
    },
  });

  try {
    if (!da.ok) {
      return supaError(
        state,
        "SupaMemory: HTTP: " + JSON.stringify(da.data),
      );
    }

    const result = parseChoiceText(da.data);

    if (!result) {
      return supaError(
        state,
        "SupaMemory: HTTP: " + JSON.stringify(da.data),
      );
    }

    return result;
  } catch (error) {
    return supaError(state, "SupaMemory: HTTP: " + error);
  }
}

async function runSupaSubModelSummary(
  stringlizedChat: string,
  state: SupaState,
  supaPrompt: string,
): Promise<SummarizeOutcome> {
  const parsedPrompt = parseChatML(
    supaPrompt.replaceAll("{{slot}}", stringlizedChat),
  );
  const fallback: OpenAIChat[] = [
    {
      role: "user",
      content: stringlizedChat,
    },
    {
      role: "system",
      content: supaPrompt,
    },
  ];
  const promptbody: OpenAIChat[] = parsedPrompt ?? fallback;
  const da = await requestChatData(
    {
      formated: promptbody,
      bias: {},
      useStreaming: false,
      noMultiGen: true,
      currentChar: state.arg.currentChar,
      triggerTarget: state.arg.chatTarget,
    },
    "memory",
  );
  if (
    da.type === "fail" ||
    da.type === "streaming" ||
    da.type === "multiline"
  ) {
    return supaError(
      state,
      "SupaMemory: HTTP: " + (da.type === "fail" ? da.result : da.type),
    );
  }

  return da.result;
}

/**
 * Summarizes the given text with the configured SupaMemory model, returning
 * either the summary or an error result.
 * 설정된 SupaMemory 모델로 주어진 텍스트를 요약하여 요약문 또는 오류
 * 결과를 반환함.
 */
async function runSupaSummarize(
  stringlizedChat: string,
  state: SupaState,
): Promise<SummarizeOutcome> {
  if (state.db.supaModelType === "distilbart") {
    try {
      const sum = await runSummarizer(stringlizedChat);
      return sum;
    } catch (error) {
      return supaError(state, "SupaMemory: Summarizer: " + String(error));
    }
  }

  const supaPrompt =
    state.db.supaMemoryPrompt === ""
      ? DEFAULT_SUPA_PROMPT
      : state.db.supaMemoryPrompt;

  if (state.db.supaModelType !== "subModel") {
    return await runSupaOpenAISummary(stringlizedChat, state, supaPrompt);
  }

  return await runSupaSubModelSummary(stringlizedChat, state, supaPrompt);
}

function supaSpeakerName(cont: OpenAIChat, state: SupaState): string {
  if (cont.role !== "assistant") return state.userName;
  return state.char.type === "group" ? "" : state.char.name;
}

interface AccumulateResult {
  filled: boolean;
  stringlizedChat: string;
  spiceLen: number;
}

/**
 * Accumulates chats into one summary chunk up to the chunk size limit.
 * 청크 크기 제한까지 채팅을 요약 청크 하나로 누적함.
 */
function accumulateSupaChunk(
  state: SupaState,
  maxChunkSize: number,
): AccumulateResult {
  let chunkSize = 0;
  let stringlizedChat = "";
  let spiceLen = 0;

  while (spiceLen < state.chats.length) {
    const cont = state.chats[spiceLen];
    const tokens = state.chatTokenCounts[spiceLen];

    if (chunkSize + tokens > maxChunkSize) {
      if (
        stringlizedChat === "" &&
        cont.role !== "function" &&
        cont.role !== "system"
      ) {
        stringlizedChat += `${supaSpeakerName(cont, state)}: ${cont.content}\n\n`;
        spiceLen += 1;
        state.tokens -= tokens;
      }

      state.lastId = cont.memo ?? state.lastId;
      return { filled: true, stringlizedChat, spiceLen };
    }

    stringlizedChat += `${supaSpeakerName(cont, state)}: ${cont.content}\n\n`;
    spiceLen += 1;
    state.tokens -= tokens;
    chunkSize += tokens;
  }

  return { filled: false, stringlizedChat: "", spiceLen: 0 };
}

interface ExhaustionOutcome {
  next: "retry" | "fits" | "error";
  maxChunkSize: number;
  error: SupaMemoryResult | null;
}

/**
 * Handles running out of chats while filling a chunk: summarizes the memory
 * once, then shrinks the chunk size until it gives up.
 * 청크를 채우는 동안 채팅이 떨어지는 상황을 처리함: 메모리를 한 번
 * 요약한 뒤 포기할 때까지 청크 크기를 줄임.
 */
async function handleChunkExhaustion(options: {
  state: SupaState;
  beforeToken: number;
  summarized: boolean;
  maxChunkSize: number;
  maxContextTokens: number;
}): Promise<ExhaustionOutcome> {
  const { state, beforeToken, summarized, maxChunkSize, maxContextTokens } =
    options;
  state.tokens = beforeToken;

  if (summarized) {
    if (maxChunkSize < 500) {
      return {
        next: "error",
        maxChunkSize,
        error: supaError(
          state,
          "Not Enough Tokens to summarize in SupaMemory",
        ),
      };
    }

    return { next: "retry", maxChunkSize: maxChunkSize * 0.7, error: null };
  }

  const result = await runSupaSummarize(state.supaMemory, state);
  if (typeof result !== "string") {
    return { next: "error", maxChunkSize, error: result };
  }
  state.tokens -= await tokenize(state.supaMemory);
  state.tokens += await tokenize(result + "\n\n");
  state.supaMemory = result + "\n\n";
  if (state.tokens <= maxContextTokens) {
    return { next: "fits", maxChunkSize, error: null };
  }

  return { next: "retry", maxChunkSize, error: null };
}

/**
 * Fills one summary chunk, restoring the token budget whenever the chats run
 * out before the chunk is complete.
 * 하나의 요약 청크를 채우며, 청크가 완성되기 전에 채팅이 떨어지면 토큰
 * 예산을 복원함.
 */
async function fillSupaChunk(
  state: SupaState,
  beforeToken: number,
  initialMaxChunkSize: number,
  maxContextTokens: number,
): Promise<ChunkFillOutcome> {
  let maxChunkSize = initialMaxChunkSize;
  let summarized = false;
  let accumulated = await accumulateSupaChunk(state, maxChunkSize);

  while (!accumulated.filled) {
    const exhaustion = await handleChunkExhaustion({
      state,
      beforeToken,
      summarized,
      maxChunkSize,
      maxContextTokens,
    });
    if (exhaustion.error) return { kind: "error", result: exhaustion.error };
    if (exhaustion.next === "fits") return { kind: "fits" };

    maxChunkSize = exhaustion.maxChunkSize;
    summarized = true;
    accumulated = await accumulateSupaChunk(state, maxChunkSize);
  }

  return {
    kind: "filled",
    stringlizedChat: accumulated.stringlizedChat,
    spiceLen: accumulated.spiceLen,
  };
}

/**
 * Appends the summarized chunk text into the running supa memory, reusing
 * leftover token space from recent paragraphs.
 * 요약된 청크 텍스트를 진행 중인 supa 메모리에 추가하며, 최근 단락에서
 * 남은 토큰 공간을 재사용함.
 */
async function appendSummarizedChunk(
  state: SupaState,
  stringlizedChat: string,
): Promise<SupaMemoryResult | null> {
  if (stringlizedChat === "") return null;

  const result = await runSupaSummarize(stringlizedChat, state);
  if (typeof result !== "string") return result;

  const tokenz = await tokenize(result + "\n\n");
  state.hypaChunks.push(result.replace(/\n+/g, "\n"));

  let supaMemoryList = state.supaMemory
    .split("\n\n")
    .filter((value) => value.length > 1);
  if (supaMemoryList.length >= (state.arg.asHyper ? 3 : 4)) {
    const oldSupaMemory = state.supaMemory;
    const reSummarized = await runSupaSummarize(state.supaMemory, state);
    if (typeof reSummarized !== "string") return reSummarized;

    state.supaMemory = reSummarized;
    state.tokens -= await tokenize(oldSupaMemory);
    state.tokens += await tokenize(state.supaMemory);
  }
  supaMemoryList = state.supaMemory
    .split("\n\n")
    .filter((value) => value.length > 1);
  supaMemoryList.push(result.replace(/\n+/g, "\n"));
  state.tokens += tokenz;
  state.supaMemory = supaMemoryList.join("\n\n");

  return null;
}

/**
 * Runs the SupaMemory summarization loop until the tokens fit the context.
 * 토큰이 컨텍스트에 맞을 때까지 SupaMemory 요약 루프를 실행함.
 */
async function runSupaSummarizationLoop(
  state: SupaState,
  maxContextTokens: number,
): Promise<SupaMemoryResult | null> {
  while (state.tokens > maxContextTokens) {
    const beforeToken = state.tokens;
    const maxChunkSize = Math.min(
      Math.floor(maxContextTokens / 3),
      state.db.maxSupaChunkSize,
    );
    const fill = await fillSupaChunk(
      state,
      beforeToken,
      maxChunkSize,
      maxContextTokens,
    );
    if (fill.kind === "error") return fill.result;
    if (fill.kind === "fits") break;

    state.chats.splice(0, fill.spiceLen);
    state.chatTokenCounts.splice(0, fill.spiceLen);

    const appendError = await appendSummarizedChunk(
      state,
      fill.stringlizedChat,
    );
    if (appendError) return appendError;
  }

  return null;
}

function buildSupaFinalResult(state: SupaState): SupaMemoryResult {
  state.chats.unshift({
    role: "system",
    content: state.supaMemory,
    memo: "supaMemory",
  });

  if (state.arg.asHyper) {
    if (state.hypaResult !== "") {
      state.chats.unshift({
        role: "system",
        content: state.hypaResult,
        memo: "hypaMemory",
      });
    }

    if (state.HypaData.length > 0 && state.HypaData[0].id === state.lastId) {
      state.HypaData[0].hypa = state.hypaChunks;
      state.HypaData[0].supa = state.supaMemory;
    } else {
      state.HypaData.unshift({
        id: state.lastId,
        hypa: state.hypaChunks,
        supa: state.supaMemory,
      });
    }

    return {
      currentTokens: state.tokens,
      chats: state.chats,
      memory: "hypa:\n" + JSON.stringify(state.HypaData, null, 2),
      lastId: state.lastId,
    };
  }

  return {
    currentTokens: state.tokens,
    chats: state.chats,
    memory: state.lastId + "\n" + state.supaMemory,
    lastId: state.lastId,
  };
}

/**
 * Runs the overflowing SupaMemory path: loads stored memory, optionally runs
 * hypa similarity, and summarizes until the tokens fit the context.
 * 넘치는 SupaMemory 경로를 실행함: 저장된 메모리를 로드하고, 선택적으로
 * hypa 유사도를 실행하며, 토큰이 컨텍스트에 맞을 때까지 요약함.
 */
async function runSupaOverflow(
  state: SupaState,
  maxContextTokens: number,
): Promise<SupaMemoryResult> {
  state.chatTokenCounts = await state.tokenizer.tokenizeChatsDetailed(
    state.chats,
  );

  const coIndex = findNewChatIndex(state.chats);
  if (coIndex !== -1) discardSupaPrefix(state, coIndex);

  const loadError = await loadSupaMemoryData(state);
  if (loadError) return loadError;

  if (state.arg.asHyper) {
    const hypaError = await runHypaSimilarity(state);
    if (hypaError) return hypaError;
  }

  if (state.tokens < maxContextTokens) {
    state.chats.unshift({
      role: "system",
      content: state.supaMemory + "\n\n" + state.hypaResult,
      memo: "supaMemory",
    });
    return { currentTokens: state.tokens, chats: state.chats };
  }

  const loopError = await runSupaSummarizationLoop(state, maxContextTokens);
  if (loopError) return loopError;

  return buildSupaFinalResult(state);
}

export async function supaMemory(
  ...args: SupaMemoryArgs
): Promise<SupaMemoryResult> {
  const [
    chats,
    currentTokens,
    maxContextTokens,
    room,
    char,
    tokenizer,
    arg = {},
  ] = args;
  const db = await loadSupaDb();
  const userName = await getUserName(arg.chatTarget);

  if (arg.asHyper) {
    const nodeResult = await tryRunNodeSupaMemory(
      buildSupaNodeRequest({
        chats,
        currentTokens,
        maxContextTokens,
        room,
        char,
        db,
        userName,
      }),
      tokenizer,
      { currentChar: arg.currentChar, chatTarget: arg.chatTarget },
    );
    if (nodeResult.handled) return nodeResult.result;
  }

  const state: SupaState = {
    chats,
    chatTokenCounts: [],
    tokens: currentTokens + 10,
    db,
    room,
    char,
    tokenizer,
    arg,
    userName,
    supaMemory: "",
    hypaChunks: [],
    lastId: "",
    HypaData: [],
    hypaResult: "",
  };

  if (state.tokens > maxContextTokens) {
    return await runSupaOverflow(state, maxContextTokens);
  }

  return { currentTokens: state.tokens, chats: state.chats };
}