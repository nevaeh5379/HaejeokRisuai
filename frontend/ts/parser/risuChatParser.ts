import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type { CharacterRuntimeFields } from "../character/characterParseFields";
import type { PresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
import type { ActiveChatView, matcherArg } from "../cbs";
import {
  blockEndMatcher,
  blockStartMatcher,
  legacyBlockMatcher,
  matcher,
  parseArray,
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

type ParseSession = {
  da: string;
  pointer: number;
  nested: string[];
  stackType: Uint8Array;
  pureModeNest: Set<number> | null;
  blockNestType: Map<number, BlockStartResult> | null;
  tempVar: { [key: string]: string };
  functions: Map<string, FunctionBlock> | null;
  arg: RisuChatParserArg;
  chatID: number;
  chara: CharaValue;
};

const PURE_BLOCK_TYPES: readonly blockMatch[] = [
  "ignore",
  "pure",
  "each",
  "function",
  "pure-display",
  "escape",
];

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
  return {
    da:
      da.includes("<") && LEGACY_ANGLE_TAG_RE.test(da)
        ? da.replace(LEGACY_ANGLE_TAG_GLOBAL_RE, "{{$1}}")
        : da,
    pointer: 0,
    nested: [""],
    stackType: new Uint8Array(32),
    pureModeNest: null,
    blockNestType: null,
    tempVar: {},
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
  session.nested[session.nested.length - 1] += chunk;
}

/**
 * Builds the matcher context object passed to CBS callbacks.
 * CBS 콜백에 전달되는 매처 컨텍스트 객체를 만듦.
 *
 * @param session - Parse session. 파싱 세션.
 * @returns Matcher context. 매처 컨텍스트.
 */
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
    cbsConditions: arg.cbsConditions ?? {},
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
  if (
    session.da[session.pointer + 1] !== "{" &&
    session.da[session.pointer + 1] !== "#"
  ) {
    appendChunk(session, session.da[session.pointer]);
    return;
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
    session.da[session.pointer + 1] !== "}" ||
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
  if (session.pureModeNest && session.pureModeNest.size > 0) {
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
  setStackType(session, session.nested.length, 5);
  session.blockNestType ??= new Map<number, BlockStartResult>();
  session.blockNestType.set(session.nested.length, matchResult);
  if (PURE_BLOCK_TYPES.includes(matchResult.type)) {
    session.pureModeNest ??= new Set<number>();
    session.pureModeNest.add(session.nested.length);
  }
}

/**
 * Expands an `#each` block body across every array entry.
 * `#each` 블록 본체를 배열의 모든 항목에 대해 확장함.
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
  let sub = type2.substring(asIndex + 4).trim();
  let array = parseArray(type2.substring(0, asIndex));
  if (asIndex === -1) {
    //compability mode
    const subind = type2.lastIndexOf(" ");
    if (subind === -1) return;

    sub = type2.substring(subind + 1);
    array = parseArray(type2.substring(0, subind));
  }

  const slotToken = `{{slot::${sub}}}`;
  const parts: string[] = [];
  for (let i = 0; i < array.length; i++) {
    const entry = array[i];
    parts.push(
      matchResult.replaceAll(
        slotToken,
        typeof entry === "string" ? entry : JSON.stringify(entry),
      ),
    );
  }
  const added = parts.join("");

  session.da =
    session.da.substring(0, session.pointer + 1) +
    (blockType.mode === "keep" ? added : added.trim()) +
    session.da.substring(session.pointer + 1);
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
  const blockType = session.blockNestType?.get(session.nested.length);
  if (!blockType) return;
  if (PURE_BLOCK_TYPES.includes(blockType.type)) {
    session.pureModeNest?.delete(session.nested.length);
  }
  session.blockNestType?.delete(session.nested.length);

  const dat2 = session.nested.pop() ?? "";
  appendBlockResult(session, blockType, blockEndMatcher(dat2, blockType));
}

/**
 * Handles `/` closing statements for open block stacks.
 * 열린 블록 스택에 대한 `/` 닫기 문을 처리함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param dat - Closing statement content. 닫는 문의 내용.
 * @returns `true` when the statement was consumed. 문을 소비하면 `true`.
 */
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
  const mc =
    session.pureModeNest && session.pureModeNest.size > 0
      ? null
      : matcher(dat, matcherObj, session.tempVar);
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
    appendChunk(session, session.da[session.pointer]);
    return;
  }
  session.pointer++;
  const dat = session.nested.pop() ?? "";

  if (dat.startsWith("#") || dat.startsWith(":")) {
    handleCurlyStatement(session, matcherObj, dat);
    return;
  }
  if (dat.startsWith("/") && !dat.startsWith("//")) {
    if (handleSlashBlock(session, dat)) return;
  }
  if (dat.startsWith("call::")) {
    if (handleCallFunction(session, dat)) return;
  }
  handleMatcherFallback(session, matcherObj, dat);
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
function runLoop(session: ParseSession, matcherObj: RisuMatcherObj): void {
  const specialRe = /[{#}]/g;
  while (session.pointer < session.da.length) {
    specialRe.lastIndex = session.pointer;
    const match = specialRe.exec(session.da);
    if (!match) {
      appendChunk(session, session.da.slice(session.pointer));
      session.pointer = session.da.length;
      break;
    }
    if (match.index > session.pointer) {
      appendChunk(session, session.da.slice(session.pointer, match.index));
    }
    session.pointer = match.index;
    const ch = session.da[session.pointer];
    if (ch === "{") handleOpenBrace(session);
    else if (ch === "#") handleLegacyHash(session);
    else handleCloseBrace(session, matcherObj);
    session.pointer++;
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

function hasParserContextOverrides(arg: RisuChatParserArg): boolean {
  return (
    arg.db !== undefined ||
    arg.presetSettings !== undefined ||
    hasCharaObjectOverride(arg.chara) ||
    arg.chat !== undefined ||
    arg.messages !== undefined ||
    arg.userName !== undefined ||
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
  if (!hasParserContextOverrides(arg)) {
    return runRisuChatSession(da, arg);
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