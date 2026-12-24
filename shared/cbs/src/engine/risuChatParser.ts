import type { JsonValue } from "../json";
import { calcString } from "../calc";
import { substituteCalcVarsWithReader } from "../calcVars";
import { getDefaultCbsRegistry } from "../register";
import type { CbsRegistry } from "../registry";
import type {
  ActiveChatView,
  CbsCharacter,
  CbsCharacterEntry,
  CbsChatFields,
  CbsChatTarget,
  CbsConditions,
  CbsLoreBook,
  CbsMessage,
  CbsModule,
  matcherArg,
  PresetState,
  SettingsState,
} from "../types";
import {
  evalFastMatcher,
  evalLeafTempVarSlice,
  parseEachArrayCached,
  renderEachTemplate,
} from "./cbsFastPath";
import {
  evalOps,
  getOrPromoteHotTemplate,
  tryExecCompiledEach,
  type CbsVmContext,
} from "./cbsVm";
import {
  blockEndMatcher,
  blockStartMatcher,
  createCbsMatcher,
  legacyBlockMatcher,
  type BlockStartResult,
  type blockMatch,
  type CbsMatcherRuntime,
} from "./cbsMatcher";
import {
  createDefaultCbsHost,
  type CbsContextOverrides,
  type CbsHostOptions,
  type CbsRuntimeHost,
} from "./host";

export type FunctionBlock = {
  data: string;
  arg: string[];
};

export type RisuChatParserArg = {
  authorNoteContent?: string;
  chatID?: number;
  db?: SettingsState;
  chara?: string | CbsCharacterEntry | null;
  rmVar?: boolean;
  var?: { [key: string]: string };
  tokenizeAccurate?: boolean;
  consistantChar?: boolean;
  visualize?: boolean;
  role?: string;
  runVar?: boolean;
  functions?: Map<string, FunctionBlock>;
  callStack?: number;
  cbsConditions?: CbsConditions;
  chatTarget?: CbsChatTarget;
  triggerId?: string;
  presetSettings?: PresetState;
  chat?: CbsChatFields | ActiveChatView;
  messages?: readonly CbsMessage[];
  userName?: string;
  personaPrompt?: string;
  modules?: readonly CbsModule[];
  moduleLorebooks?: readonly CbsLoreBook[];
};

export type CbsEngineOptions = CbsHostOptions & {
  registry?: CbsRegistry;
};

export type CbsEngine = {
  parse: (text: string, arg?: RisuChatParserArg) => string;
  evaluateCalc: (expression: string, target?: CbsChatTarget) => number;
  substituteCalcVars: (
    expression: string,
    target?: CbsChatTarget,
    readChatVar?: (name: string) => string,
  ) => string;
  readonly host: CbsRuntimeHost;
  readonly registry: CbsRegistry;
};

type CharaValue = CbsCharacter | string | null;

type RisuMatcherObj = matcherArg & { callStack?: number };

const LEGACY_ANGLE_TAG_RE = /<(?:user|char|bot)>/i;
const LEGACY_ANGLE_TAG_GLOBAL_RE = /<(user|char|bot)>/gi;

const OPEN_BRACE_CODE = 123; // '{'
const CLOSE_BRACE_CODE = 125; // '}'
const HASH_CODE = 35; // '#'

type EachStreamFrame = {
  templateParts: string[] | null;
  rawBody: string;
  array: readonly JsonValue[];
  index: number;
  trimStartPending: boolean;
  trimEndLast: boolean;
};

type InputFrame = {
  da: string;
  pointer: number;
  each: EachStreamFrame | null;
};

const REUSABLE_STACK_TYPE = new Uint8Array(64);

type ParseSession = {
  host: CbsRuntimeHost;
  matcherRuntime: CbsMatcherRuntime;
  da: string;
  pointer: number;
  legacyHashDepth: number;
  inputFrames: InputFrame[] | null;
  nested: string[];
  stackType: Uint8Array;
  pureModeDepth: number;
  blockStack: (BlockStartResult | undefined)[] | null;
  tempVar: { [key: string]: string };
  vmCtx: CbsVmContext | null;
  matcherObj: RisuMatcherObj | null;
  functions: Map<string, FunctionBlock> | null;
  arg: RisuChatParserArg;
  chatID: number;
  chara: CharaValue;
  consistantChar: boolean;
  chatTarget: CbsChatTarget | undefined;
};

/**
 * Checks whether a block type suspends inner CBS evaluation (pure mode).
 * 블록 유형이 내부 CBS 평가를 중단하는 순수 모드인지 확인함.
 *
 * @param type - Block match type. 블록 매칭 유형.
 * @returns `true` when the block runs in pure mode. 순수 모드 블록이면 `true`.
 */
function isPureBlockType(type: blockMatch): boolean {
  return (
    type === "ignore" ||
    type === "pure" ||
    type === "each" ||
    type === "function" ||
    type === "pure-display" ||
    type === "escape"
  );
}

/**
 * Internal signal carrying an early `__return__` value out of the parse loop.
 * 파싱 루프에서 조기 `__return__` 값을 꺼내기 위한 내부 신호.
 */
class ForceReturnSignal extends Error {
  readonly value: string;

  constructor(value: string) {
    super(value);
    this.value = value;
  }
}

/**
 * Resolves the effective character for the session, including group chats.
 * 그룹 채팅을 포함한 세션의 유효 캐릭터를 결정함.
 *
 * @param arg - Parser arguments. 파서 인자.
 * @returns Effective character value. 유효 캐릭터 값.
 */
function resolveSessionChara(
  host: CbsRuntimeHost,
  arg: RisuChatParserArg,
): CharaValue {
  const aChara = arg.chara;
  let chara: CharaValue = null;

  if (aChara) {
    if (typeof aChara !== "string" && aChara.type === "group") {
      chara = resolveGroupSpeaker(host) ?? "bot";
    } else {
      chara = aChara;
    }
  }

  if (arg.tokenizeAccurate) {
    const selchar = chara ?? host.getCurrentCharacter();
    if (!selchar) chara = "bot";
  }

  return chara;
}

/**
 * Finds the speaker character for a group chat from the last message.
 * 마지막 메시지에서 그룹 채팅의 화자 캐릭터를 찾음.
 *
 * @param host - Active CBS runtime host. 활성 CBS 런타임 호스트.
 * @returns Speaker character or `null`. 화자 캐릭터 또는 `null`.
 */
function resolveGroupSpeaker(host: CbsRuntimeHost): CbsCharacter | null {
  const lastSaying = host.getCurrentMessages()?.at(-1)?.saying;
  if (!lastSaying) return null;

  const activeChar = host.getCurrentCharacter();
  if (
    !activeChar ||
    typeof activeChar === "string" ||
    activeChar.type === "group" ||
    activeChar.chaId !== lastSaying
  ) {
    return null;
  }

  return activeChar;
}

/**
 * Creates the mutable parse session for one `risuChatParser` run.
 * 한 번의 `risuChatParser` 실행에 대한 가변 파싱 세션을 만듦.
 *
 * @param host - Active CBS runtime host. 활성 CBS 런타임 호스트.
 * @param matcherRuntime - Active CBS matcher runtime. 활성 CBS 매처 런타임.
 * @param da - Raw input text. 원본 입력 텍스트.
 * @param arg - Parser arguments. 파서 인자.
 * @param chara - Resolved character. 결정된 캐릭터.
 * @returns Fresh session. 새로운 세션.
 */
function createSession(
  host: CbsRuntimeHost,
  matcherRuntime: CbsMatcherRuntime,
  da: string,
  arg: RisuChatParserArg,
  chara: CharaValue,
): ParseSession {
  const normalizedDa =
    da.includes("<") && LEGACY_ANGLE_TAG_RE.test(da)
      ? da.replace(LEGACY_ANGLE_TAG_GLOBAL_RE, "{{$1}}")
      : da;
  return {
    host,
    matcherRuntime,
    da: normalizedDa,
    pointer: 0,
    legacyHashDepth: 0,
    inputFrames: null,
    nested: [""],
    stackType:
      arg.callStack === 1 ? REUSABLE_STACK_TYPE : new Uint8Array(32),
    pureModeDepth: 0,
    blockStack: null,
    tempVar: {},
    vmCtx: null,
    matcherObj: null,
    functions: arg.functions ?? null,
    arg,
    chatID: arg.chatID ?? -1,
    chara,
    consistantChar: arg.consistantChar ?? false,
    chatTarget: arg.chatTarget,
  };
}

/**
 * Sets the stack frame type at a given nesting depth, growing the backing
 * buffer on demand when deeply nested CBS blocks exceed the initial capacity.
 * 주어진 중첩 깊이의 스택 프레임 유형을 설정하며, 깊게 중첩된 CBS 블록이
 * 초기 용량을 넘으면 내부 버퍼를 동적으로 확장함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param depth - Current nesting depth (`session.nested.length`). 현재 중첩 깊이(`session.nested.length`).
 * @param type - Stack frame type code. 스택 프레임 유형 코드.
 */
function setStackType(session: ParseSession, depth: number, type: number): void {
  if (depth >= session.stackType.length) {
    const nextSize = Math.max(depth + 1, session.stackType.length * 2);
    const grown = new Uint8Array(nextSize);
    grown.set(session.stackType);
    session.stackType = grown;
  }
  session.stackType[depth] = type;
}

/**
 * Appends a text chunk to the active (top-of-stack) output buffer.
 * 현재 활성(스택 최상단) 출력 버퍼에 텍스트 청크를 추가함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param chunk - Text chunk to append. 추가할 텍스트 청크.
 */
function appendChunk(session: ParseSession, chunk: string): void {
  if (chunk.length === 0) return;
  const top = session.nested.length - 1;
  const current = session.nested[top];
  session.nested[top] = current.length === 0 ? chunk : current + chunk;
}

/**
 * Builds the matcher context object passed to CBS callbacks.
 * CBS 콜백에 전달되는 매처 컨텍스트 객체를 만듦.
 *
 * @param session - Parse session. 파싱 세션.
 * @returns Matcher context. 매처 컨텍스트.
 */
const EMPTY_CBS_CONDITIONS: CbsConditions = {};

function buildMatcherObj(
  session: ParseSession,
): RisuMatcherObj & { getNested: () => string[] } {
  const arg = session.arg;
  return {
    authorNoteContent:
      arg.authorNoteContent ?? arg.chatTarget?.authorNoteContent,
    chatID: session.chatID,
    chara: session.chara,
    rmVar: arg.rmVar ?? false,
    db: session.host.getSettings(),
    var: arg.var ?? undefined,
    tokenizeAccurate: arg.tokenizeAccurate ?? false,
    displaying: arg.visualize ?? false,
    role: arg.role,
    runVar: arg.runVar ?? false,
    consistantChar: arg.consistantChar ?? false,
    cbsConditions: arg.cbsConditions ?? EMPTY_CBS_CONDITIONS,
    chatTarget: arg.chatTarget,
    triggerId: arg.triggerId,
    callStack: arg.callStack,
    getNested: () => [session.nested[session.nested.length - 1]],
    setNestedRoot: (val: string) => {
      session.nested[session.nested.length - 1] = val;
    },
  };
}

/**
 * Returns or lazily creates the session's `matcherObj`.
 * 세션의 `matcherObj`를 반환하거나 필요 시 지연 생성함.
 *
 * @param session - Parse session. 파싱 세션.
 * @returns Matcher context. 매처 컨텍스트.
 */
function getMatcherObj(session: ParseSession): RisuMatcherObj {
  if (session.matcherObj !== null) return session.matcherObj;
  const obj = buildMatcherObj(session);
  session.matcherObj = obj;
  return obj;
}

/**
 * Handles the `{` token of the parse loop.
 * 파싱 루프의 `{` 토큰을 처리함.
 *
 * @param session - Parse session. 파싱 세션.
 */
function handleOpenBrace(session: ParseSession): void {
  const nextCode = session.da.charCodeAt(session.pointer + 1);
  if (nextCode !== OPEN_BRACE_CODE && nextCode !== HASH_CODE) {
    appendChunk(session, "{");
    return;
  }
  if (nextCode === HASH_CODE) {
    session.legacyHashDepth++;
  }
  session.pointer++;
  session.nested.push("");
  setStackType(session, session.nested.length, 1);
}

/**
 * Checks whether a `}`/`#` token is not a real brace pair start.
 * `}`/`#` 토큰이 실제 중괄호 쌍의 시작이 아닌지 확인함.
 *
 * @param session - Parse session. 파싱 세션.
 * @returns `true` when the token should be appended literally. 문자 그대로 추가해야 하면 `true`.
 */
function shouldAppendLiteralBrace(session: ParseSession): boolean {
  return (
    session.da.charCodeAt(session.pointer + 1) !== CLOSE_BRACE_CODE ||
    session.nested.length === 1 ||
    session.stackType[session.nested.length] !== 1
  );
}

/**
 * Handles the legacy `{#...#}` if statement token.
 * 레거시 `{#...#}` if 문 토큰을 처리함.
 *
 * @param session - Parse session. 파싱 세션.
 */
function handleLegacyHash(session: ParseSession): void {
  //legacy if statement, deprecated
  if (shouldAppendLiteralBrace(session)) {
    appendChunk(session, session.da[session.pointer]);
    return;
  }
  if (session.legacyHashDepth > 0) {
    session.legacyHashDepth--;
  }
  session.pointer++;
  const dat = session.nested.pop() ?? "";
  const mc = legacyBlockMatcher(dat);
  appendChunk(session, mc ?? `{#${dat}#}`);
}

/**
 * Handles a `#`/`:` curly statement inside a closing brace.
 * 닫는 중괄호 내부의 `#`/`:` 중괄호 문을 처리함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param matcherObj - Matcher context. 매처 컨텍스트.
 * @param dat - Statement content. 문 내용.
 */
function handleCurlyStatement(
  session: ParseSession,
  dat: string,
): void {
  if (session.pureModeDepth > 0) {
    appendChunk(session, `{{${dat}}}`);
    if (dat !== ":else") {
      session.nested.push("");
      setStackType(session, session.nested.length, 6);
    }
    return;
  }

  const matchResult = blockStartMatcher(
    dat,
    getMatcherObj(session),
    session.host,
  );
  if (matchResult.type === "nothing") {
    appendChunk(session, `{{${dat}}}`);
    return;
  }

  session.nested.push("");
  const depth = session.nested.length;
  setStackType(session, depth, 5);
  session.blockStack ??= [];
  session.blockStack[depth] = matchResult;
  if (isPureBlockType(matchResult.type)) {
    session.pureModeDepth++;
  }
}

/**
 * Pushes the remainder of the current input buffer onto the input stack.
 * 현재 입력 버퍼의 남은 구간을 입력 스택에 저장함.
 *
 * @param session - Parse session. 파싱 세션.
 */
function saveCurrentInputSource(session: ParseSession): void {
  const resumeAt = session.pointer + 1;
  if (resumeAt < session.da.length) {
    session.inputFrames ??= [];
    session.inputFrames.push({
      da: session.da,
      pointer: resumeAt,
      each: null,
    });
  }
}

/**
 * Pushes a dynamically expanded text buffer onto the input source stack so the
 * loop consumes it before resuming the remainder of the current input.
 * 동적으로 확장된 텍스트 버퍼를 입력 소스 스택에 올려 현재 입력의 나머지보다
 * 먼저 소비하도록 함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param expanded - Expanded text to parse next. 다음에 파싱할 확장 텍스트.
 */
function pushInputSource(session: ParseSession, expanded: string): void {
  if (expanded.length === 0) return;
  saveCurrentInputSource(session);
  session.da = expanded;
  session.pointer = -1;
}

/**
 * Renders one iteration of a streaming `#each` frame without allocating the
 * entire concatenated loop output up front.
 * 전체 루프 출력을 미리 이어 붙이지 않고 스트리밍 `#each` 프레임의 한 반복을 렌더링함.
 *
 * @param frame - Active `#each` stream frame. 활성 `#each` 스트림 프레임.
 * @returns Rendered chunk for the current entry. 현재 항목의 렌더링 청크.
 */
function renderEachStreamChunk(frame: EachStreamFrame): string {
  const idx = frame.index;
  let chunk: string;
  if (frame.templateParts === null) {
    chunk = frame.rawBody;
  } else {
    const entry = frame.array[idx];
    const value = typeof entry === "string" ? entry : JSON.stringify(entry);
    const parts = frame.templateParts;
    chunk = parts.length === 2 ? parts[0] + value + parts[1] : parts.join(value);
  }
  if (frame.trimStartPending) {
    chunk = chunk.trimStart();
    if (chunk.length > 0) frame.trimStartPending = false;
  }
  if (idx === frame.array.length - 1 && frame.trimEndLast) {
    chunk = chunk.trimEnd();
  }
  return chunk;
}

/**
 * Pushes a lazy streaming `#each` frame onto the input stack so large loops
 * allocate only one iteration chunk at a time.
 * 큰 `#each` 루프가 한 번에 한 반복 청크만 할당하도록 지연 스트리밍 프레임을
 * 입력 스택에 올림.
 *
 * @param session - Parse session. 파싱 세션.
 * @param frame - Streaming `#each` frame. 스트리밍 `#each` 프레임.
 */
function pushEachStream(
  session: ParseSession,
  frame: EachStreamFrame,
): void {
  saveCurrentInputSource(session);
  const firstChunk = renderEachStreamChunk(frame);
  frame.index = 1;
  if (frame.index < frame.array.length) {
    session.inputFrames ??= [];
    session.inputFrames.push({
      da: "",
      pointer: 0,
      each: frame,
    });
  }
  session.da = firstChunk;
  session.pointer = -1;
}

/**
 * Returns or lazily creates the per-session VM context used to execute
 * compiled `#each` bodies without global state retention.
 * 전역 상태를 남기지 않고 컴파일된 `#each` 본문을 실행하는 세션별 VM 컨텍스트를
 * 반환하거나 지연 생성함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param matcherObj - Matcher context. 매처 컨텍스트.
 * @returns Per-session VM context. 세션별 VM 컨텍스트.
 */
function runNestedFallback(
  parentSession: ParseSession,
  text: string,
): string {
  const subSession = createSession(
    parentSession.host,
    parentSession.matcherRuntime,
    text,
    parentSession.arg,
    parentSession.chara,
  );
  subSession.tempVar = parentSession.tempVar;
  subSession.functions = parentSession.functions;
  subSession.vmCtx = parentSession.vmCtx;
  subSession.matcherObj = parentSession.matcherObj;
  runLoop(subSession);
  parentSession.tempVar = subSession.tempVar;
  parentSession.functions = subSession.functions;
  return assembleResult(subSession);
}

function getOrCreateVmCtx(session: ParseSession): CbsVmContext {
  if (session.vmCtx !== null) return session.vmCtx;
  const ctx: CbsVmContext = {
    host: session.host,
    matcherRuntime: session.matcherRuntime,
    tempVar: session.tempVar,
    matcherObj: getMatcherObj(session),
    compiledBlocks: new Map(),
    slotOnlyArrayCache: new Map(),
    slots: {},
    fallbackParse: (text: string) => runNestedFallback(session, text),
  };
  session.vmCtx = ctx;
  return ctx;
}

/**
 * Expands an `#each` block body across every array entry, preferring the
 * per-session IR compiler/VM and falling back to streaming expansion for
 * unsupported syntax.
 * `#each` 블록 본체를 배열의 모든 항목에 대해 확장하며, 세션별 IR 컴파일러·VM을
 * 우선 사용하고 미지원 문법은 스트리밍 확장으로 폴백함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param blockType - Each block result. each 블록 결과.
 * @param matchResult - Processed block body. 처리된 블록 본문.
 */
function expandEachBlock(
  session: ParseSession,
  blockType: BlockStartResult,
  matchResult: string,
): void {
  const type2 = blockType.type2 ?? "";
  const asIndex = type2.lastIndexOf(" as ");
  let sub: string;
  let arrayText: string;
  if (asIndex !== -1) {
    sub = type2.substring(asIndex + 4).trim();
    arrayText = type2.substring(0, asIndex);
  } else {
    const subind = type2.lastIndexOf(" ");
    if (subind === -1) return;
    sub = type2.substring(subind + 1);
    arrayText = type2.substring(0, subind);
  }

  const array = parseEachArrayCached(arrayText);
  if (array.length === 0) return;

  const keep = blockType.mode === "keep";
  const vmCtx = getOrCreateVmCtx(session);
  const compiledOut = tryExecCompiledEach(
    { array, matchResult, slotName: sub, keep },
    vmCtx,
  );
  if (compiledOut !== null) {
    session.tempVar = vmCtx.tempVar;
    appendChunk(session, compiledOut);
    return;
  }

  const slotToken = `{{slot::${sub}}}`;
  if (array.length === 1 || matchResult === slotToken) {
    const added = renderEachTemplate(matchResult, slotToken, array);
    pushInputSource(session, keep ? added : added.trim());
    return;
  }

  const hasSlot = matchResult.includes(slotToken);
  pushEachStream(session, {
    templateParts: hasSlot ? matchResult.split(slotToken) : null,
    rawBody: matchResult,
    array,
    index: 0,
    trimStartPending: !keep,
    trimEndLast: !keep,
  });
}

/**
 * Appends a finished block result according to its block type.
 * 종료된 블록 결과를 블록 유형에 따라 추가함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param blockType - Block start result. 블록 시작 결과.
 * @param matchResult - Processed block body. 처리된 블록 본문.
 */
function appendBlockResult(
  session: ParseSession,
  blockType: BlockStartResult,
  matchResult: string,
): void {
  if (blockType.type === "each" && blockType.type2) {
    expandEachBlock(session, blockType, matchResult);
    return;
  }
  if (blockType.type === "function" && blockType.funcArg?.length) {
    session.functions ??= new Map<string, FunctionBlock>();
    session.functions.set(blockType.funcArg[0], {
      data: matchResult,
      arg: blockType.funcArg.slice(1),
    });
    return;
  }
  if (blockType.type === "pure-display") {
    appendChunk(
      session,
      matchResult.replaceAll("{{", "\\{\\{").replaceAll("}}", "\\}\\}"),
    );
    return;
  }
  if (matchResult === "") return;

  appendChunk(session, matchResult);
}

/**
 * Finishes a closed block: each expansion, function registration, or append.
 * 닫힌 블록을 마무리: each 확장, 함수 등록, 또는 추가.
 *
 * @param session - Parse session. 파싱 세션.
 */
function handleBlockEnd(session: ParseSession): void {
  const depth = session.nested.length;
  const blockType = session.blockStack?.[depth];
  if (!blockType) return;
  if (isPureBlockType(blockType.type)) {
    session.pureModeDepth--;
  }
  if (session.blockStack) {
    session.blockStack[depth] = undefined;
  }

  const dat2 = session.nested.pop() ?? "";
  appendBlockResult(session, blockType, blockEndMatcher(dat2, blockType));
}

function handleSlashBlock(session: ParseSession, dat: string): boolean {
  if (session.stackType[session.nested.length] === 5) {
    handleBlockEnd(session);
    return true;
  }
  if (session.stackType[session.nested.length] === 6) {
    const sft = session.nested.pop() ?? "";
    appendChunk(session, sft + `{{${dat}}}`);
    return true;
  }
  return false;
}

/**
 * Handles a `call::` invocation of a registered function block.
 * 등록된 함수 블록의 `call::` 호출을 처리함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param dat - Statement content. 문 내용.
 * @returns `true` when the statement was consumed. 문을 소비하면 `true`.
 */
function handleCallFunction(session: ParseSession, dat: string): boolean {
  if (session.arg.callStack && session.arg.callStack > 20) {
    appendChunk(session, `ERROR: Call stack limit reached`);
    return true;
  }
  if (!session.functions) return false;
  const argData = dat.slice(6).split("::");
  const funcName = argData[0];
  const func = session.functions.get(funcName);
  if (!func) return false;

  let data = func.data;
  for (let i = 0; i < argData.length; i++) {
    data = data.replaceAll(`{{arg::${i}}}`, argData[i]);
  }

  session.arg.functions = session.functions;
  appendChunk(
    session,
    !data || !hasCbsMarkup(data)
      ? data
      : runRisuChatSession(session.host, session.matcherRuntime, data, session.arg),
  );
  return true;
}

/**
 * Falls back to CBS matching for an unhandled curly statement.
 * 처리되지 않은 중괄호 문에 대해 CBS 매칭으로 폴백함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param dat - Statement content. 문 내용.
 */
function handleMatcherFallback(
  session: ParseSession,
  dat: string,
): void {
  if (session.pureModeDepth > 0) {
    appendChunk(session, `{{${dat}}}`);
    return;
  }
  const matcherObj = getMatcherObj(session);
  const fastResult = evalFastMatcher(
    session.host,
    session.tempVar,
    matcherObj,
    dat,
  );
  if (fastResult !== null) {
    appendChunk(session, fastResult);
    return;
  }
  const mc = session.matcherRuntime.match(dat, matcherObj, session.tempVar);
  if (!mc && mc !== "") appendChunk(session, `{{${dat}}}`);
  else if (typeof mc === "string") appendChunk(session, mc);
  else {
    appendChunk(session, mc.text);
    session.tempVar = mc.var;
    if (session.tempVar["__force_return__"]) {
      throw new ForceReturnSignal(session.tempVar["__return__"] ?? "null");
    }
  }
}

function dispatchClosedTag(
  session: ParseSession,
  dat: string,
): void {
  const firstCode = dat.charCodeAt(0);
  if (firstCode === HASH_CODE || firstCode === 58 /* ':' */) {
    handleCurlyStatement(session, dat);
    return;
  }
  if (firstCode === 47 /* '/' */ && dat.charCodeAt(1) !== 47) {
    if (handleSlashBlock(session, dat)) return;
  }
  if (firstCode === 99 /* 'c' */ && dat.startsWith("call::")) {
    if (handleCallFunction(session, dat)) return;
  }
  handleMatcherFallback(session, dat);
}

function handleCloseBrace(session: ParseSession): void {
  if (shouldAppendLiteralBrace(session)) {
    appendChunk(session, "}");
    return;
  }
  session.pointer++;
  const dat = session.nested.pop() ?? "";
  dispatchClosedTag(session, dat);
}

/**
 * Runs the token loop until the input is fully consumed, copying plain text
 * spans in bulk between special delimiter characters.
 * 입력이 모두 소진될 때까지 토큰 루프를 실행하며, 특수 구분자 사이의 일반
 * 텍스트 구간을 청크 단위로 일괄 복사함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param matcherObj - Matcher context. 매처 컨텍스트.
 */
/**
 * Pops the next pending input source from the session stack when the current
 * input buffer reaches its end.
 * 현재 입력 버퍼가 끝에 도달했을 때 세션 스택에서 다음 대기 입력 소스를 꺼냄.
 *
 * @param session - Parse session. 파싱 세션.
 * @returns `true` when another input source was restored. 다른 입력 소스를 복원했으면 `true`.
 */
/**
 * Advances the active streaming `#each` frame at the top of the input stack,
 * popping it once its final iteration has been scheduled.
 * 입력 스택 최상단의 스트리밍 `#each` 프레임을 한 단계 전진시키며,
 * 마지막 반복이 예약되면 스택에서 제거함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param eachFrame - Active streaming frame. 활성 스트리밍 프레임.
 */
function advanceEachStreamFrame(
  session: ParseSession,
  frames: InputFrame[],
  eachFrame: EachStreamFrame,
): void {
  const chunk = renderEachStreamChunk(eachFrame);
  eachFrame.index++;
  if (eachFrame.index >= eachFrame.array.length) {
    frames.pop();
  }
  session.da = chunk;
  session.pointer = 0;
}

function popInputSource(session: ParseSession): boolean {
  const frames = session.inputFrames;
  if (!frames || frames.length === 0) return false;
  const top = frames[frames.length - 1];
  if (top.each !== null) {
    advanceEachStreamFrame(session, frames, top.each);
    return true;
  }
  frames.pop();
  session.da = top.da;
  session.pointer = top.pointer;
  return true;
}

/**
 * Finds the next `{` or `}` delimiter index in `da` starting at `start`.
 * `da`의 `start` 위치부터 다음 `{` 또는 `}` 구분자 인덱스를 찾음.
 *
 * @param da - Current input string. 현재 입력 문자열.
 * @param start - Starting offset. 시작 오프셋.
 * @returns Index of the next brace, or `-1` when none exists. 다음 중괄호 인덱스이며 없으면 `-1`.
 */
function findNextBrace(da: string, start: number): number {
  const len = da.length;
  for (let i = start; i < len; i++) {
    const code = da.charCodeAt(i);
    if (code === OPEN_BRACE_CODE || code === CLOSE_BRACE_CODE) return i;
  }
  return -1;
}

/**
 * Finds the next delimiter character index inside an open `{{...}}` or `{#...#}` tag.
 * 열린 `{{...}}` 또는 `{#...#}` 태그 안에서 다음 구분자 문자 인덱스를 찾음.
 *
 * @param da - Current input string. 현재 입력 문자열.
 * @param start - Starting offset. 시작 오프셋.
 * @param includeHash - Whether `#` should also be treated as a delimiter. `#`도 구분자로 볼지 여부.
 * @returns Index of the next delimiter, or `-1` when none exists. 다음 구분자 인덱스이며 없으면 `-1`.
 */
function findNextTagDelimiter(
  da: string,
  start: number,
  includeHash: boolean,
): number {
  if (!includeHash) return findNextBrace(da, start);
  const len = da.length;
  for (let i = start; i < len; i++) {
    const code = da.charCodeAt(i);
    if (
      code === OPEN_BRACE_CODE ||
      code === CLOSE_BRACE_CODE ||
      code === HASH_CODE
    ) {
      return i;
    }
  }
  return -1;
}

/**
 * Opens a `{{` tag starting at `openIdx`, either dispatching it immediately as
 * a flat leaf tag or pushing its already-scanned prefix onto the stack without
 * re-scanning any characters.
 * `openIdx`에서 시작하는 `{{` 태그를 열어, 단순 리프 태그면 즉시 처리하고 중첩
 * 태그면 이미 스캔한 접두사를 스택에 올려 문자를 중복 스캔하지 않음.
 *
 * @param session - Parse session. 파싱 세션.
 * @param da - Current input string. 현재 입력 문자열.
 * @param openIdx - Index of the first `{`. 첫 `{`의 인덱스.
 */
function openDoubleCurlyAt(
  session: ParseSession,
  da: string,
  openIdx: number,
): void {
  const bodyStart = openIdx + 2;
  const delimIdx = findNextTagDelimiter(
    da,
    bodyStart,
    session.legacyHashDepth > 0,
  );
  if (
    delimIdx !== -1 &&
    da.charCodeAt(delimIdx) === CLOSE_BRACE_CODE &&
    da.charCodeAt(delimIdx + 1) === CLOSE_BRACE_CODE
  ) {
    session.pointer = delimIdx + 1;
    if (
      da.charCodeAt(bodyStart) === 47 /* '/' */ &&
      da.charCodeAt(bodyStart + 1) !== 47 &&
      session.stackType[session.nested.length] === 5
    ) {
      handleBlockEnd(session);
      session.pointer++;
      return;
    }
    const leafRes = evalLeafTempVarSlice(session, da, bodyStart, delimIdx);
    if (leafRes !== null) {
      appendChunk(session, leafRes);
    } else {
      dispatchClosedTag(session, da.slice(bodyStart, delimIdx));
    }
    session.pointer++;
    return;
  }
  if (delimIdx === -1) {
    session.nested.push(da.slice(bodyStart));
    setStackType(session, session.nested.length, 1);
    session.pointer = da.length;
    return;
  }
  session.nested.push(da.slice(bodyStart, delimIdx));
  setStackType(session, session.nested.length, 1);
  session.pointer = delimIdx;
}

function stepOutsideTag(session: ParseSession): void {
  const da = session.da;
  const ptr = session.pointer;
  const nextOpen = da.indexOf("{", ptr);
  if (nextOpen === -1) {
    appendChunk(session, ptr === 0 ? da : da.slice(ptr));
    session.pointer = da.length;
    return;
  }
  if (nextOpen > ptr) {
    appendChunk(session, da.slice(ptr, nextOpen));
  }
  if (da.charCodeAt(nextOpen + 1) === OPEN_BRACE_CODE) {
    openDoubleCurlyAt(session, da, nextOpen);
    return;
  }
  session.pointer = nextOpen;
  handleOpenBrace(session);
  session.pointer++;
}

function stepInsideTag(session: ParseSession): void {
  const da = session.da;
  const ptr = session.pointer;
  const idx = findNextTagDelimiter(da, ptr, session.legacyHashDepth > 0);
  if (idx === -1) {
    appendChunk(session, ptr === 0 ? da : da.slice(ptr));
    session.pointer = da.length;
    return;
  }
  if (idx > ptr) {
    appendChunk(session, da.slice(ptr, idx));
  }
  session.pointer = idx;
  const code = da.charCodeAt(idx);
  if (code === OPEN_BRACE_CODE) handleOpenBrace(session);
  else if (code === HASH_CODE) handleLegacyHash(session);
  else handleCloseBrace(session);
  session.pointer++;
}

function runLoop(session: ParseSession): void {
  for (;;) {
    if (session.pointer >= session.da.length) {
      if (!popInputSource(session)) break;
      continue;
    }
    const depth = session.nested.length;
    if (depth === 1 || session.stackType[depth] !== 1) {
      stepOutsideTag(session);
    } else {
      stepInsideTag(session);
    }
  }
}

/**
 * Assembles the nested buffers into the final output string.
 * 중첩된 버퍼들을 최종 출력 문자열로 조립함.
 *
 * @param session - Parse session. 파싱 세션.
 * @returns Final output. 최종 출력.
 */
function assembleResult(session: ParseSession): string {
  if (session.nested.length === 1) return session.nested[0];

  let result = "";
  while (session.nested.length > 1) {
    let dat = session.stackType[session.nested.length] === 1 ? "{{" : "<";
    dat += session.nested.pop() ?? "";
    result = dat + result;
  }
  return session.nested[0] + result;
}

/**
 * Runs one parse session, translating early-return signals into results.
 * 한 번의 파싱 세션을 실행하고 조기 반환 신호를 결과로 변환함.
 *
 * @param da - Raw input text. 원본 입력 텍스트.
 * @param arg - Parser arguments. 파서 인자.
 * @returns Parsed output. 파싱된 출력.
 */
/**
 * Attempts to run a promoted hot template through the IR VM when eligible.
 * 조건을 충족하는 승격된 핫 템플릿을 IR VM으로 실행 시도함.
 *
 * @param da - Raw template string. 원본 템플릿 문자열.
 * @param arg - Parser arguments. 파서 인자.
 * @param chara - Resolved character. 결정된 캐릭터.
 * @returns Rendered output when executed via VM, or `null` to use the scanner. VM 실행 결과 또는 `null`.
 */
function tryRunHotTemplate(
  host: CbsRuntimeHost,
  matcherRuntime: CbsMatcherRuntime,
  da: string,
  arg: RisuChatParserArg,
  chara: CharaValue,
): string | null {
  if (
    arg.callStack !== 1 ||
    arg.functions ||
    (da.includes("<") && LEGACY_ANGLE_TAG_RE.test(da))
  ) {
    return null;
  }
  const hotProg = getOrPromoteHotTemplate(da);
  if (hotProg === null) return null;
  const session = createSession(host, matcherRuntime, da, arg, chara);
  return evalOps(hotProg.ops, getOrCreateVmCtx(session));
}

function runRisuChatSession(
  host: CbsRuntimeHost,
  matcherRuntime: CbsMatcherRuntime,
  da: string,
  arg: RisuChatParserArg,
): string {
  arg.callStack = (arg.callStack ?? 0) + 1;

  if (arg.callStack > 20) return "ERROR: Call stack limit reached";

  const chara = resolveSessionChara(host, arg);
  try {
    const hotOut = tryRunHotTemplate(host, matcherRuntime, da, arg, chara);
    if (hotOut !== null) return hotOut;

    const session = createSession(host, matcherRuntime, da, arg, chara);
    runLoop(session);
    return assembleResult(session);
  } catch (error) {
    if (error instanceof ForceReturnSignal) return error.value;
    throw error;
  }
}

/**
 * Checks whether a string contains any CBS delimiters or legacy angle tags.
 * 문자열에 CBS 구분자나 레거시 꺾쇠 태그가 포함되어 있는지 확인함.
 *
 * @param text - Candidate message text. 검사할 메시지 텍스트.
 * @returns `true` when CBS parsing is required. CBS 파싱이 필요하면 `true`.
 */
function hasCbsMarkup(text: string): boolean {
  return (
    text.includes("{{") ||
    text.includes("{#") ||
    (text.includes("<") && LEGACY_ANGLE_TAG_RE.test(text))
  );
}

/**
 * Checks whether `arg` carries any parser-context override fields.
 * `arg`에 파서 컨텍스트 재정의 필드가 하나라도 포함되어 있는지 확인함.
 *
 * @param arg - Parser arguments. 파서 인자.
 * @returns `true` when context snapshot/override/restore is needed. 컨텍스트 스냅샷/재정의/복원이 필요하면 `true`.
 */
function hasCharaObjectOverride(chara: RisuChatParserArg["chara"]): boolean {
  return chara !== undefined && chara !== null && typeof chara !== "string";
}

function hasFullParserContextOverrides(arg: RisuChatParserArg): boolean {
  return (
    arg.db !== undefined ||
    arg.presetSettings !== undefined ||
    hasCharaObjectOverride(arg.chara) ||
    arg.chat !== undefined ||
    arg.messages !== undefined ||
    arg.personaPrompt !== undefined ||
    arg.modules !== undefined ||
    arg.moduleLorebooks !== undefined
  );
}

function hasAnyContextOverride(arg: RisuChatParserArg): boolean {
  return (
    arg.userName !== undefined ||
    hasFullParserContextOverrides(arg)
  );
}

/**
 * Creates a standalone CBS engine instance that parses CBS markup without
 * relying on browser globals, Svelte stores, or global singleton state.
 * 브라우저 전역 객체, Svelte 스토어, 전역 싱글톤 상태에 의존하지 않고
 * CBS 마크업을 파싱하는 독립형 CBS 엔진 인스턴스를 생성함.
 *
 * @param options - Optional host callbacks, initial variables, and custom registry. 선택적 호스트 콜백, 초기 변수, 사용자 정의 레지스트리.
 * @returns Configured `CbsEngine` instance. 구성된 `CbsEngine` 인스턴스.
 */
export function createCbsEngine(options: CbsEngineOptions = {}): CbsEngine {
  const { registry = getDefaultCbsRegistry(), ...hostOptions } = options;
  const host = createDefaultCbsHost(hostOptions);

  const parse = (da: string, arg: RisuChatParserArg = {}): string => {
    if (!da || !hasCbsMarkup(da)) return da;
    if (!hasAnyContextOverride(arg) || !host.withOverrides) {
      return runRisuChatSession(host, matcherRuntime, da, arg);
    }
    const overrides: CbsContextOverrides = {
      db: arg.db,
      presetSettings: arg.presetSettings,
      chara: arg.chara,
      chat: arg.chat,
      messages: arg.messages,
      userName: arg.userName,
      personaPrompt: arg.personaPrompt,
      modules: arg.modules,
      moduleLorebooks: arg.moduleLorebooks,
    };
    return host.withOverrides(overrides, () =>
      runRisuChatSession(host, matcherRuntime, da, arg),
    );
  };

  const matcherRuntime = createCbsMatcher(
    host,
    (text, nestedArg) => parse(text, nestedArg),
    registry,
  );

  const substituteCalcVars = (
    expression: string,
    target?: CbsChatTarget,
    readChatVar?: (name: string) => string,
  ): string =>
    substituteCalcVarsWithReader(expression, {
      getChatVar: readChatVar ?? ((name) => host.getChatVar(name, target)),
      getGlobalChatVar: (name) => host.getGlobalChatVar(name, target),
    });

  const evaluateCalc = (
    expression: string,
    target?: CbsChatTarget,
  ): number => calcString(substituteCalcVars(expression, target));

  return {
    parse,
    evaluateCalc,
    substituteCalcVars,
    host,
    registry,
  };
}