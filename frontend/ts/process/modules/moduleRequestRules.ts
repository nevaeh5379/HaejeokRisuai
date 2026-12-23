/** Literal, case-sensitive conditions for routing auxiliary requests to a module's model. */
import type { ModuleRequestRule } from "../../../../shared/protocol/domain/moduleRequestRules.ts";

export interface RuleMessage {
  role: string;
  content: string;
}

export interface RuleModule {
  id: string;
  name: string;
  subModel?: string;
  subModelRequestRules?: ModuleRequestRule[];
}

export interface ModuleRuleDecision {
  status: "unmatched" | "matched" | "conflict";
  modules: { id: string; name: string }[];
  model?: string;
}

function extractPhrases(rule: ModuleRequestRule): string[] | null {
  if (rule.enabled !== true || !Array.isArray(rule.phrases)) return null;
  if (rule.phrases.some((p) => typeof p !== "string")) return null;
  const phrases = rule.phrases
    .map((phrase) => phrase.trim())
    .filter((phrase) => phrase.length > 0);
  return phrases.length > 0 ? phrases : null;
}

function getCandidateStart(
  rule: ModuleRequestRule,
  messages: readonly RuleMessage[],
): number | null {
  if (
    rule.lastMessages !== undefined &&
    (!Number.isSafeInteger(rule.lastMessages) || rule.lastMessages < 1)
  ) {
    return null;
  }
  return rule.lastMessages === undefined
    ? 0
    : Math.max(0, messages.length - rule.lastMessages);
}

function getCandidateMessages(
  rule: ModuleRequestRule,
  messages: readonly RuleMessage[],
  start: number,
): RuleMessage[] {
  return messages
    .slice(start)
    .filter((m) => !rule.role || m.role === rule.role);
}

function matchesAllRequest(
  phrases: string[],
  candidateMessages: readonly RuleMessage[],
): boolean {
  if (!candidateMessages.length) return false;
  const allContent = candidateMessages
    .map((m) => (typeof m.content === "string" ? m.content : ""))
    .join("\n");
  return phrases.every((phrase) => allContent.includes(phrase));
}

function matchesInSingleMessage(
  phrases: string[],
  candidateMessages: readonly RuleMessage[],
  mode: "all" | "any",
): boolean {
  return candidateMessages.some((message) => {
    if (typeof message.content !== "string") return false;
    if (mode === "all") {
      return phrases.every((phrase) => message.content.includes(phrase));
    }
    return phrases.some((phrase) => message.content.includes(phrase));
  });
}

export function matchesModuleRequestRule(
  rule: ModuleRequestRule,
  messages: readonly RuleMessage[],
  sourceModuleId?: string,
): boolean {
  // Module imports are untrusted: malformed/empty conditions must never match all.
  if (rule.sourceModuleId && rule.sourceModuleId !== sourceModuleId) {
    return false;
  }
  const phrases = extractPhrases(rule);
  if (!phrases) return false;
  const start = getCandidateStart(rule, messages);
  if (start === null) return false;
  const candidateMessages = getCandidateMessages(rule, messages, start);
  const mode = rule.matchMode ?? "any";

  if (mode === "all_request") {
    return matchesAllRequest(phrases, candidateMessages);
  }
  return matchesInSingleMessage(phrases, candidateMessages, mode);
}

export function getRuleMatchScore(
  rule: ModuleRequestRule,
  messages: readonly RuleMessage[],
): number {
  const phrases = rule.phrases
    .map((phrase) => phrase.trim())
    .filter((phrase) => phrase.length > 0);
  const start =
    rule.lastMessages === undefined
      ? 0
      : Math.max(0, messages.length - rule.lastMessages);
  const candidateMessages = messages
    .slice(start)
    .filter((m) => !rule.role || m.role === rule.role);

  let maxMatchedLength = 0;
  for (const message of candidateMessages) {
    if (typeof message.content !== "string") continue;
    for (const phrase of phrases) {
      if (
        message.content.includes(phrase) &&
        phrase.length > maxMatchedLength
      ) {
        maxMatchedLength = phrase.length;
      }
    }
  }
  return maxMatchedLength;
}

function getModuleMatchScore(
  module: RuleModule,
  messages: readonly RuleMessage[],
  sourceModuleId?: string,
): number {
  if (!module.subModel || !Array.isArray(module.subModelRequestRules)) {
    return -1;
  }
  let maxScore = -1;
  for (const rule of module.subModelRequestRules) {
    // If user mistakenly configured the module itself as source, treat as any caller
    const effectiveRule =
      rule.sourceModuleId === module.id
        ? { ...rule, sourceModuleId: undefined }
        : rule;
    if (matchesModuleRequestRule(effectiveRule, messages, sourceModuleId)) {
      const score = getRuleMatchScore(effectiveRule, messages);
      if (score > maxScore) maxScore = score;
    }
  }
  return maxScore;
}

function buildDecision(
  allMatches: { module: RuleModule; score: number }[],
): ModuleRuleDecision {
  if (allMatches.length === 0) return { status: "unmatched", modules: [] };

  if (allMatches.length === 1) {
    return {
      status: "matched",
      modules: [
        { id: allMatches[0].module.id, name: allMatches[0].module.name },
      ],
      model: allMatches[0].module.subModel,
    };
  }

  // Conflict resolution: prefer more specific (longer) match
  const maxScore = Math.max(...allMatches.map((m) => m.score));
  const bestMatches = allMatches.filter((m) => m.score === maxScore);
  if (bestMatches.length === 1) {
    return {
      status: "matched",
      modules: [
        { id: bestMatches[0].module.id, name: bestMatches[0].module.name },
      ],
      model: bestMatches[0].module.subModel,
    };
  }

  return {
    status: "conflict",
    modules: allMatches.map(({ module }) => ({
      id: module.id,
      name: module.name,
    })),
    model: undefined,
  };
}

export function resolveModuleRequestRules(
  modules: readonly RuleModule[],
  messages: readonly RuleMessage[],
  sourceModuleId?: string,
): ModuleRuleDecision {
  const matched = new Map<string, { module: RuleModule; score: number }>();
  for (const module of modules) {
    const maxScore = getModuleMatchScore(module, messages, sourceModuleId);
    if (maxScore >= 0) matched.set(module.id, { module, score: maxScore });
  }

  const allMatches: { module: RuleModule; score: number }[] = [];
  for (const match of matched.values()) allMatches.push(match);
  return buildDecision(allMatches);
}
