import { CCardLib } from "@risuai/ccardlib";
import type { Message, loreBook } from "@risuai/protocol/domain/database.ts";
import { isNodeServer } from "../../core/platform";
import { forageStorage } from "../../core/globalApi.svelte";
import { NodeStorage } from "../../storage/files/nodeStorage";
import {
  prepareLoreEntriesForServer,
  type PreparedServerLoreEntry,
} from "./loreServerPrepare";
import type {
  LoreMatchLog,
  LoreMatchRequest,
  LoreMatchResult,
  RecursivePromptEntry,
} from "./lorebookPromptTypes";

const REGEX_KEY_PATTERN = /^\/([\s\S]*)\/([dgimsuvy]*)$/;
const COMMENT_PATTERN = /\{\{\/\/.+?\}\}|\{\{comment:.+?\}\}/g;

type MatchText = {
  source: string;
  prompt: string;
  data: string;
};

export type SearchMatchOptions = {
  precomputed: Map<string, LoreMatchResult> | null;
  matchLog: LoreMatchLog[];
  recursivePrompt: RecursivePromptEntry[];
  userName: string;
  resolveMessageDisplayName: (msg: Message) => string;
};

export type ServerMatchContext = {
  fullLore: loreBook[];
  recursiveScanning: boolean;
  loreDepth: number;
  fullWordMatchingSetting: boolean;
  currentChat: Message[];
  userName: string;
  charName: string;
  resolveMessageDisplayName: (msg: Message) => string;
};

export type ServerRecursiveContext = {
  fullLore: loreBook[];
  recursiveScanning: boolean;
  loreDepth: number;
  fullWordMatchingSetting: boolean;
  chatLength: number;
  fmIndex: number;
  currentChat: Message[];
  userName: string;
  charName: string;
  resolveMessageDisplayName: (msg: Message) => string;
};

export type ServerRecursiveLore = {
  entries: Map<number, PreparedServerLoreEntry>;
  activatedIndexes: number[];
  logs: LoreMatchLog[];
};

type ServerDirectiveState = {
  scanDepth: number;
  fullWordMatching: boolean;
  dontSearchWhenRecursive: boolean;
  unsafeRecursiveOverride: boolean;
  searchQueries: Array<{ keys: string[]; all?: boolean }>;
};

/**
 * Builds the cache key for a lore match request.
 * 로어 매치 요청의 캐시 키를 생성함.
 *
 * @param arg - Match request. 매치 요청.
 * @returns Stable cache key string. 안정적인 캐시 키 문자열.
 */
export function loreMatchCacheKey(arg: LoreMatchRequest): string {
  return JSON.stringify([
    arg.keys.map((key) => key.trim()).filter(Boolean),
    arg.searchDepth,
    arg.regex,
    arg.fullWordMatching,
    arg.all ?? false,
    arg.dontSearchWhenRecursive,
  ]);
}

/**
 * Builds candidate text entries for plain and regex matching.
 * 일반 및 정규식 매칭을 위한 후보 텍스트 항목을 생성함.
 *
 * @param messages - Chat messages to search. 검색할 채팅 메시지.
 * @param arg - Match request. 매치 요청.
 * @param options - Search context options. 검색 컨텍스트 옵션.
 * @returns Candidate entries to search. 검색할 후보 항목.
 */
function buildMatchCandidates(
  messages: Message[],
  arg: LoreMatchRequest,
  options: SearchMatchOptions,
): MatchText[] {
  const sliced = messages.slice(
    messages.length - arg.searchDepth,
    messages.length,
  );
  const candidates: MatchText[] = [];
  for (let i = 0; i < sliced.length; i++) {
    const msg = sliced[i];
    if (msg.role === "user") {
      candidates.push({
        source: `message ${i} by user`,
        prompt: `\x01{{${options.userName}}}:` + msg.data + "\x01",
        data: msg.data,
      });
    } else {
      candidates.push({
        source: `message ${i} by char`,
        prompt:
          `\x01{{${options.resolveMessageDisplayName(msg)}}}:` +
          msg.data +
          "\x01",
        data: msg.data,
      });
    }
  }
  if (!arg.dontSearchWhenRecursive) {
    for (const msg of options.recursivePrompt) {
      candidates.push({
        source: "lorebook " + msg.source,
        prompt: msg.prompt,
        data: msg.data,
      });
    }
  }
  return candidates;
}

/**
 * Matches candidates against compiled regex keys.
 * 컴파일된 정규식 키로 후보를 매칭함.
 *
 * @param candidates - Candidate entries to search. 검색할 후보 항목.
 * @param keys - Raw regex key strings. 원본 정규식 키 문자열.
 * @param matchLog - Log receiving match details. 매치 세부 정보를 받는 로그.
 * @returns True when a regex matches. 정규식이 매칭되면 true.
 */
function matchRegexCandidates(
  candidates: MatchText[],
  keys: string[],
  matchLog: LoreMatchLog[],
): boolean {
  const regexes: { regex: RegExp; source: string }[] = [];
  for (const regexString of keys) {
    const parsed = regexString.match(REGEX_KEY_PATTERN);
    if (!parsed) return false;
    const [, pattern, flags] = parsed;
    try {
      regexes.push({
        regex: new RegExp(pattern, flags),
        source: regexString,
      });
    } catch {
      return false;
    }
  }
  for (const text of candidates) {
    for (const { regex, source } of regexes) {
      regex.lastIndex = 0;
      if (regex.test(text.data)) {
        matchLog.push({
          prompt: text.prompt,
          source: text.source,
          activated: source,
        });
        return true;
      }
    }
  }
  return false;
}

/**
 * Normalizes candidate text for case-insensitive plain matching.
 * 대소문자 무시 일반 매칭을 위해 후보 텍스트를 정규화함.
 *
 * @param candidates - Candidate entries to normalize. 정규화할 후보 항목.
 * @returns Normalized candidates. 정규화된 후보.
 */
function normalizeCandidates(candidates: MatchText[]): MatchText[] {
  const result: MatchText[] = [];
  for (const candidate of candidates) {
    result.push({
      source: candidate.source,
      prompt: candidate.prompt
        .toLocaleLowerCase()
        .replace(COMMENT_PATTERN, ""),
      data: candidate.data.toLocaleLowerCase().replace(COMMENT_PATTERN, ""),
    });
  }
  return result;
}

type MessageScanResult = {
  matchedAny: boolean;
  allMatched: boolean;
};

/**
 * Scans one candidate using full-word key matching.
 * 전체 단어 키 매칭을 사용하여 후보 하나를 검사함.
 *
 * @param text - Normalized candidate text. 정규화된 후보 텍스트.
 * @param keys - Search keys. 검색 키.
 * @param allMode - Whether all keys must match. 모든 키 매칭 필요 여부.
 * @param matchLog - Log receiving match details. 매치 세부 정보를 받는 로그.
 * @returns Scan outcome flags. 검사 결과 플래그.
 */
function scanFullWord(
  text: MatchText,
  keys: string[],
  allMode: boolean,
  matchLog: LoreMatchLog[],
): MessageScanResult {
  const words = text.data.split(" ");
  let matchedAny = false;
  let allMatched = true;
  for (const key of keys) {
    if (words.includes(key.toLocaleLowerCase())) {
      matchLog.push({
        prompt: text.prompt,
        source: text.source,
        activated: key,
      });
      matchedAny = true;
      if (!allMode) break;
    } else if (allMode) {
      allMatched = false;
    }
  }
  return { matchedAny, allMatched };
}

/**
 * Scans one candidate using partial-word key matching.
 * 부분 단어 키 매칭을 사용하여 후보 하나를 검사함.
 *
 * @param text - Normalized candidate text. 정규화된 후보 텍스트.
 * @param keys - Search keys. 검색 키.
 * @param allMode - Whether all keys must match. 모든 키 매칭 필요 여부.
 * @param matchLog - Log receiving match details. 매치 세부 정보를 받는 로그.
 * @returns Scan outcome flags. 검사 결과 플래그.
 */
function scanPartialWord(
  text: MatchText,
  keys: string[],
  allMode: boolean,
  matchLog: LoreMatchLog[],
): MessageScanResult {
  const data = text.data.replace(/ /g, "");
  let matchedAny = false;
  let allMatched = true;
  for (const key of keys) {
    const realKey = key.toLocaleLowerCase().replace(/ /g, "");
    if (data.includes(realKey)) {
      matchLog.push({
        prompt: text.prompt,
        source: text.source,
        activated: key,
      });
      matchedAny = true;
      if (!allMode) break;
    } else if (allMode) {
      allMatched = false;
    }
  }
  return { matchedAny, allMatched };
}

/**
 * Matches normalized candidates using plain key matching.
 * 일반 키 매칭을 사용하여 정규화된 후보를 매칭함.
 *
 * @param candidates - Normalized candidates. 정규화된 후보.
 * @param keys - Search keys. 검색 키.
 * @param options - Full-word and all-mode matching flags. 전체 단어 및 전체 매칭 플래그.
 * @param matchLog - Log receiving match details. 매치 세부 정보를 받는 로그.
 * @returns True when the candidates match. 후보가 매칭되면 true.
 */
function matchPlainCandidates(
  candidates: MatchText[],
  keys: string[],
  options: { fullWordMatching: boolean; allMode: boolean },
  matchLog: LoreMatchLog[],
): boolean {
  let allModeMatched = true;
  for (const text of candidates) {
    const result = options.fullWordMatching
      ? scanFullWord(text, keys, options.allMode, matchLog)
      : scanPartialWord(text, keys, options.allMode, matchLog);
    if (result.matchedAny && !options.allMode) return true;
    if (!result.allMatched) allModeMatched = false;
  }
  return options.allMode && allModeMatched;
}

/**
 * Searches chat messages for a lore match request.
 * 로어 매치 요청에 대해 채팅 메시지를 검색함.
 *
 * @param messages - Chat messages to search. 검색할 채팅 메시지.
 * @param arg - Match request. 매치 요청.
 * @param options - Search context options. 검색 컨텍스트 옵션.
 * @returns True when the request matches. 요청이 매칭되면 true.
 */
export function searchLoreMatch(
  messages: Message[],
  arg: LoreMatchRequest,
  options: SearchMatchOptions,
): boolean {
  const precomputed = options.precomputed?.get(loreMatchCacheKey(arg));
  if (precomputed) {
    options.matchLog.push(...precomputed.logs);
    return precomputed.matched;
  }
  const keys: string[] = [];
  for (const key of arg.keys) {
    const trimmed = key.trim();
    if (trimmed.length > 0) keys.push(trimmed);
  }
  const candidates = buildMatchCandidates(messages, arg, options);
  if (arg.regex) return matchRegexCandidates(candidates, keys, options.matchLog);
  const normalized = normalizeCandidates(candidates);
  return matchPlainCandidates(
    normalized,
    keys,
    { fullWordMatching: arg.fullWordMatching, allMode: arg.all ?? false },
    options.matchLog,
  );
}

/**
 * Applies one directive during server-side match request extraction.
 * 서버 측 매치 요청 추출 중 지시문 하나를 적용함.
 *
 * @param state - Mutable directive state. 가변 지시문 상태.
 * @param name - Directive name. 지시문 이름.
 * @param arg - Directive arguments. 지시문 인자.
 */
function applyServerDirective(
  state: ServerDirectiveState,
  name: string,
  arg: string[],
): void {
  switch (name) {
    case "scan_depth":
      state.scanDepth = Number.parseInt(arg[0]);
      return;
    case "additional_keys":
    case "exclude_keys":
      state.searchQueries.push({ keys: arg });
      return;
    case "exclude_keys_all":
      state.searchQueries.push({ keys: arg, all: true });
      return;
    case "match_full_word":
      state.fullWordMatching = true;
      return;
    case "match_partial_word":
      state.fullWordMatching = false;
      return;
    case "no_recursive_search":
      state.dontSearchWhenRecursive = true;
      return;
    case "recursive":
      state.unsafeRecursiveOverride = true;
      return;
    default:
      return;
  }
}

/**
 * Checks whether lore content contains a raw fallback decorator line.
 * 로어 내용에 원본 대체 데코레이터 줄이 있는지 확인함.
 *
 * @param content - Lore content text. 로어 내용 텍스트.
 * @returns True when a raw fallback line exists. 원본 대체 줄이 있으면 true.
 */
function hasRawFallbackLine(content: string): boolean {
  for (const line of content.split("\n")) {
    if (line.trim().startsWith("@@@")) return true;
  }
  return false;
}

/**
 * Collects match requests from one server-side lore entry.
 * 서버 측 로어 항목 하나에서 매치 요청을 수집함.
 *
 * @param lore - Lore entry to inspect. 검사할 로어 항목.
 * @param defaults - Default scan settings. 기본 스캔 설정.
 * @param requests - Request map receiving entries. 항목을 받는 요청 맵.
 * @returns False when server matching must be aborted. 서버 매칭을 중단해야 하면 false.
 */
function collectLoreServerRequests(
  lore: loreBook,
  defaults: { scanDepth: number; fullWordMatching: boolean },
  requests: Map<string, LoreMatchRequest>,
): boolean {
  if (!lore.alwaysActive && !lore.key) return true;
  if (hasRawFallbackLine(lore.content)) return false;
  const state: ServerDirectiveState = {
    scanDepth: defaults.scanDepth,
    fullWordMatching: defaults.fullWordMatching,
    dontSearchWhenRecursive: false,
    unsafeRecursiveOverride: false,
    searchQueries: [],
  };
  CCardLib.decorator.parse(lore.content, (name, arg) => {
    applyServerDirective(state, name, arg);
  });
  if (state.unsafeRecursiveOverride || !Number.isFinite(state.scanDepth)) {
    return false;
  }
  appendServerActivationQueries(lore, state);
  addServerRequests(lore, state, requests);
  return true;
}

/**
 * Appends the base activation key queries to server directive state.
 * 서버 지시문 상태에 기본 활성화 키 쿼리를 추가함.
 *
 * @param lore - Lore entry being inspected. 검사할 로어 항목.
 * @param state - Mutable server directive state. 가변 서버 지시문 상태.
 */
function appendServerActivationQueries(
  lore: loreBook,
  state: ServerDirectiveState,
): void {
  if (lore.alwaysActive) return;
  state.searchQueries.push({ keys: lore.key.split(",") });
  if (lore.secondkey && lore.selective) {
    state.searchQueries.push({ keys: lore.secondkey.split(",") });
  }
}

/**
 * Adds all collected queries as match requests into the request map.
 * 수집된 모든 쿼리를 매치 요청으로 요청 맵에 추가함.
 *
 * @param lore - Lore entry being inspected. 검사할 로어 항목.
 * @param state - Server directive state. 서버 지시문 상태.
 * @param requests - Request map receiving entries. 항목을 받는 요청 맵.
 */
function addServerRequests(
  lore: loreBook,
  state: ServerDirectiveState,
  requests: Map<string, LoreMatchRequest>,
): void {
  for (const query of state.searchQueries) {
    const request: LoreMatchRequest = {
      keys: query.keys,
      searchDepth: state.scanDepth,
      regex: lore.useRegex ?? false,
      fullWordMatching: state.fullWordMatching,
      all: query.all,
      dontSearchWhenRecursive: state.dontSearchWhenRecursive,
    };
    requests.set(loreMatchCacheKey(request), request);
  }
}

/**
 * Builds server compute messages for the requested search depth.
 * 요청된 검색 깊이에 대한 서버 계산 메시지를 생성함.
 *
 * @param messages - Current chat messages. 현재 채팅 메시지.
 * @param searchDepth - Maximum message depth. 최대 메시지 깊이.
 * @param resolveMessageDisplayName - Display name resolver. 표시 이름 해석자.
 * @returns Compute messages. 계산 메시지.
 */
function buildLoreMatchMessages(
  messages: Message[],
  searchDepth: number,
  resolveMessageDisplayName: (msg: Message) => string,
) {
  const sliced = searchDepth > 0 ? messages.slice(-searchDepth) : [];
  return sliced.map((msg) => ({
    role: msg.role,
    data: msg.data,
    displayName: resolveMessageDisplayName(msg),
  }));
}

/**
 * Collects all server-side lore match requests for a context.
 * 컨텍스트에 대한 모든 서버 측 로어 매치 요청을 수집함.
 *
 * @param context - Server match context. 서버 매치 컨텍스트.
 * @returns Request map, or null when collection is aborted. 요청 맵, 수집이 중단되면 null.
 */
function collectAllServerRequests(
  context: ServerMatchContext,
): Map<string, LoreMatchRequest> | null {
  if (context.fullLore.some((lore) => lore.mode === "child")) return null;
  const requests = new Map<string, LoreMatchRequest>();
  try {
    for (const lore of context.fullLore) {
      const ok = collectLoreServerRequests(
        lore,
        {
          scanDepth: context.loreDepth,
          fullWordMatching: context.fullWordMatchingSetting,
        },
        requests,
      );
      if (!ok) return null;
    }
  } catch {
    return null;
  }
  return requests;
}

/**
 * Summarizes a request map for a server batch call.
 * 서버 배치 호출을 위해 요청 맵을 요약함.
 *
 * @param requests - Request map to summarize. 요약할 요청 맵.
 * @returns Keys, values, and maximum search depth. 키, 값, 최대 검색 깊이.
 */
function summarizeServerRequests(requests: Map<string, LoreMatchRequest>): {
  requestKeys: string[];
  requestValues: LoreMatchRequest[];
  maxDepth: number;
} {
  const requestKeys: string[] = [];
  const requestValues: LoreMatchRequest[] = [];
  let maxDepth = 0;
  for (const [key, request] of requests.entries()) {
    requestKeys.push(key);
    requestValues.push(request);
    if (request.searchDepth > maxDepth) maxDepth = request.searchDepth;
  }
  return { requestKeys, requestValues, maxDepth };
}

/**
 * Prepares precomputed server-side plain lore matches on Node runtimes.
 * Node 런타임에서 사전 계산된 서버 측 일반 로어 매치를 준비함.
 *
 * @param context - Server match context. 서버 매치 컨텍스트.
 * @returns Match result map, or null when unavailable. 매치 결과 맵, 사용할 수 없으면 null.
 */
export async function prepareServerLoreMatches(
  context: ServerMatchContext,
): Promise<Map<string, LoreMatchResult> | null> {
  if (context.recursiveScanning || !isNodeServer) return null;
  const storage = forageStorage.realStorage;
  if (!(storage instanceof NodeStorage)) return null;
  const requests = collectAllServerRequests(context);
  if (!requests || requests.size === 0) return null;
  const { requestKeys, requestValues, maxDepth } =
    summarizeServerRequests(requests);
  const messages = buildLoreMatchMessages(
    context.currentChat,
    maxDepth,
    context.resolveMessageDisplayName,
  );
  try {
    const results = await storage.loreMatchBatch({
      messages,
      requests: requestValues,
      username: context.userName,
      charName: context.charName,
    });
    if (results.length !== requestKeys.length) return null;
    return new Map(
      requestKeys.map(
        (key, index): [string, LoreMatchResult] => [key, results[index]],
      ),
    );
  } catch (error) {
    console.warn("Server lore matching failed; using browser matcher", error);
    return null;
  }
}

/**
 * Resolves recursive lore on the Node compute runtime.
 * Node 계산 런타임에서 재귀 로어를 해석함.
 *
 * @param context - Server recursive context. 서버 재귀 컨텍스트.
 * @returns Recursive lore result, or null when unavailable. 재귀 로어 결과, 사용할 수 없으면 null.
 */
export async function prepareServerRecursiveLore(
  context: ServerRecursiveContext,
): Promise<ServerRecursiveLore | null> {
  if (!context.recursiveScanning || !isNodeServer) return null;
  const storage = forageStorage.realStorage;
  if (!(storage instanceof NodeStorage)) return null;
  const prepared = prepareLoreEntriesForServer(context.fullLore, {
    scanDepth: context.loreDepth,
    fullWordMatching: context.fullWordMatchingSetting,
    recursiveScanning: context.recursiveScanning,
    chatLength: context.chatLength,
    greetingIndex: context.fmIndex + 1,
  });
  if (!prepared) return null;
  const maxDepth = Math.max(...prepared.map((entry) => entry.scanDepth), 0);
  const messages = buildLoreMatchMessages(
    context.currentChat,
    maxDepth,
    context.resolveMessageDisplayName,
  );
  try {
    const result = await storage.loreResolve({
      messages,
      entries: prepared,
      username: context.userName,
      charName: context.charName,
    });
    return {
      entries: new Map(prepared.map((entry) => [entry.index, entry])),
      activatedIndexes: result.activatedIndexes,
      logs: result.logs,
    };
  } catch (error) {
    console.warn(
      "Server recursive lore resolution failed; using browser engine",
      error,
    );
    return null;
  }
}
