import { matchLoreRequest, type RecursivePrompt } from "./loreMatch.ts";
import type {
  LoreMatchLog,
  LoreMessage,
  LoreResolveEntry,
  LoreResolveQuery,
  LoreResolveResponse,
} from "../../../../shared/protocol/compute.ts";

interface LoreResolveOptions {
  username?: string;
  charName?: string;
}

interface LoreResolveContext {
  messages: readonly LoreMessage[];
  username: string;
  charName: string;
  recursivePrompts: RecursivePrompt[];
  logs: LoreMatchLog[];
}

function queryRejects(query: LoreResolveQuery, matched: boolean): boolean {
  return query.negative ? matched : !matched;
}

function activateEntry(
  entry: LoreResolveEntry,
  context: LoreResolveContext,
): boolean {
  let activated = entry.activated;
  if (activated && entry.forceState === "none" && !entry.alwaysActive) {
    for (const query of entry.searchQueries) {
      const result = matchLoreRequest(
        context.messages,
        {
          keys: query.keys,
          searchDepth: entry.scanDepth,
          regex: entry.regex,
          fullWordMatching: entry.fullWordMatching,
          all: query.all,
          dontSearchWhenRecursive: entry.dontSearchWhenRecursive,
        },
        {
          username: context.username,
          charName: context.charName,
          recursivePrompts: context.recursivePrompts,
        },
      );
      context.logs.push(...result.logs);
      if (queryRejects(query, result.matched)) {
        activated = false;
        break;
      }
    }
  }

  if (entry.forceState === "activate") activated = true;
  else if (entry.forceState === "deactivate") activated = false;

  return activated;
}

function considerEntry(
  entry: LoreResolveEntry,
  context: LoreResolveContext,
  activatedIndexes: Set<number>,
  activationOrder: number[],
): boolean {
  if (activatedIndexes.has(entry.index)) return false;
  if (!activateEntry(entry, context)) return false;
  activatedIndexes.add(entry.index);
  activationOrder.push(entry.index);
  if (entry.recursive) {
    context.recursivePrompts.push({
      prompt: entry.content,
      data: entry.content,
      source: entry.source || `lorebook ${entry.index}`,
    });
  }
  return entry.recursive;
}

/**
 * Resolves lorebook activation order including recursive passes.
 * 재귀 패스를 포함해 로어북 활성화 순서를 계산한다.
 *
 * @param messages - Ordered chat messages. 정렬된 채팅 메시지 목록.
 * @param entries - Prepared lorebook entries. 준비된 로어북 항목 목록.
 * @param options - Speaker name options. 화자 이름 옵션.
 * @returns Activated entry indexes and match logs. 활성화된 항목 인덱스와 매치 로그.
 */
function resolveLoreEntries(
  messages: readonly LoreMessage[],
  entries: readonly LoreResolveEntry[],
  options: LoreResolveOptions = {},
): LoreResolveResponse {
  if (entries.length > 10000) throw new RangeError("Too many lore entries");

  const context: LoreResolveContext = {
    messages,
    username: options.username ?? "",
    charName: options.charName ?? "",
    recursivePrompts: [],
    logs: [],
  };
  const activatedIndexes = new Set<number>();
  const activationOrder: number[] = [];
  let matching = true;

  while (matching) {
    matching = false;
    for (const entry of entries) {
      if (considerEntry(entry, context, activatedIndexes, activationOrder)) {
        matching = true;
      }
    }
  }

  return {
    activatedIndexes: activationOrder,
    logs: context.logs,
  };
}

export { resolveLoreEntries };
