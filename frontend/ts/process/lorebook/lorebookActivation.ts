import { CCardLib } from "@risuai/ccardlib";
import type { loreBook } from "@risuai/protocol/domain/database.ts";
import type { ChatVarTarget } from "../../parser/chatVar.svelte";
import { getChatVar, setChatVar } from "../../parser/chatVar.svelte";
import { risuChatParser } from "../../parser/parser.svelte";
import { countTokenTexts } from "../../tokenizer/tokenizer";
import { pickHashRand } from "../../util/util";
import { toParserCharacter } from "./lorebookCharacter";
import { searchLoreMatch } from "./lorebookMatching";
import type {
  LoreActive,
  LoreInjection,
  LoreMatchLog,
  LoreMatchResult,
  LorePromptContext,
  RecursivePromptEntry,
} from "./lorebookPromptTypes";
import type { ServerRecursiveLore } from "./lorebookMatching";

const TIMING_DIRECTIVES = new Set([
  "activate_only_after",
  "activate_only_every",
  "is_greeting",
  "probability",
]);

const PLACEMENT_DIRECTIVES = new Set([
  "end",
  "depth",
  "reverse_depth",
  "role",
  "scan_depth",
  "position",
]);

const INJECT_DIRECTIVES = new Set([
  "inject_lore",
  "inject_at",
  "inject_replace",
  "inject_prepend",
  "ignore_on_max_context",
  "priority",
]);

const SEARCH_DIRECTIVES = new Set([
  "additional_keys",
  "exclude_keys",
  "exclude_keys_all",
  "match_full_word",
  "match_partial_word",
]);

const STATE_DIRECTIVES = new Set([
  "activate",
  "dont_activate",
  "unrecursive",
  "recursive",
  "no_recursive_search",
]);

const MATCH_VARIABLE_DIRECTIVES = new Set([
  "keep_activate_after_match",
  "dont_activate_after_match",
]);

const IGNORED_DIRECTIVES = new Set([
  "instruct_depth",
  "reverse_instruct_depth",
  "instruct_scan_depth",
  "is_user_icon",
]);

type ActivationQuery = {
  keys: string[];
  negative: boolean;
  all?: boolean;
};

type ActivationState = {
  activated: boolean;
  pos: string;
  inject: LoreInjection | null;
  depth: number;
  scanDepth: number;
  priority: number;
  forceState: "none" | "activate" | "deactivate";
  role: "system" | "user" | "assistant";
  searchQueries: ActivationQuery[];
  fullWordMatching: boolean;
  dontSearchWhenRecursive: boolean;
  keepActivateAfterMatch: boolean;
  dontActivateAfterMatch: boolean;
  itemRecursive: "global" | boolean;
  disabledUIPrompts: string[];
  content: string;
};

type ActivationContext = LorePromptContext & {
  precomputed: Map<string, LoreMatchResult> | null;
  matchLog: LoreMatchLog[];
  recursivePrompt: RecursivePromptEntry[];
  activeTokenTexts: string[];
  actives: LoreActive[];
  activatedIndexes: number[];
};

type DirectiveInput = {
  entry: loreBook;
  state: ActivationState;
  name: string;
  arg: string[];
  ctx: ActivationContext;
};

/**
 * Creates the mutable directive accumulator for one lore entry.
 * 하나의 로어 항목에 대한 가변 지시문 누적 상태를 생성합니다.
 *
 * @param entry - Lore entry being evaluated. 평가 중인 로어 항목입니다.
 * @param ctx - Activation context. 활성화 컨텍스트입니다.
 * @returns Initial activation state. 초기 활성화 상태입니다.
 */
function createActivationState(
  entry: loreBook,
  ctx: ActivationContext,
): ActivationState {
  return {
    activated: true,
    pos: "",
    inject: null,
    depth: 0,
    scanDepth: ctx.loreDepth,
    priority: entry.insertorder,
    forceState: "none",
    role: "system",
    searchQueries: [],
    fullWordMatching: ctx.fullWordMatchingSetting,
    dontSearchWhenRecursive: false,
    keepActivateAfterMatch: false,
    dontActivateAfterMatch: false,
    itemRecursive: "global",
    disabledUIPrompts: [],
    content: "",
  };
}

/**
 * Applies timing, greeting, and probability directives.
 * 타이밍, 인사말, 확률 지시문을 적용합니다.
 *
 * @param state - Directive state to mutate. 변경할 지시문 상태입니다.
 * @param name - Directive name. 지시문 이름입니다.
 * @param arg - Directive arguments. 지시문 인자입니다.
 * @param ctx - Activation context. 활성화 컨텍스트입니다.
 * @returns False when parsing should treat the directive as ignored. 파싱에서 지시문을 무시해야 하면 false입니다.
 */
function applyTimingDirective(
  state: ActivationState,
  name: string,
  arg: string[],
  ctx: ActivationContext,
): boolean | void {
  const value = parseInt(arg[0]);
  if (name === "probability") {
    if (Math.random() * 100 > value) state.activated = false;
    return;
  }
  if (Number.isNaN(value)) return false;
  if (name === "is_greeting") {
    if ((ctx.sourceChat.fmIndex ?? -1) + 1 !== value) {
      state.activated = false;
    }
    return;
  }
  if (name === "activate_only_after") {
    if (ctx.chatLength < value) state.activated = false;
    return;
  }
  if (ctx.chatLength % value !== 0) state.activated = false;
}

/**
 * Applies placement, depth, role, and scan-depth directives.
 * 배치, 깊이, 역할, 스캔 깊이 지시문을 적용합니다.
 *
 * @param state - Directive state to mutate. 변경할 지시문 상태입니다.
 * @param name - Directive name. 지시문 이름입니다.
 * @param arg - Directive arguments. 지시문 인자입니다.
 * @returns False when parsing should treat the directive as ignored. 파싱에서 지시문을 무시해야 하면 false입니다.
 */
function applyPlacementDirective(
  state: ActivationState,
  name: string,
  arg: string[],
): boolean | void {
  if (name === "depth" || name === "reverse_depth") {
    return applyActivationDepth(state, name, arg);
  }
  if (name === "end") {
    state.pos = "depth";
    state.depth = 0;
    return;
  }
  if (name === "role") return applyActivationRole(state, arg);
  if (name === "scan_depth") {
    state.scanDepth = parseInt(arg[0]);
    return;
  }
  return applyActivationPosition(state, arg);
}

function applyActivationDepth(
  state: ActivationState,
  name: string,
  arg: string[],
): boolean | void {
  const value = parseInt(arg[0]);
  if (Number.isNaN(value)) return false;
  state.depth = value;
  state.pos = name === "depth" ? "depth" : "reverse_depth";
}

function applyActivationRole(
  state: ActivationState,
  arg: string[],
): boolean | void {
  const role = arg[0];
  if (role === "user" || role === "assistant" || role === "system") {
    state.role = role;
    return;
  }
  return false;
}

function applyActivationPosition(
  state: ActivationState,
  arg: string[],
): boolean | void {
  const pos = arg[0];
  if (
    pos.startsWith("pt_") ||
    ["after_desc", "before_desc", "personality", "scenario"].includes(pos)
  ) {
    state.pos = pos;
    return;
  }
  return false;
}

/**
 * Applies lore injection and priority directives.
 * 로어 주입 및 우선순위 지시문을 적용합니다.
 *
 * @param state - Directive state to mutate. 변경할 지시문 상태입니다.
 * @param name - Directive name. 지시문 이름입니다.
 * @param arg - Directive arguments. 지시문 인자입니다.
 */
function applyInjectDirective(
  state: ActivationState,
  name: string,
  arg: string[],
): void {
  if (name === "ignore_on_max_context") {
    state.priority = -1000;
    return;
  }
  if (name === "priority") {
    state.priority = parseInt(arg[0]);
    return;
  }
  if (name === "inject_lore" || name === "inject_at") {
    state.inject ??= {
      operation: "append",
      location: "",
      param: "",
      lore: name === "inject_lore",
    };
    state.inject.location = arg.join(" ");
    state.inject.lore = name === "inject_lore";
    return;
  }
  state.inject ??= {
    operation: name === "inject_replace" ? "replace" : "prepend",
    location: "",
    param: "",
    lore: false,
  };
  state.inject.operation =
    name === "inject_replace" ? "replace" : "prepend";
  state.inject.param = arg.join(" ");
}

/**
 * Applies search-key and matching-mode directives.
 * 검색 키 및 매칭 모드 지시문을 적용합니다.
 *
 * @param state - Directive state to mutate. 변경할 지시문 상태입니다.
 * @param name - Directive name. 지시문 이름입니다.
 * @param arg - Directive arguments. 지시문 인자입니다.
 */
function applySearchDirective(
  state: ActivationState,
  name: string,
  arg: string[],
): void {
  if (name === "match_full_word") {
    state.fullWordMatching = true;
    return;
  }
  if (name === "match_partial_word") {
    state.fullWordMatching = false;
    return;
  }
  if (name === "exclude_keys_all") {
    state.searchQueries.push({ keys: arg, negative: true, all: true });
    return;
  }
  state.searchQueries.push({
    keys: arg,
    negative: name === "exclude_keys",
  });
}

/**
 * Applies activation and recursion state directives.
 * 활성화 및 재귀 상태 지시문을 적용합니다.
 *
 * @param state - Directive state to mutate. 변경할 지시문 상태입니다.
 * @param name - Directive name. 지시문 이름입니다.
 */
function applyStateDirective(state: ActivationState, name: string): void {
  if (name === "activate") state.forceState = "activate";
  else if (name === "dont_activate") state.forceState = "deactivate";
  else if (name === "unrecursive") state.itemRecursive = false;
  else if (name === "recursive") state.itemRecursive = true;
  else if (name === "no_recursive_search") state.dontSearchWhenRecursive = true;
}

/**
 * Builds the persistent chat variable key for match persistence.
 * 매치 지속성용 영구 채팅 변수 키를 생성합니다.
 *
 * @param prefix - Variable key prefix. 변수 키 접두사입니다.
 * @param entry - Lore entry being evaluated. 평가 중인 로어 항목입니다.
 * @returns Chat variable key. 채팅 변수 키입니다.
 */
function matchPersistenceKey(prefix: string, entry: loreBook): string {
  return (
    prefix + (entry.id ?? pickHashRand(5555, entry.content).toString())
  );
}

/**
 * Applies keep/dont-activate-after-match variable directives.
 * 매치 후 활성화 유지/비활성화 변수 지시문을 적용합니다.
 *
 * @param state - Directive state to mutate. 변경할 지시문 상태입니다.
 * @param entry - Lore entry being evaluated. 평가 중인 로어 항목입니다.
 * @param name - Directive name. 지시문 이름입니다.
 * @param chatVarTarget - Chat variable target. 채팅 변수 대상입니다.
 * @returns Always false to preserve decorator fallback behavior. 데코레이터 대체 동작을 유지하기 위해 항상 false입니다.
 */
function applyMatchVariableDirective(
  state: ActivationState,
  entry: loreBook,
  name: string,
  chatVarTarget: ChatVarTarget,
): boolean {
  if (name === "keep_activate_after_match") {
    const key = matchPersistenceKey("__internal_ka_", entry);
    if (getChatVar(key, chatVarTarget) === "true") {
      state.forceState = "activate";
    } else {
      state.keepActivateAfterMatch = true;
    }
    return false;
  }
  const key = matchPersistenceKey("__internal_da_", entry);
  if (getChatVar(key, chatVarTarget) === "true") {
    state.forceState = "deactivate";
  } else {
    state.dontActivateAfterMatch = true;
  }
  return false;
}

/**
 * Applies the disable_ui_prompt directive.
 * disable_ui_prompt 지시문을 적용합니다.
 *
 * @param state - Directive state to mutate. 변경할 지시문 상태입니다.
 * @param arg - Directive arguments. 지시문 인자입니다.
 * @returns False when the target prompt name is unsupported. 대상 프롬프트 이름이 지원되지 않으면 false입니다.
 */
function applyDisableUIPromptDirective(
  state: ActivationState,
  arg: string[],
): boolean | void {
  if (["post_history_instructions", "system_prompt"].includes(arg[0])) {
    state.disabledUIPrompts.push(arg[0]);
    return;
  }
  return false;
}

/**
 * Routes one lore decorator into its activation directive handler.
 * 로어 데코레이터 하나를 활성화 지시문 핸들러로 분배합니다.
 *
 * @param input - Directive input bundle. 지시문 입력 묶음입니다.
 * @returns False when the decorator should fall back. 데코레이터가 대체 처리되어야 하면 false입니다.
 */
function applyActivationDirective(input: DirectiveInput): boolean | void {
  const { entry, state, name, arg, ctx } = input;
  if (TIMING_DIRECTIVES.has(name)) {
    return applyTimingDirective(state, name, arg, ctx);
  }
  if (PLACEMENT_DIRECTIVES.has(name)) {
    return applyPlacementDirective(state, name, arg);
  }
  if (INJECT_DIRECTIVES.has(name)) {
    applyInjectDirective(state, name, arg);
    return;
  }
  if (SEARCH_DIRECTIVES.has(name)) {
    applySearchDirective(state, name, arg);
    return;
  }
  if (STATE_DIRECTIVES.has(name)) {
    applyStateDirective(state, name);
    return;
  }
  if (MATCH_VARIABLE_DIRECTIVES.has(name)) {
    return applyMatchVariableDirective(
      state,
      entry,
      name,
      ctx.chatVarTarget,
    );
  }
  if (name === "disable_ui_prompt") return applyDisableUIPromptDirective(state, arg);
  if (IGNORED_DIRECTIVES.has(name)) return false;
  return false;
}

/**
 * Resolves child lore content from its earlier parent entry.
 * 이전 부모 항목에서 child 로어 내용을 해석합니다.
 *
 * @param fullLore - Combined lore entries. 결합된 로어 항목입니다.
 * @param index - Index of the child entry. child 항목의 인덱스입니다.
 * @param activatedIndexes - Already activated entry indexes. 이미 활성화된 항목 인덱스입니다.
 * @param state - Activation state to mutate. 변경할 활성화 상태입니다.
 */
function applyChildLore(
  fullLore: loreBook[],
  index: number,
  activatedIndexes: number[],
  state: ActivationState,
): void {
  const child = fullLore[index];
  state.activated = false;
  for (let j = 0; j < index; j++) {
    if (fullLore[j].id !== child.id) continue;
    if (!activatedIndexes.includes(j)) {
      child.comment = fullLore[j].comment;
      child.content = fullLore[j].content;
      child.alwaysActive = true;
      state.activated = true;
    }
    break;
  }
}

/**
 * Tests one search query against the current chat.
 * 현재 채팅에 대해 검색 쿼리 하나를 검사합니다.
 *
 * @param query - Search query to test. 검사할 검색 쿼리입니다.
 * @param entry - Lore entry being tested. 검사 중인 로어 항목입니다.
 * @param state - Current activation state. 현재 활성화 상태입니다.
 * @param ctx - Activation context. 활성화 컨텍스트입니다.
 * @returns True when the query condition passes. 쿼리 조건이 통과하면 true입니다.
 */
function testSearchQuery(
  query: ActivationQuery,
  entry: loreBook,
  state: ActivationState,
  ctx: ActivationContext,
): boolean {
  const result = searchLoreMatch(
    ctx.currentChat,
    {
      keys: query.keys,
      searchDepth: state.scanDepth,
      regex: entry.useRegex ?? false,
      fullWordMatching: state.fullWordMatching,
      all: query.all,
      dontSearchWhenRecursive: state.dontSearchWhenRecursive,
    },
    {
      precomputed: ctx.precomputed,
      matchLog: ctx.matchLog,
      recursivePrompt: ctx.recursivePrompt,
      userName: ctx.userName,
      resolveMessageDisplayName: ctx.resolveMessageDisplayName,
    },
  );
  return query.negative ? !result : result;
}

/**
 * Runs the search queries for a lore entry unless searching is skipped.
 * 검색을 건너뛰지 않는 한 로어 항목의 검색 쿼리를 실행합니다.
 *
 * @param entry - Lore entry being evaluated. 평가 중인 로어 항목입니다.
 * @param state - Activation state to mutate. 변경할 활성화 상태입니다.
 * @param ctx - Activation context. 활성화 컨텍스트입니다.
 */
function runLoreSearch(
  entry: loreBook,
  state: ActivationState,
  ctx: ActivationContext,
): void {
  if (!state.activated || state.forceState !== "none" || entry.alwaysActive) {
    return;
  }
  state.searchQueries.push({
    keys: entry.key.split(","),
    negative: false,
  });
  if (entry.secondkey && entry.selective) {
    state.searchQueries.push({
      keys: entry.secondkey.split(","),
      negative: false,
    });
  }
  for (const query of state.searchQueries) {
    if (testSearchQuery(query, entry, state, ctx)) continue;
    state.activated = false;
    break;
  }
}

/**
 * Persists keep/dont-activate flags after an entry activates.
 * 항목 활성화 후 유지/비활성화 플래그를 저장합니다.
 *
 * @param entry - Activated lore entry. 활성화된 로어 항목입니다.
 * @param state - Activation state. 활성화 상태입니다.
 * @param chatVarTarget - Chat variable target. 채팅 변수 대상입니다.
 * @param readOnly - Whether variable writes are suppressed. 변수 쓰기 억제 여부입니다.
 */
function persistMatchFlags(
  entry: loreBook,
  state: ActivationState,
  chatVarTarget: ChatVarTarget,
  readOnly: boolean,
): void {
  if (readOnly) return;
  if (state.keepActivateAfterMatch) {
    setChatVar(
      matchPersistenceKey("__internal_ka_", entry),
      "true",
      chatVarTarget,
    );
  }
  if (state.dontActivateAfterMatch) {
    setChatVar(
      matchPersistenceKey("__internal_da_", entry),
      "true",
      chatVarTarget,
    );
  }
}

/**
 * Applies a lore entry's activation outcome to the active collection.
 * 로어 항목의 활성화 결과를 활성 컬렉션에 적용합니다.
 *
 * @param entry - Lore entry being evaluated. 평가 중인 로어 항목입니다.
 * @param index - Entry index in the combined lore list. 결합된 로어 목록의 항목 인덱스입니다.
 * @param state - Final activation state. 최종 활성화 상태입니다.
 * @param ctx - Activation context. 활성화 컨텍스트입니다.
 * @returns True when recursive matching should continue. 재귀 매칭을 계속해야 하면 true입니다.
 */
function applyActivationOutcome(
  entry: loreBook,
  index: number,
  state: ActivationState,
  ctx: ActivationContext,
): boolean {
  if (state.forceState === "activate") state.activated = true;
  else if (state.forceState === "deactivate") state.activated = false;
  if (!state.activated) return false;

  const source = entry.comment || `lorebook ${index}`;
  ctx.activeTokenTexts.push(
    risuChatParser(state.content, {
      chara: toParserCharacter(ctx.targetChar),
      chatTarget: ctx.chatVarTarget,
      userName: ctx.userName,
      moduleLorebooks: ctx.moduleLorebook,
    }),
  );
  ctx.actives.push({
    depth: state.depth,
    pos: state.pos,
    prompt: state.content,
    role: state.role,
    order: entry.insertorder,
    tokens: 0,
    priority: state.priority,
    source,
    inject: state.inject,
  });
  ctx.activatedIndexes.push(index);
  persistMatchFlags(entry, state, ctx.chatVarTarget, ctx.readOnly);

  const recursive =
    state.itemRecursive === "global"
      ? ctx.recursiveScanning
      : state.itemRecursive;
  if (!recursive) return false;
  ctx.recursivePrompt.push({
    prompt: state.content,
    data: state.content,
    source,
  });
  return true;
}

/**
 * Applies server-recursive lore results into the activation collections.
 * 서버 재귀 로어 결과를 활성화 컬렉션에 적용합니다.
 *
 * @param serverLore - Server recursive lore result. 서버 재귀 로어 결과입니다.
 * @param ctx - Activation context. 활성화 컨텍스트입니다.
 */
export function applyServerRecursiveLore(
  serverLore: ServerRecursiveLore,
  ctx: ActivationContext,
): void {
  ctx.matchLog.push(...serverLore.logs);
  for (const index of serverLore.activatedIndexes) {
    const entry = serverLore.entries.get(index);
    if (!entry) continue;
    ctx.activeTokenTexts.push(
      risuChatParser(entry.content, {
        chara: toParserCharacter(ctx.targetChar),
        chatTarget: ctx.chatVarTarget,
        userName: ctx.userName,
        moduleLorebooks: ctx.moduleLorebook,
      }),
    );
    ctx.actives.push({
      depth: entry.depth,
      pos: entry.pos,
      prompt: entry.content,
      role: entry.role,
      order: entry.order,
      tokens: 0,
      priority: entry.priority,
      source: entry.source,
      inject: entry.inject,
    });
    ctx.activatedIndexes.push(index);
  }
}

/**
 * Runs the browser-side recursive lore activation loop.
 * 브라우저 측 재귀 로어 활성화 루프를 실행합니다.
 *
 * @param fullLore - Combined lore entries. 결합된 로어 항목입니다.
 * @param ctx - Activation context. 활성화 컨텍스트입니다.
 * @param initialMatching - Whether another matching pass is needed. 추가 매칭 패스가 필요한지 여부입니다.
 */
/**
 * Evaluates one lore candidate and updates activation collections.
 * 로어 후보 하나를 평가하고 활성화 컬렉션을 갱신합니다.
 *
 * @param fullLore - Combined lore entries. 결합된 로어 항목입니다.
 * @param index - Candidate index. 후보 인덱스입니다.
 * @param ctx - Activation context. 활성화 컨텍스트입니다.
 * @returns True when recursive matching should continue. 재귀 매칭을 계속해야 하면 true입니다.
 */
function processLoreCandidate(
  fullLore: loreBook[],
  index: number,
  ctx: ActivationContext,
): boolean {
  const entry = fullLore[index];
  const state = createActivationState(entry, ctx);
  if (entry.mode === "child") {
    applyChildLore(fullLore, index, ctx.activatedIndexes, state);
  }
  state.content = CCardLib.decorator.parse(entry.content, (name, arg) =>
    applyActivationDirective({ entry, state, name, arg, ctx }),
  );
  runLoreSearch(entry, state, ctx);
  return applyActivationOutcome(entry, index, state, ctx);
}

/**
 * Checks whether a lore candidate still needs evaluation in this pass.
 * 이번 패스에서 로어 후보를 계속 평가해야 하는지 확인합니다.
 *
 * @param entry - Candidate lore entry. 후보 로어 항목입니다.
 * @param index - Candidate index. 후보 인덱스입니다.
 * @param ctx - Activation context. 활성화 컨텍스트입니다.
 * @returns True when the candidate should be evaluated. 후보를 평가해야 하면 true입니다.
 */
function shouldEvaluateLoreCandidate(
  entry: loreBook,
  index: number,
  ctx: ActivationContext,
): boolean {
  if (ctx.activatedIndexes.includes(index)) return false;
  if (!entry.alwaysActive && !entry.key) return false;
  return true;
}

/**
 * Runs one full pass over all lore candidates.
 * 모든 로어 후보에 대해 전체 패스 하나를 실행합니다.
 *
 * @param fullLore - Combined lore entries. 결합된 로어 항목입니다.
 * @param ctx - Activation context. 활성화 컨텍스트입니다.
 * @returns True when recursive matching requires another pass. 재귀 매칭에 추가 패스가 필요하면 true입니다.
 */
function runLoreActivationPass(
  fullLore: loreBook[],
  ctx: ActivationContext,
): boolean {
  let matching = false;
  for (let i = 0; i < fullLore.length; i++) {
    const entry = fullLore[i];
    if (!shouldEvaluateLoreCandidate(entry, i, ctx)) continue;
    if (processLoreCandidate(fullLore, i, ctx)) matching = true;
  }
  return matching;
}

export function runLoreActivationLoop(
  fullLore: loreBook[],
  ctx: ActivationContext,
  initialMatching: boolean,
): void {
  let matching = initialMatching;
  while (matching) {
    matching = runLoreActivationPass(fullLore, ctx);
  }
}

/**
 * Applies one injected lore entry to its target active entry.
 * 주입된 로어 항목 하나를 대상 활성 항목에 적용합니다.
 *
 * @param lore - Injecting lore entry. 주입하는 로어 항목입니다.
 * @param actives - Active entries available as targets. 대상으로 사용 가능한 활성 항목입니다.
 */
function applyLoreInjection(lore: LoreActive, actives: LoreActive[]): void {
  const inject = lore.inject;
  if (!inject) return;
  const foundLoreIndex = actives.findIndex(
    (candidate) => candidate.source === inject.location,
  );
  if (foundLoreIndex === -1) return;
  const foundLore = actives[foundLoreIndex];
  switch (inject.operation) {
    case "append":
      foundLore.prompt += " " + lore.prompt;
      break;
    case "prepend":
      foundLore.prompt = lore.prompt + " " + foundLore.prompt;
      break;
    case "replace":
      foundLore.prompt = foundLore.prompt.replace(
        inject.param,
        lore.prompt,
      );
      break;
  }
}

/**
 * Finalizes active lore entries with token budgets and injections.
 * 토큰 예산과 주입을 적용하여 활성 로어 항목을 마무리합니다.
 *
 * @param actives - Activated lore entries. 활성화된 로어 항목입니다.
 * @param activeTokenTexts - Parsed text for each active entry. 각 활성 항목의 파싱된 텍스트입니다.
 * @param loreToken - Token budget. 토큰 예산입니다.
 * @returns Final active entries in output order. 출력 순서대로 정렬된 최종 활성 항목입니다.
 */
export async function finalizeLoreActives(
  actives: LoreActive[],
  activeTokenTexts: string[],
  loreToken: number,
): Promise<LoreActive[]> {
  const activeTokenCounts = await countTokenTexts(activeTokenTexts);
  for (let i = 0; i < actives.length; i++) {
    actives[i].tokens = activeTokenCounts[i] ?? 0;
  }
  const activesSorted = actives.sort((a, b) => b.priority - a.priority);
  let usedTokens = 0;
  const activesFiltered = activesSorted.filter((act) => {
    if (usedTokens + act.tokens > loreToken) return false;
    usedTokens += act.tokens;
    return true;
  });
  let activesResorted = activesFiltered.sort((a, b) => b.order - a.order);
  const loreinjectionLores = activesResorted.filter(
    (act) => act.inject?.lore === true,
  );
  activesResorted = activesResorted.filter(
    (act) => act.inject?.lore !== true,
  );
  //I know this will make token count wrong, but performance is more important here
  console.log("loreinjectionLores", loreinjectionLores);
  for (const lore of loreinjectionLores) {
    applyLoreInjection(lore, activesResorted);
  }
  return activesResorted.reverse();
}

export type { ActivationContext };
