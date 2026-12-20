import type {
  LoreMatchLog,
  LoreMatchResult,
} from "../../../../shared/protocol/compute.ts";
import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";

interface LoreScanOptions {
  username?: unknown;
  charName?: unknown;
  recursivePrompts?: unknown;
}

interface LoreMessageEntry {
  source: string;
  prompt: string;
  data: string;
}

interface LoreScanRequestView {
  keys: string[];
  searchDepth: number;
  regex: boolean;
  all: boolean;
  fullWordMatching: boolean;
  dontSearchWhenRecursive: boolean;
}

interface LoreRegexLiteral {
  pattern: string;
  flags: string;
}

const MAX_LORE_SEARCH_DEPTH = 10000;
const MAX_LORE_REGEX_PATTERN_LENGTH = 2048;
const LORE_REGEX_FLAGS = /^[dgimsuvy]*$/;

function readField(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object") return undefined;
  return objectProperty(value, key);
}

function normalizeKeys(keys: unknown): string[] {
  if (!Array.isArray(keys)) return [];
  return keys
    .map((key: unknown) => String(key ?? "").trim())
    .filter((key) => key.length > 0);
}

function parseLoreRegexLiteral(value: unknown): LoreRegexLiteral | null {
  if (typeof value !== "string" || !value.startsWith("/")) return null;
  const separator = value.lastIndexOf("/");
  if (separator <= 0) return null;
  const pattern = value.slice(1, separator);
  const flags = value.slice(separator + 1);
  if (pattern.length > MAX_LORE_REGEX_PATTERN_LENGTH) return null;
  if (!LORE_REGEX_FLAGS.test(flags)) return null;
  return { pattern, flags };
}

function buildMessageList(
  messages: readonly object[],
  depth: number,
  username: string,
  charName: string,
): LoreMessageEntry[] {
  const sliced = messages.slice(messages.length - depth, messages.length);
  return sliced.map((msg, index) => {
    const isUser = readField(msg, "role") === "user";
    const displayName = isUser
      ? username
      : readField(msg, "displayName") || charName;
    const data = String(readField(msg, "data") ?? "");
    return {
      source: `message ${index} by ${isUser ? "user" : "char"}`,
      prompt: `\x01{{${displayName}}}:${data}\x01`,
      data,
    };
  });
}

function toRequestView(value: unknown): LoreScanRequestView {
  return {
    keys: normalizeKeys(readField(value, "keys")),
    searchDepth: Math.min(
      MAX_LORE_SEARCH_DEPTH,
      Math.max(0, Math.floor(Number(readField(value, "searchDepth")) || 0)),
    ),
    regex: Boolean(readField(value, "regex")),
    all: readField(value, "all") === true,
    fullWordMatching: Boolean(readField(value, "fullWordMatching")),
    dontSearchWhenRecursive: Boolean(
      readField(value, "dontSearchWhenRecursive"),
    ),
  };
}

function toRecursiveEntries(value: unknown): LoreMessageEntry[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => ({
    source: `lorebook ${String(readField(item, "source") ?? "")}`,
    prompt: String(readField(item, "prompt") ?? ""),
    data: String(readField(item, "data") ?? ""),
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

function testRegexPattern(message: LoreMessageEntry, key: string): boolean | null {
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
          logs: [{ prompt: message.prompt, source: message.source, activated: key }],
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

function matchLoreRequest(
  messages: readonly object[],
  rawRequest: unknown,
  options: LoreScanOptions = {},
): LoreMatchResult {
  const view = toRequestView(rawRequest);
  let messageList = buildMessageList(
    messages,
    view.searchDepth,
    String(options.username ?? ""),
    String(options.charName ?? ""),
  );
  if (
    !view.dontSearchWhenRecursive &&
    Array.isArray(options.recursivePrompts)
  ) {
    messageList = messageList.concat(toRecursiveEntries(options.recursivePrompts));
  }
  if (view.regex) return matchRegexRequest(messageList, view.keys);
  return matchKeywordRequest(
    toKeywordEntries(messageList),
    view.keys,
    view.all,
    view.fullWordMatching,
  );
}

function matchLoreBatch(
  messages: unknown,
  requests: unknown,
  options: LoreScanOptions = {},
): LoreMatchResult[] {
  if (!Array.isArray(messages) || !Array.isArray(requests)) {
    throw new TypeError("messages and requests must be arrays");
  }

  if (requests.length > 4096) {
    throw new RangeError("Too many lore match requests");
  }
  return requests.map((request) =>
    matchLoreRequest(messages, request, options),
  );
}

export { matchLoreRequest, matchLoreBatch };