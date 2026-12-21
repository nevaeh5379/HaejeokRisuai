import { CCardLib } from "@risuai/ccardlib";
import type { loreBook } from "@risuai/protocol/domain/database.ts";

export type PreparedLoreQuery = {
  keys: string[];
  negative: boolean;
  all?: boolean;
};

export type PreparedServerLoreEntry = {
  index: number;
  activated: boolean;
  alwaysActive: boolean;
  forceState: "none" | "activate" | "deactivate";
  recursive: boolean;
  content: string;
  source: string;
  regex: boolean;
  scanDepth: number;
  fullWordMatching: boolean;
  dontSearchWhenRecursive: boolean;
  searchQueries: PreparedLoreQuery[];
  depth: number;
  pos: string;
  role: "system" | "user" | "assistant";
  order: number;
  priority: number;
  inject: LoreInjection | null;
};
export type LoreInjection = {
  operation: "append" | "prepend" | "replace";
  location: string;
  param: string;
  lore: boolean;
};

export type LorePrepareOptions = {
  scanDepth: number;
  fullWordMatching: boolean;
  recursiveScanning: boolean;
  chatLength: number;
  greetingIndex: number;
};

const UNSAFE_DIRECTIVES = new Set([
  "keep_activate_after_match",
  "dont_activate_after_match",
  "probability",
]);

const RANGE_DIRECTIVES = new Set([
  "activate_only_after",
  "activate_only_every",
  "is_greeting",
]);

const POSITION_DIRECTIVES = new Set([
  "end",
  "depth",
  "reverse_depth",
  "role",
  "position",
]);

const INJECT_DIRECTIVES = new Set([
  "inject_lore",
  "inject_at",
  "inject_replace",
  "inject_prepend",
  "ignore_on_max_context",
]);

const SEARCH_DIRECTIVES = new Set([
  "scan_depth",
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
  "priority",
]);

const IGNORED_DIRECTIVES = new Set([
  "instruct_depth",
  "reverse_instruct_depth",
  "instruct_scan_depth",
  "is_user_icon",
  "disable_ui_prompt",
]);

type LoreDirectiveState = {
  activated: boolean;
  forceState: PreparedServerLoreEntry["forceState"];
  scanDepth: number;
  fullWordMatching: boolean;
  dontSearchWhenRecursive: boolean;
  itemRecursive: "global" | boolean;
  depth: number;
  pos: string;
  role: PreparedServerLoreEntry["role"];
  priority: number;
  inject: LoreInjection | null;
  unsafe: boolean;
  searchQueries: PreparedLoreQuery[];
};

/**
 * Creates the mutable directive accumulator for one lore entry.
 * 하나의 로어 항목에 대한 가변 지시문 누적 상태를 생성합니다.
 *
 * @param lore - Lorebook entry being prepared. 준비 중인 로어북 항목입니다.
 * @param options - Lore preparation options. 로어 준비 옵션입니다.
 * @returns Initial directive state. 초기 지시문 상태입니다.
 */
function createDirectiveState(
  lore: loreBook,
  options: LorePrepareOptions,
): LoreDirectiveState {
  return {
    activated: true,
    forceState: "none",
    scanDepth: options.scanDepth,
    fullWordMatching: options.fullWordMatching,
    dontSearchWhenRecursive: false,
    itemRecursive: "global",
    depth: 0,
    pos: "",
    role: "system",
    priority: lore.insertorder,
    inject: null,
    unsafe: false,
    searchQueries: [],
  };
}

/**
 * Applies chat-length and greeting range directives.
 * 채팅 길이 및 인사말 범위 지시문을 적용합니다.
 *
 * @param state - Directive state to mutate. 변경할 지시문 상태입니다.
 * @param name - Directive name. 지시문 이름입니다.
 * @param arg - Directive arguments. 지시문 인자입니다.
 * @param options - Lore preparation options. 로어 준비 옵션입니다.
 */
function applyRangeDirective(
  state: LoreDirectiveState,
  name: string,
  arg: string[],
  options: LorePrepareOptions,
): void {
  const value = parseInt(arg[0]);
  if (Number.isNaN(value)) return;
  if (name === "is_greeting") {
    if (options.greetingIndex !== value) state.activated = false;
    return;
  }
  if (name === "activate_only_after") {
    if (options.chatLength < value) state.activated = false;
    return;
  }
  if (options.chatLength % value !== 0) state.activated = false;
}

/**
 * Applies placement, depth, and role directives.
 * 배치, 깊이, 역할 지시문을 적용합니다.
 *
 * @param state - Directive state to mutate. 변경할 지시문 상태입니다.
 * @param name - Directive name. 지시문 이름입니다.
 * @param arg - Directive arguments. 지시문 인자입니다.
 */
function applyPositionDirective(
  state: LoreDirectiveState,
  name: string,
  arg: string[],
): void {
  if (name === "depth" || name === "reverse_depth") {
    applyDepthPosition(state, name, arg);
    return;
  }
  if (name === "end") {
    state.pos = "depth";
    state.depth = 0;
    return;
  }
  if (name === "role") {
    applyRolePosition(state, arg);
    return;
  }
  applyNamedPosition(state, arg);
}

function applyDepthPosition(
  state: LoreDirectiveState,
  name: string,
  arg: string[],
): void {
  const value = parseInt(arg[0]);
  if (Number.isNaN(value)) return;
  state.depth = value;
  state.pos = name === "depth" ? "depth" : "reverse_depth";
}

function applyRolePosition(
  state: LoreDirectiveState,
  arg: string[],
): void {
  const role = arg[0];
  if (role === "user" || role === "assistant" || role === "system") {
    state.role = role;
  }
}

function applyNamedPosition(
  state: LoreDirectiveState,
  arg: string[],
): void {
  const pos = arg[0];
  if (
    pos.startsWith("pt_") ||
    ["after_desc", "before_desc", "personality", "scenario"].includes(pos)
  ) {
    state.pos = pos;
  }
}

/**
 * Applies lore injection directives and the max-context priority override.
 * 로어 주입 지시문과 최대 컨텍스트 우선순위 재정의를 적용합니다.
 *
 * @param state - Directive state to mutate. 변경할 지시문 상태입니다.
 * @param name - Directive name. 지시문 이름입니다.
 * @param arg - Directive arguments. 지시문 인자입니다.
 */
function applyInjectDirective(
  state: LoreDirectiveState,
  name: string,
  arg: string[],
): void {
  if (name === "ignore_on_max_context") {
    state.priority = -1000;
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
 * Applies key search and matching mode directives.
 * 키 검색 및 매칭 모드 지시문을 적용합니다.
 *
 * @param state - Directive state to mutate. 변경할 지시문 상태입니다.
 * @param name - Directive name. 지시문 이름입니다.
 * @param arg - Directive arguments. 지시문 인자입니다.
 */
function applySearchDirective(
  state: LoreDirectiveState,
  name: string,
  arg: string[],
): void {
  if (name === "scan_depth") {
    state.scanDepth = parseInt(arg[0]);
    return;
  }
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
 * Applies activation, recursion, and priority state directives.
 * 활성화, 재귀, 우선순위 상태 지시문을 적용합니다.
 *
 * @param state - Directive state to mutate. 변경할 지시문 상태입니다.
 * @param name - Directive name. 지시문 이름입니다.
 * @param arg - Directive arguments. 지시문 인자입니다.
 */
function applyStateDirective(
  state: LoreDirectiveState,
  name: string,
  arg: string[],
): void {
  if (name === "activate") state.forceState = "activate";
  else if (name === "dont_activate") state.forceState = "deactivate";
  else if (name === "unrecursive") state.itemRecursive = false;
  else if (name === "recursive") state.itemRecursive = true;
  else if (name === "no_recursive_search") state.dontSearchWhenRecursive = true;
  else if (name === "priority") state.priority = parseInt(arg[0]);
}

/**
 * Routes one lore decorator directive into its accumulator handler.
 * 로어 데코레이터 지시문 하나를 해당 누적 핸들러로 분배합니다.
 *
 * @param state - Directive state to mutate. 변경할 지시문 상태입니다.
 * @param name - Directive name. 지시문 이름입니다.
 * @param arg - Directive arguments. 지시문 인자입니다.
 * @param options - Lore preparation options. 로어 준비 옵션입니다.
 * @returns False when the decorator should fall back. 대체 처리해야 하면 false입니다.
 */
function applyLoreDirective(
  state: LoreDirectiveState,
  name: string,
  arg: string[],
  options: LorePrepareOptions,
): boolean | void {
  if (UNSAFE_DIRECTIVES.has(name)) {
    state.unsafe = true;
    return false;
  }
  if (RANGE_DIRECTIVES.has(name)) {
    applyRangeDirective(state, name, arg, options);
    return;
  }
  if (POSITION_DIRECTIVES.has(name)) {
    applyPositionDirective(state, name, arg);
    return;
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
    applyStateDirective(state, name, arg);
    return;
  }
  if (IGNORED_DIRECTIVES.has(name)) return false;
  return false;
}

/**
 * Checks whether an entry contains an unsafe or non-finite directive state.
 * 항목에 안전하지 않거나 유한하지 않은 지시문 상태가 있는지 확인합니다.
 *
 * @param state - Directive state to validate. 검증할 지시문 상태입니다.
 * @returns True when the entry can be prepared for the server. 서버용으로 준비 가능하면 true입니다.
 */
function isValidDirectiveState(state: LoreDirectiveState): boolean {
  return (
    !state.unsafe &&
    Number.isFinite(state.scanDepth) &&
    Number.isFinite(state.priority)
  );
}

/**
 * Appends the lore entry's base activation key queries when needed.
 * 필요한 경우 로어 항목의 기본 활성화 키 쿼리를 추가합니다.
 *
 * @param lore - Lorebook entry. 로어북 항목입니다.
 * @param state - Directive state to mutate. 변경할 지시문 상태입니다.
 */
function appendActivationQueries(
  lore: loreBook,
  state: LoreDirectiveState,
): void {
  if (!(state.activated && state.forceState === "none" && !lore.alwaysActive)) {
    return;
  }
  state.searchQueries.push({ keys: lore.key.split(","), negative: false });
  if (lore.secondkey && lore.selective) {
    state.searchQueries.push({
      keys: lore.secondkey.split(","),
      negative: false,
    });
  }
}

/**
 * Prepares one lorebook entry for server-side matching.
 * 서버 측 매칭을 위해 로어북 항목 하나를 준비합니다.
 *
 * @param lore - Lorebook entry. 로어북 항목입니다.
 * @param index - Entry index in the combined lore list. 결합된 로어 목록의 항목 인덱스입니다.
 * @param options - Lore preparation options. 로어 준비 옵션입니다.
 * @returns Prepared entry, or null when unsupported. 준비된 항목 또는 지원되지 않으면 null입니다.
 */
function prepareLoreEntry(
  lore: loreBook,
  index: number,
  options: LorePrepareOptions,
): PreparedServerLoreEntry | null {
  const state = createDirectiveState(lore, options);
  const content = CCardLib.decorator.parse(lore.content, (name, arg) =>
    applyLoreDirective(state, name, arg, options),
  );
  if (!isValidDirectiveState(state)) return null;
  appendActivationQueries(lore, state);
  const recursive =
    state.itemRecursive === "global"
      ? options.recursiveScanning
      : state.itemRecursive;
  return {
    index,
    activated: state.activated,
    alwaysActive: lore.alwaysActive,
    forceState: state.forceState,
    recursive,
    content,
    source: lore.comment || `lorebook ${index}`,
    regex: lore.useRegex ?? false,
    scanDepth: state.scanDepth,
    fullWordMatching: state.fullWordMatching,
    dontSearchWhenRecursive: state.dontSearchWhenRecursive,
    searchQueries: state.searchQueries,
    depth: state.depth,
    pos: state.pos,
    role: state.role,
    order: lore.insertorder,
    priority: state.priority,
    inject: state.inject,
  };
}

/**
 * Checks whether a lore list contains child-mode or raw fallback decorators.
 * 로어 목록에 child 모드 또는 원본 대체 데코레이터가 있는지 확인합니다.
 *
 * @param fullLore - Combined lore entries. 결합된 로어 항목입니다.
 * @returns True when server preparation must be skipped. 서버 준비를 건너뛰어야 하면 true입니다.
 */
function hasUnsupportedLore(fullLore: loreBook[]): boolean {
  for (const lore of fullLore) {
    if (lore.mode === "child") return true;
    for (const line of lore.content.split("\n")) {
      if (line.trim().startsWith("@@@")) return true;
    }
  }
  return false;
}

export function prepareLoreEntriesForServer(
  fullLore: loreBook[],
  options: LorePrepareOptions,
): PreparedServerLoreEntry[] | null {
  if (hasUnsupportedLore(fullLore)) return null;
  const prepared: PreparedServerLoreEntry[] = [];
  try {
    for (let i = 0; i < fullLore.length; i++) {
      const lore = fullLore[i];
      if (!lore.alwaysActive && !lore.key) continue;
      const entry = prepareLoreEntry(lore, i, options);
      if (!entry) return null;
      prepared.push(entry);
    }
  } catch {
    return null;
  }
  return prepared;
}
