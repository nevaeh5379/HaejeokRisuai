import { z } from "zod";
import { matchLoreRequest } from "./loreMatch.ts";
import type {
  LoreMatchLog,
  LoreMatchResult,
  LoreMessage,
  LoreResolveResponse,
} from "../../../../shared/protocol/compute.ts";

const loreMessageSchema = z.strictObject({
  role: z.unknown().optional(),
  data: z.unknown().optional(),
  displayName: z.unknown().optional(),
});

const loreQuerySchema = z.strictObject({
  keys: z.unknown().optional(),
  negative: z.unknown().optional(),
  all: z.unknown().optional(),
});

const loreEntrySchema = z.strictObject({
  index: z.unknown().optional(),
  activated: z.unknown().optional(),
  forceState: z.unknown().optional(),
  alwaysActive: z.unknown().optional(),
  searchQueries: z.unknown().optional(),
  scanDepth: z.unknown().optional(),
  regex: z.unknown().optional(),
  fullWordMatching: z.unknown().optional(),
  dontSearchWhenRecursive: z.unknown().optional(),
  recursive: z.unknown().optional(),
  content: z.unknown().optional(),
  source: z.unknown().optional(),
});

interface LoreQueryView {
  keys: unknown;
  negative: boolean;
  all: unknown;
}

interface LoreEntryView {
  index: number;
  activated: boolean;
  forceState: unknown;
  alwaysActive: boolean;
  searchQueries: LoreQueryView[] | null;
  scanDepth: unknown;
  regex: boolean;
  fullWordMatching: boolean;
  dontSearchWhenRecursive: boolean;
  recursive: boolean;
  content: string;
  source: string;
}

interface RecursivePrompt {
  prompt: string;
  data: string;
  source: string;
}

interface LoreResolveOptions {
  username?: unknown;
  charName?: unknown;
}

interface LoreResolveContext {
  messages: LoreMessage[];
  username: unknown;
  charName: unknown;
  recursivePrompts: RecursivePrompt[];
  logs: LoreMatchLog[];
}

interface LoreMatchBridgeRequest {
  keys: unknown;
  searchDepth: unknown;
  regex: boolean;
  fullWordMatching: boolean;
  all: unknown;
  dontSearchWhenRecursive: boolean;
}

interface LoreMatchBridgeOptions {
  username: unknown;
  charName: unknown;
  recursivePrompts: RecursivePrompt[];
}

type LoreMatchRunner = (
  messages: LoreMessage[],
  request: LoreMatchBridgeRequest,
  options: LoreMatchBridgeOptions,
) => LoreMatchResult;

function runMatch(
  runner: LoreMatchRunner,
  messages: LoreMessage[],
  request: LoreMatchBridgeRequest,
  options: LoreMatchBridgeOptions,
): LoreMatchResult {
  return runner(messages, request, options);
}

function toText(value: unknown): string {
  return value === undefined || value === null ? "" : String(value);
}

function toLoreMessage(value: unknown): LoreMessage {
  const parsed = loreMessageSchema.safeParse(value);
  if (!parsed.success) {
    return { role: "", data: "" };
  }
  const message: LoreMessage = {
    role: toText(parsed.data.role),
    data: toText(parsed.data.data),
  };
  const displayName = parsed.data.displayName;
  if (displayName) message.displayName = toText(displayName);
  return message;
}

function toQueryView(value: unknown): LoreQueryView {
  const parsed = loreQuerySchema.safeParse(value);
  if (!parsed.success) {
    return { keys: undefined, negative: false, all: undefined };
  }
  return {
    keys: parsed.data.keys,
    negative: Boolean(parsed.data.negative),
    all: parsed.data.all,
  };
}

function toQueryViews(value: unknown): LoreQueryView[] | null {
  if (!Array.isArray(value)) return null;
  return value.map(toQueryView);
}

function toEntryView(value: unknown): LoreEntryView {
  const parsed = loreEntrySchema.safeParse(value);
  if (!parsed.success) {
    throw new TypeError("Every lore entry must be an object");
  }
  const raw = parsed.data;
  const index = raw.index;
  if (typeof index !== "number") {
    throw new TypeError("Every lore entry index must be a number");
  }
  const source = raw.source;
  return {
    index,
    activated: raw.activated !== false,
    forceState: raw.forceState,
    alwaysActive: Boolean(raw.alwaysActive),
    searchQueries: toQueryViews(raw.searchQueries),
    scanDepth: raw.scanDepth,
    regex: raw.regex === true,
    fullWordMatching: raw.fullWordMatching === true,
    dontSearchWhenRecursive: raw.dontSearchWhenRecursive === true,
    recursive: Boolean(raw.recursive),
    content: toText(raw.content),
    source:
      source === undefined || source === null
        ? `lorebook ${index}`
        : toText(source),
  };
}

function queryRejects(query: LoreQueryView, matched: boolean): boolean {
  return query.negative ? matched : !matched;
}

function activateEntry(
  entry: LoreEntryView,
  context: LoreResolveContext,
): boolean {
  let activated = entry.activated;
  if (
    activated &&
    entry.forceState === "none" &&
    !entry.alwaysActive &&
    entry.searchQueries !== null
  ) {
    for (const query of entry.searchQueries) {
      const result = runMatch(
        matchLoreRequest,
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
  entry: LoreEntryView,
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
      source: entry.source,
    });
  }
  return entry.recursive;
}

function resolveLoreEntries(
  messages?: unknown,
  entries?: unknown,
  options: LoreResolveOptions = {},
): LoreResolveResponse {
  if (!Array.isArray(messages) || !Array.isArray(entries)) {
    throw new TypeError("messages and entries must be arrays");
  }

  if (entries.length > 10000) throw new RangeError("Too many lore entries");

  const context: LoreResolveContext = {
    messages: messages.map(toLoreMessage),
    username: options.username,
    charName: options.charName,
    recursivePrompts: [],
    logs: [],
  };
  const entryViews = entries.map(toEntryView);
  const activatedIndexes = new Set<number>();
  const activationOrder: number[] = [];
  let matching = true;

  while (matching) {
    matching = false;
    for (const entry of entryViews) {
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