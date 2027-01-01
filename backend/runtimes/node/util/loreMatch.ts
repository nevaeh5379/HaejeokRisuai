import type {
  LoreMatchLog,
  LoreMatchRequestItem,
  LoreMatchResult,
  LoreMessage,
} from "../../../../shared/protocol/compute.ts";

/** Recursive lorebook entry text scanned alongside chat messages. 채팅 메시지와 함께 스캔되는 재귀 로어북 항목 텍스트. */
export interface RecursivePrompt {
  prompt: string;
  data: string;
  source: string;
}

/** Options controlling display names and recursive lore prompts. 표시 이름과 재귀 로어 프롬프트를 제어하는 옵션. */
export interface LoreScanOptions {
  username?: string;
  charName?: string;
  recursivePrompts?: readonly RecursivePrompt[];
}

interface LoreMessageEntry {
  source: string;
  prompt: string;
  data: string;
}

interface LoreRegexLiteral {
  pattern: string;
  flags: string;
}

const MAX_LORE_SEARCH_DEPTH = 10000;
const MAX_LORE_REGEX_PATTERN_LENGTH = 2048;
const LORE_REGEX_FLAGS = /^[dgimsuvy]*$/;

function normalizeKeys(keys: readonly string[]): string[] {
  return keys
    .map((key) => key.trim())
    .filter((key) => key.length > 0);
}

function parseLoreRegexLiteral(value: string): LoreRegexLiteral | null {
  if (!value.startsWith("/")) return null;
  const separator = value.lastIndexOf("/");
  if (separator <= 0) return null;
  const pattern = value.slice(1, separator);
  const flags = value.slice(separator + 1);
  if (pattern.length > MAX_LORE_REGEX_PATTERN_LENGTH) return null;
  if (!LORE_REGEX_FLAGS.test(flags)) return null;
  return { pattern, flags };
}

function buildMessageList(
  messages: readonly LoreMessage[],
  depth: number,
  username: string,
  charName: string,
): LoreMessageEntry[] {
  const sliced = messages.slice(messages.length - depth, messages.length);
  return sliced.map((msg, index) => {
    const isUser = msg.role === "user";
    const displayName = isUser ? username : msg.displayName || charName;
    return {
      source: `message ${index} by ${isUser ? "user" : "char"}`,
      prompt: `\x01{{${displayName}}}:${msg.data}\x01`,
      data: msg.data,
    };
  });
}

function toRecursiveEntries(
  prompts: readonly RecursivePrompt[],
): LoreMessageEntry[] {
  return prompts.map((item) => ({
    source: `lorebook ${item.source}`,
    prompt: item.prompt,
    data: item.data,
  }));
}

function stripCommentTags(text: string): string {
  return text
    .toLocaleLowerCase()
    .replace(/\{\{\/\/(.+?)\}\}/g, "")
    .replace(/\{\{comment:(.+?)\}\}/g, "");
}

function toKeywordEntries(messageList: LoreMessageEntry[]): LoreMessageEntry[] {
  return messageList.map((message) => ({
    source: message.source,
    prompt: stripCommentTags(message.prompt),
    data: stripCommentTags(message.data),
  }));
}

function testRegexPattern(
  message: LoreMessageEntry,
  key: string,
): boolean | null {
  const parsed = parseLoreRegexLiteral(key);
  if (!parsed) return null;
  try {
    // Lorebook regexes are explicitly authored by the user. The literal is
    // length-bounded and flags are allowlisted above before construction.
    return new RegExp(parsed.pattern, parsed.flags).test(message.data);
  } catch {
    return null;
  }
}

function matchRegexRequest(
  messageList: LoreMessageEntry[],
  keys: string[],
): LoreMatchResult {
  for (const message of messageList) {
    for (const key of keys) {
      const matched = testRegexPattern(message, key);
      if (matched === null) return { matched: false, logs: [] };
      if (matched) {
        return {
          matched: true,
          logs: [
            { prompt: message.prompt, source: message.source, activated: key },
          ],
        };
      }
    }
  }
  return { matched: false, logs: [] };
}

function keyMatches(
  message: LoreMessageEntry,
  key: string,
  fullWordMatching: boolean,
): boolean {
  if (fullWordMatching) {
    return message.data.split(" ").includes(key.toLocaleLowerCase());
  }
  const text = message.data.replace(/ /g, "");
  return text.includes(key.toLocaleLowerCase().replace(/ /g, ""));
}

function messageKeyOutcome(
  message: LoreMessageEntry,
  keys: string[],
  fullWordMatching: boolean,
): { hitKeys: string[]; missed: boolean } {
  const hitKeys: string[] = [];
  let missed = false;
  for (const key of keys) {
    if (keyMatches(message, key, fullWordMatching)) hitKeys.push(key);
    else missed = true;
  }
  return { hitKeys, missed };
}

function matchKeywordRequest(
  messageList: LoreMessageEntry[],
  keys: string[],
  allMode: boolean,
  fullWordMatching: boolean,
): LoreMatchResult {
  const logs: LoreMatchLog[] = [];
  let allKeysMatched = true;
  for (const message of messageList) {
    const outcome = messageKeyOutcome(message, keys, fullWordMatching);
    if (outcome.missed && allMode) allKeysMatched = false;
    for (const key of outcome.hitKeys) {
      logs.push({
        prompt: message.prompt,
        source: message.source,
        activated: key,
      });
      if (!allMode) return { matched: true, logs };
    }
  }
  return { matched: allMode && allKeysMatched, logs };
}

/**
 * Matches one lore scan request against chat messages and recursive prompts.
 * 채팅 메시지와 재귀 프롬프트에 대해 로어 스캔 요청 하나를 매칭한다.
 *
 * @param messages - Ordered chat messages. 정렬된 채팅 메시지 목록.
 * @param request - Typed lore match request. 타입화된 로어 매치 요청.
 * @param options - Speaker names and recursive prompts. 화자 이름 및 재귀 프롬프트 옵션.
 * @returns Match state and activation logs. 매치 여부와 활성화 로그.
 */
function matchLoreRequest(
  messages: readonly LoreMessage[],
  request: LoreMatchRequestItem,
  options: LoreScanOptions = {},
): LoreMatchResult {
  const searchDepth = Math.min(
    MAX_LORE_SEARCH_DEPTH,
    Math.max(0, Math.floor(request.searchDepth || 0)),
  );
  let messageList = buildMessageList(
    messages,
    searchDepth,
    options.username ?? "",
    options.charName ?? "",
  );
  if (!request.dontSearchWhenRecursive && options.recursivePrompts) {
    messageList = messageList.concat(
      toRecursiveEntries(options.recursivePrompts),
    );
  }
  const keys = normalizeKeys(request.keys);
  if (request.regex) return matchRegexRequest(messageList, keys);
  return matchKeywordRequest(
    toKeywordEntries(messageList),
    keys,
    request.all === true,
    request.fullWordMatching,
  );
}

/**
 * Evaluates a batch of lore scan requests against chat messages.
 * 채팅 메시지에 대해 여러 로어 스캔 요청을 일괄 평가한다.
 *
 * @param messages - Ordered chat messages. 정렬된 채팅 메시지 목록.
 * @param requests - Typed lore match requests. 타입화된 로어 매치 요청 목록.
 * @param options - Speaker names and recursive prompts. 화자 이름 및 재귀 프롬프트 옵션.
 * @returns Per-request match results. 요청별 매치 결과 목록.
 */
function matchLoreBatch(
  messages: readonly LoreMessage[],
  requests: readonly LoreMatchRequestItem[],
  options: LoreScanOptions = {},
): LoreMatchResult[] {
  if (requests.length > 4096) {
    throw new RangeError("Too many lore match requests");
  }
  return requests.map((request) =>
    matchLoreRequest(messages, request, options),
  );
}

export { matchLoreRequest, matchLoreBatch };
