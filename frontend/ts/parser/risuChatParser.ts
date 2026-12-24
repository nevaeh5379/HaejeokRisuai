import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type { JsonValue } from "@risuai/protocol/json.ts";
import type { CharacterRuntimeFields } from "../character/characterParseFields";
import type { PresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
import type { ActiveChatView, matcherArg } from "../cbs";
import {
  evalFastMatcher,
  evalLeafTempVarSlice,
  parseEachArrayCached,
  renderEachTemplate,
} from "./cbsFastPath";
import { tryExecCompiledEach, type CbsVmContext } from "./cbsVm";
import {
  blockEndMatcher,
  blockStartMatcher,
  legacyBlockMatcher,
  matcher,
  type BlockStartResult,
  type blockMatch,
} from "./cbsMatcher";
import {
  currentCbsSettings,
  currentParserCharacter,
  currentParserMessages,
  overrideParserContext,
  restoreParserContext,
  snapshotParserContext,
  swapParserUserName,
  type CbsConditions,
  type ParserModuleLorebooks,
  type ParserModules,
  type ParserSettingsView,
} from "./parserState.svelte";

export type FunctionBlock = {
  data: string;
  arg: string[];
};

export type RisuChatParserArg = {
  authorNoteContent?: string;
  chatID?: number;
  db?: ParserSettingsView;
  chara?: string | CharacterRuntimeFields | null;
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
  chatTarget?: ChatExecutionTarget;
  triggerId?: string;
  presetSettings?: PresetSettings;
  chat?: ChatFields | ActiveChatView;
  messages?: Message[];
  userName?: string;
  personaPrompt?: string;
  modules?: ParserModules;
  moduleLorebooks?: ParserModuleLorebooks;
};

type CharaValue = Exclude<CharacterRuntimeFields, { type: "group" }> | string | null;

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

type ParseSession = {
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
  functions: Map<string, FunctionBlock> | null;
  arg: RisuChatParserArg;
  chatID: number;
  chara: CharaValue;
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
function resolveSessionChara(arg: RisuChatParserArg): CharaValue {
  const aChara = arg.chara;
  let chara: CharaValue = null;

  if (aChara) {
    if (typeof aChara !== "string" && aChara.type === "group") {
      chara = resolveGroupSpeaker() ?? "bot";
    } else {
      chara = aChara;
    }
  }

  if (arg.tokenizeAccurate) {
    const selchar = chara ?? currentParserCharacter();
    if (!selchar) chara = "bot";
  }

  return chara;
}

/**
 * Finds the speaker character for a group chat from the last message.
 * 마지막 메시지에서 그룹 채팅의 화자 캐릭터를 찾음.
 *
 * @returns Speaker character or `null`. 화자 캐릭터 또는 `null`.
 */
function resolveGroupSpeaker(): Exclude<CharacterRuntimeFields, { type: "group" }> | null {
  const lastSaying = currentParserMessages()?.at(-1)?.saying;
  if (!lastSaying) return null;

  const activeChar = currentParserCharacter();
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
 * @param da - Raw input text. 원본 입력 텍스트.
 * @param arg - Parser arguments. 파서 인자.
 * @param chara - Resolved character. 결정된 캐릭터.
 * @returns Fresh session. 새로운 세션.
 */
function createSession(
  da: string,
  arg: RisuChatParserArg,
  chara: CharaValue,
): ParseSession {
  const normalizedDa =
    da.includes("<") && LEGACY_ANGLE_TAG_RE.test(da)
      ? da.replace(LEGACY_ANGLE_TAG_GLOBAL_RE, "{{$1}}")
      : da;
  return {
    da: normalizedDa,
    pointer: 0,
    legacyHashDepth: 0,
    inputFrames: null,
    nested: [""],
    stackType: new Uint8Array(32),
    pureModeDepth: 0,
    blockStack: null,
    tempVar: {},
    vmCtx: null,
    functions: arg.functions ?? null,
    arg,
    chatID: arg.chatID ?? -1,
    chara,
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
    db: currentCbsSettings(),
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
  matcherObj: RisuMatcherObj,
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

  const matchResult = blockStartMatcher(dat, matcherObj);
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
  matcherObj: RisuMatcherObj,
  text: string,
): string {
  const subSession = createSession(
    text,
    parentSession.arg,
    parentSession.chara,
  );
  subSession.tempVar = parentSession.tempVar;
  subSession.functions = parentSession.functions;
  subSession.vmCtx = parentSession.vmCtx;
  runLoop(subSession, matcherObj);
  parentSession.tempVar = subSession.tempVar;
  parentSession.functions = subSession.functions;
  return assembleResult(subSession);
}

function getOrCreateVmCtx(
  session: ParseSession,
  matcherObj: RisuMatcherObj,
): CbsVmContext {
  if (session.vmCtx !== null) return session.vmCtx;
  const ctx: CbsVmContext = {
    tempVar: session.tempVar,
    matcherObj,
    compiledBlocks: new Map(),
    slotOnlyArrayCache: new Map(),
    slots: {},
    fallbackParse: (text: string) =>
      runNestedFallback(session, matcherObj, text),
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
 * @param matcherObj - Matcher context. 매처 컨텍스트.
 * @param blockType - Each block result. each 블록 결과.
 * @param matchResult - Processed block body. 처리된 블록 본문.
 */
function expandEachBlock(
  session: ParseSession,
  matcherObj: RisuMatcherObj,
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
  const vmCtx = getOrCreateVmCtx(session, matcherObj);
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
 * Finishes a closed block: each expansion, function registration, or append.
 * 닫힌 블록을 마무리: each 확장, 함수 등록, 또는 추가.
 *
 * @param session - Parse session. 파싱 세션.
 * @param dat - Closing statement content. 닫는 문의 내용.
 */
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
  matcherObj: RisuMatcherObj,
  blockType: BlockStartResult,
  matchResult: string,
): void {
  if (blockType.type === "each" && blockType.type2) {
    expandEachBlock(session, matcherObj, blockType, matchResult);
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
function handleBlockEnd(
  session: ParseSession,
  matcherObj: RisuMatcherObj,
): void {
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
  appendBlockResult(
    session,
    matcherObj,
    blockType,
    blockEndMatcher(dat2, blockType),
  );
}

/**
 * Handles `/` closing statements for open block stacks.
 * 열린 블록 스택에 대한 `/` 닫기 문을 처리함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param matcherObj - Matcher context. 매처 컨텍스트.
 * @param dat - Closing statement content. 닫는 문의 내용.
 * @returns `true` when the statement was consumed. 문을 소비하면 `true`.
 */
function handleSlashBlock(
  session: ParseSession,
  matcherObj: RisuMatcherObj,
  dat: string,
): boolean {
  if (session.stackType[session.nested.length] === 5) {
    handleBlockEnd(session, matcherObj);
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
    !data || !hasCbsMarkup(data) ? data : runRisuChatSession(data, session.arg),
  );
  return true;
}

/**
 * Falls back to CBS matching for an unhandled curly statement.
 * 처리되지 않은 중괄호 문에 대해 CBS 매칭으로 폴백함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param matcherObj - Matcher context. 매처 컨텍스트.
 * @param dat - Statement content. 문 내용.
 */
function handleMatcherFallback(
  session: ParseSession,
  matcherObj: RisuMatcherObj,
  dat: string,
): void {
  if (session.pureModeDepth > 0) {
    appendChunk(session, `{{${dat}}}`);
    return;
  }
  const fastResult = evalFastMatcher(session.tempVar, matcherObj, dat);
  if (fastResult !== null) {
    appendChunk(session, fastResult);
    return;
  }
  const mc = matcher(dat, matcherObj, session.tempVar);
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

/**
 * Dispatches a completed `{{...}}` tag body to block/function/matcher handlers.
 * 닫힌 `{{...}}` 태그 본문을 블록·함수·매처 핸들러로 분배함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param matcherObj - Matcher context. 매처 컨텍스트.
 * @param dat - Tag body text. 태그 본문 텍스트.
 */
function dispatchClosedTag(
  session: ParseSession,
  matcherObj: RisuMatcherObj,
  dat: string,
): void {
  const firstCode = dat.charCodeAt(0);
  if (firstCode === HASH_CODE || firstCode === 58 /* ':' */) {
    handleCurlyStatement(session, matcherObj, dat);
    return;
  }
  if (firstCode === 47 /* '/' */ && dat.charCodeAt(1) !== 47) {
    if (handleSlashBlock(session, matcherObj, dat)) return;
  }
  if (firstCode === 99 /* 'c' */ && dat.startsWith("call::")) {
    if (handleCallFunction(session, dat)) return;
  }
  handleMatcherFallback(session, matcherObj, dat);
}

/**
 * Handles the `}` token of the parse loop.
 * 파싱 루프의 `}` 토큰을 처리함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param matcherObj - Matcher context. 매처 컨텍스트.
 */
function handleCloseBrace(
  session: ParseSession,
  matcherObj: RisuMatcherObj,
): void {
  if (shouldAppendLiteralBrace(session)) {
    appendChunk(session, "}");
    return;
  }
  session.pointer++;
  const dat = session.nested.pop() ?? "";
  dispatchClosedTag(session, matcherObj, dat);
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
 * Attempts to dispatch a flat `{{...}}` leaf tag starting at `openIdx` without
 * pushing or popping a stack frame.
 * `openIdx`에서 시작하는 중첩 없는 단순 `{{...}}` 리프 태그를 스택 프레임 푸시/팝
 * 없이 즉시 처리함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param matcherObj - Matcher context. 매처 컨텍스트.
 * @param da - Current input string. 현재 입력 문자열.
 * @param openIdx - Index of the first `{`. 첫 `{`의 인덱스.
 * @returns `true` when dispatched as a leaf tag. 리프 태그로 처리되었으면 `true`.
 */
function tryDispatchLeafAt(
  session: ParseSession,
  matcherObj: RisuMatcherObj,
  da: string,
  openIdx: number,
): boolean {
  if (da.charCodeAt(openIdx + 1) !== OPEN_BRACE_CODE) return false;
  const bodyStart = openIdx + 2;
  const delimIdx = findNextTagDelimiter(
    da,
    bodyStart,
    session.legacyHashDepth > 0,
  );
  if (
    delimIdx === -1 ||
    da.charCodeAt(delimIdx) !== CLOSE_BRACE_CODE ||
    da.charCodeAt(delimIdx + 1) !== CLOSE_BRACE_CODE
  ) {
    return false;
  }
  session.pointer = delimIdx + 1;
  const leafRes = evalLeafTempVarSlice(session, da, bodyStart, delimIdx);
  if (leafRes !== null) {
    appendChunk(session, leafRes);
  } else {
    dispatchClosedTag(session, matcherObj, da.slice(bodyStart, delimIdx));
  }
  session.pointer++;
  return true;
}

/**
 * Advances the scanner outside of an active tag by jumping directly to the next `{`.
 * When `{{` opens a flat leaf tag without nested braces, dispatches it directly
 * without pushing or popping a stack frame.
 * 활성 태그 밖에서 다음 `{` 위치로 바로 건너뛰어 스캐너를 전진시킴.
 * `{{`가 중첩 중괄호 없는 단순 리프 태그를 열면 스택 프레임 푸시/팝 없이 즉시 처리함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param matcherObj - Matcher context. 매처 컨텍스트.
 */
function stepOutsideTag(
  session: ParseSession,
  matcherObj: RisuMatcherObj,
): void {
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
  if (tryDispatchLeafAt(session, matcherObj, da, nextOpen)) return;
  session.pointer = nextOpen;
  handleOpenBrace(session);
  session.pointer++;
}

/**
 * Advances the scanner inside an active `{{...}}` or `{#...#}` tag.
 * 활성 `{{...}}` 또는 `{#...#}` 태그 내부에서 스캐너를 전진시킴.
 *
 * @param session - Parse session. 파싱 세션.
 * @param matcherObj - Matcher context. 매처 컨텍스트.
 */
function stepInsideTag(
  session: ParseSession,
  matcherObj: RisuMatcherObj,
): void {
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
  else handleCloseBrace(session, matcherObj);
  session.pointer++;
}

/**
 * Runs the token loop until all input sources are consumed, jumping across
 * plain text spans with `indexOf` outside tags and scanning `charCodeAt`
 * inside tags without allocating RegExp match objects.
 * 모든 입력 소스가 소진될 때까지 토큰 루프를 실행하며, 태그 밖에서는 `indexOf`로
 * 일반 텍스트 구간을 건너뛰고 태그 안에서는 RegExp 매치 객체 할당 없이
 * `charCodeAt`으로 스캔함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param matcherObj - Matcher context. 매처 컨텍스트.
 */
function runLoop(session: ParseSession, matcherObj: RisuMatcherObj): void {
  for (;;) {
    if (session.pointer >= session.da.length) {
      if (!popInputSource(session)) break;
      continue;
    }
    const depth = session.nested.length;
    if (depth === 1 || session.stackType[depth] !== 1) {
      stepOutsideTag(session, matcherObj);
    } else {
      stepInsideTag(session, matcherObj);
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
function runRisuChatSession(da: string, arg: RisuChatParserArg): string {
  arg.callStack = (arg.callStack ?? 0) + 1;

  if (arg.callStack > 20) return "ERROR: Call stack limit reached";

  const chara = resolveSessionChara(arg);
  const session = createSession(da, arg, chara);
  const matcherObj = buildMatcherObj(session);

  try {
    runLoop(session, matcherObj);
  } catch (error) {
    if (error instanceof ForceReturnSignal) return error.value;
    throw error;
  }

  return assembleResult(session);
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
function hasCharaObjectOverride(
  chara: RisuChatParserArg["chara"],
): boolean {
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

/**
 * Parses Risu CBS markup (`{{...}}`, `{{#block}}`, functions) into display text.
 * Risu CBS 마크업(`{{...}}`, `{{#block}}`, 함수)을 표시 텍스트로 파싱함.
 *
 * @param da - Raw markup text. 원본 마크업 텍스트.
 * @param arg - Optional parsing context options. 선택적 파싱 컨텍스트 옵션.
 * @returns Parsed text. 파싱된 텍스트.
 */
export function risuChatParser(
  da: string,
  arg: RisuChatParserArg = {},
): string {
  if (!da || !hasCbsMarkup(da)) return da;
  if (!hasFullParserContextOverrides(arg)) {
    if (arg.userName === undefined) {
      return runRisuChatSession(da, arg);
    }
    const prevUserName = swapParserUserName(arg.userName);
    try {
      return runRisuChatSession(da, arg);
    } finally {
      swapParserUserName(prevUserName);
    }
  }
  const snapshot = snapshotParserContext();
  overrideParserContext({
    db: arg.db,
    presetSettings: arg.presetSettings,
    chara: arg.chara,
    chat: arg.chat,
    messages: arg.messages,
    userName: arg.userName,
    personaPrompt: arg.personaPrompt,
    modules: arg.modules,
    moduleLorebooks: arg.moduleLorebooks,
  });
  try {
    return runRisuChatSession(da, arg);
  } finally {
    restoreParserContext(snapshot);
  }
}