import { get } from "svelte/store";
import { CharEmotion } from "../../character/stores.svelte";
import type { CharacterRuntimeFields } from "../../character/characterParseFields";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type {
  customscript,
  Message,
} from "@risuai/protocol/domain/database.ts";
import type { ChatVarTarget } from "../../parser/chatVar.svelte";
import {
  risuChatParser,
  type CbsConditions,
} from "../../parser/parser.svelte";
import type {
  ParserModuleLorebooks,
  ParserModules,
} from "../../parser/parserState.svelte";
import type { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import type { RegexCompileCache } from "./regexCompileCache";

/**
 * Explicit parser context passed through async script and trigger pipelines
 * so overlapping calls stay isolated from module-level parser state.
 * 겹치는 비동기 호출이 모듈 전역 파서 상태에 간섭받지 않도록 스크립트 및
 * 트리거 파이프라인에 명시적으로 전달하는 파서 컨텍스트.
 */
export type ScriptParserContext = {
  userName?: string;
  personaPrompt?: string;
  modules?: ParserModules;
  moduleLorebooks?: ParserModuleLorebooks;
};

export type ScriptMode =
  "editinput" | "editoutput" | "editprocess" | "editdisplay";

export type PScript = {
  script: customscript;
  order: number;
  actions: string[];
};

type ScriptStorage = Awaited<ReturnType<typeof getSqlStorage>>;

export interface ScriptRunState {
  char: CharacterRuntimeFields;
  data: string;
  mode: ScriptMode;
  chatID: number;
  cbsConditions: CbsConditions;
  chatTarget?: ChatVarTarget;
  parserContext?: ScriptParserContext;
  selectedChaId?: string;
  selectedChatId?: string;
  sql: ScriptStorage;
  emoChanged: boolean;
  compiledRegexCache: RegexCompileCache;
}

type PreparedScript = {
  script: customscript;
  pscript: PScript;
  outScript: string;
  flag: string;
  reg: RegExp;
};

function getOptionalRecord<T>(
  record: Record<string, T>,
  key: string,
): T | undefined {
  return record[key];
}

function getArrayItem<T>(items: readonly T[], index: number): T | undefined {
  return items[index];
}

const MAX_SCRIPT_CBS_PASSES = 5;

/**
 * Runs bounded multi-pass CBS parsing until output stabilizes or no CBS delimiters remain.
 * 출력이 안정화되거나 CBS 구분자가 남지 않을 때까지 제한된 다중 패스 CBS 파싱을 실행합니다.
 *
 * @param text - Input text to parse. 파싱할 입력 텍스트.
 * @param state - Active script execution state. 활성 스크립트 실행 상태.
 * @returns Parsed text after up to `MAX_SCRIPT_CBS_PASSES` passes. 최대 `MAX_SCRIPT_CBS_PASSES`회 패스 후의 텍스트.
 */
export function parseScriptText(text: string, state: ScriptRunState): string {
  let current = text;
  for (let pass = 0; pass < MAX_SCRIPT_CBS_PASSES; pass++) {
    if (!current.includes("{") && !current.includes("<")) break;
    const next = risuChatParser(current, {
      chatID: state.chatID,
      cbsConditions: state.cbsConditions,
      chatTarget: state.chatTarget,
      ...state.parserContext,
    });
    if (next === current) break;
    current = next;
  }
  return current;
}

function sanitizeRegexFlags(flag: string): string {
  let cleaned = flag.trim().replace(/[^dgimsuvy]/g, "");
  cleaned = cleaned
    .split("")
    .filter((v, i, all) => all.indexOf(v) === i)
    .join("");
  if (cleaned.length === 0) return "u";
  return cleaned;
}

function scriptHasMoveAction(pscript: PScript, outScript: string): boolean {
  return (
    outScript.startsWith("@@move_top") ||
    outScript.startsWith("@@move_bottom") ||
    pscript.actions.includes("move_top") ||
    pscript.actions.includes("move_bottom")
  );
}

function prepareOutScript(script: customscript, pscript: PScript): string {
  let outScript = script.out.includes("$n")
    ? script.out.replaceAll("$n", "\n")
    : script.out;
  if (outScript.endsWith(">") && !pscript.actions.includes("no_end_nl")) {
    outScript += "\n";
  }
  return outScript;
}

function prepareScriptFlag(
  script: customscript,
  pscript: PScript,
  outScript: string,
): string {
  let flag = script.ableFlag ? script.flag || "g" : "g";
  if (scriptHasMoveAction(pscript, outScript)) flag = flag.replace("g", "");
  return sanitizeRegexFlags(flag);
}

function prepareScript(
  pscript: PScript,
  state: ScriptRunState,
): PreparedScript | null {
  const script = pscript.script;
  if (script.in === "") return null;
  if (script.type !== state.mode) return null;

  const outScript = prepareOutScript(script, pscript);
  const flag = prepareScriptFlag(script, pscript, outScript);
  const input = pscript.actions.includes("cbs")
    ? parseScriptText(script.in, state)
    : script.in;
  const reg = state.compiledRegexCache.get(input, flag);
  return { script, pscript, outScript, flag, reg };
}

function applyReplacement(
  outScript: string,
  reg: RegExp,
  state: ScriptRunState,
): void {
  reg.lastIndex = 0;
  const replaced = state.data.replace(reg, outScript);
  if (replaced !== state.data) {
    state.data = parseScriptText(replaced, state);
  }
}

function handleEmotion(script: customscript, state: ScriptRunState): void {
  const emoName = script.out.substring(6).trim();
  const char = state.char;
  const charemotions = get(CharEmotion);
  let tempEmotion = getOptionalRecord(charemotions, char.chaId);
  if (!tempEmotion) tempEmotion = [];
  if (tempEmotion.length > 4) tempEmotion.splice(0, 1);
  if (char.emotionImages.length === 0) return;

  for (const emo of char.emotionImages) {
    if (emo[0] !== emoName) continue;
    tempEmotion.push([emo[0], emo[1], Date.now()]);
    charemotions[char.chaId] = tempEmotion;
    CharEmotion.set(charemotions);
    state.emoChanged = true;
    break;
  }
}

async function handleInject(reg: RegExp, state: ScriptRunState): Promise<void> {
  if (state.selectedChatId) {
    const messages = await state.sql.message.list(state.selectedChatId);
    const message = getArrayItem(messages, state.chatID);
    if (message) {
      await state.sql.message.save(state.selectedChatId, {
        ...message,
        data: state.data,
        position: state.chatID,
      });
    }
  }
  const before = state.data;
  state.data = state.data.replace(reg, "");
  if (state.data !== before) {
    state.data = parseScriptText(state.data, state);
  }
}

function expandMoveTemplate(
  outScript: string,
  matched: RegExpMatchArray,
): string {
  const inData = matched[0];
  return outScript
    .replace("@@move_top ", "")
    .replace("@@move_bottom ", "")
    .replace(/(?<!\$)\$[0-9]+/g, (v) => {
      const index = Number.parseInt(v.substring(1));
      if (index < matched.length) return matched[index];
      return v;
    })
    .replace(/\$&/g, inData)
    .replace(/(?<!\$)\$<([^>]+)>/g, (v) => {
      const groupName = Number.parseInt(v.substring(2, v.length - 1));
      const groups = matched.groups;
      if (!groups) return v;
      const value = groups[String(groupName)];
      if (value) return value;
      return v;
    });
}

type MoveInput = {
  pscript: PScript;
  outScript: string;
  flag: string;
  reg: RegExp;
  state: ScriptRunState;
};

function handleMove(input: MoveInput): void {
  const { pscript, outScript, flag, reg, state } = input;
  const isGlobal = flag.includes("g");
  reg.lastIndex = 0;
  const matchAll = isGlobal ? state.data.matchAll(reg) : [state.data.match(reg)];
  reg.lastIndex = 0;
  const before = state.data;
  state.data = state.data.replace(reg, "");
  for (const matched of matchAll) {
    if (!matched) continue;
    const expanded = expandMoveTemplate(outScript, matched);
    const moveTop =
      outScript.startsWith("@@move_top") ||
      pscript.actions.includes("move_top");
    if (moveTop) state.data = expanded + "\n" + state.data;
    else state.data = state.data + "\n" + expanded;
  }
  if (state.data !== before) {
    state.data = parseScriptText(state.data, state);
  }
}

type RepeatMessageInput = {
  charFields: {
    firstMessage: string;
    alternateGreetings: string[];
  };
  chatFields: Pick<ChatFields, "fmIndex">;
  messages: readonly Message[];
  chatID: number;
  role: string;
};

function findRepeatBaseMessage(input: RepeatMessageInput): string {
  const { charFields, chatFields, messages, chatID, role } = input;
  const fmIndex = chatFields.fmIndex ?? -1;
  let lastChat =
    fmIndex === -1
      ? charFields.firstMessage
      : (charFields.alternateGreetings[fmIndex] ?? charFields.firstMessage);
  let pointer = chatID - 1;
  while (pointer >= 0) {
    const message = getArrayItem(messages, pointer);
    if (message && message.role === role) {
      lastChat = message.data;
      break;
    }
    pointer--;
  }
  return lastChat;
}

function applyRepeatBack(value: string | undefined, matched: string, data: string): string {
  if (!value) return data + matched;
  if (!matched) return data;
  switch (value) {
    case "end":
      return data + matched;
    case "start":
      return matched + data;
    case "end_nl":
      return data + "\n" + matched;
    case "start_nl":
      return matched + "\n" + data;
    default:
      return data;
  }
}

async function handleRepeatBack(
  prepared: PreparedScript,
  state: ScriptRunState,
): Promise<void> {
  const value = prepared.outScript.split(" ", 2)[1];
  if (!state.selectedChaId || !state.selectedChatId) return;
  const { sql, selectedChaId, selectedChatId } = state;
  const [selchar, chatFields, messages] = await Promise.all([
    sql.character.read(selectedChaId, "firstMessage", "alternateGreetings"),
    sql.chat.read(selectedChatId, "fmIndex"),
    sql.message.list(selectedChatId),
  ]);
  const current = getArrayItem(messages, state.chatID);
  if (!current) return;
  const lastChat = findRepeatBaseMessage({
    charFields: selchar,
    chatFields,
    messages,
    chatID: state.chatID,
    role: current.role,
  });
  const reg = prepared.reg;
  reg.lastIndex = 0;
  const matched = lastChat.match(reg);
  if (matched) {
    const before = state.data;
    state.data = applyRepeatBack(value, matched[0], state.data);
    if (state.data !== before) {
      state.data = parseScriptText(state.data, state);
    }
  }
}

async function handleMatchedAction(
  prepared: PreparedScript,
  state: ScriptRunState,
): Promise<void> {
  const { script, pscript, outScript, flag, reg } = prepared;
  if (outScript.startsWith("@@emo ")) {
    handleEmotion(script, state);
    return;
  }
  if (
    (outScript.startsWith("@@inject") || pscript.actions.includes("inject")) &&
    state.chatID !== -1
  ) {
    await handleInject(reg, state);
    return;
  }
  if (
    outScript.startsWith("@@move_top") ||
    outScript.startsWith("@@move_bottom") ||
    pscript.actions.includes("move_top") ||
    pscript.actions.includes("move_bottom")
  ) {
    handleMove({ pscript, outScript, flag, reg, state });
    return;
  }
  applyReplacement(outScript, reg, state);
}

async function executeActionScript(
  prepared: PreparedScript,
  state: ScriptRunState,
): Promise<void> {
  const { outScript, pscript, reg } = prepared;
  reg.lastIndex = 0;
  if (reg.test(state.data)) {
    reg.lastIndex = 0;
    await handleMatchedAction(prepared, state);
    return;
  }
  const repeatBack =
    outScript.startsWith("@@repeat_back") ||
    pscript.actions.includes("repeat_back");
  if (repeatBack && state.chatID !== -1) {
    await handleRepeatBack(prepared, state);
  }
}

export function executeScript(
  pscript: PScript,
  state: ScriptRunState,
): void | Promise<void> {
  const prepared = prepareScript(pscript, state);
  if (!prepared) return;
  if (prepared.outScript.startsWith("@@") || pscript.actions.length > 0) {
    return executeActionScript(prepared, state);
  }
  applyReplacement(prepared.outScript, prepared.reg, state);
}

const SCRIPT_ACTION_RE = /<([^>\n]+)>/g;

type CachedParsedScript = {
  rawFlag: string | undefined;
  pscript: PScript;
  orderChanged: boolean;
};

const parsedScriptActionCache = new WeakMap<customscript, CachedParsedScript>();

/**
 * Parses `<order N>` and action tags out of a custom script's flag string,
 * memoizing the parsed metadata per script object without deep cloning.
 * 사용자 지정 스크립트의 플래그 문자열에서 `<order N>`과 액션 태그를 파싱하고,
 * 깊은 복사 없이 스크립트 객체별로 결과를 메모이제이션함.
 *
 * @param script - Custom script definition. 사용자 지정 스크립트 정의.
 * @returns Parsed script entry and whether ordering changed. 파싱된 스크립트 항목과 순서 변경 여부.
 */
function parseScriptActions(script: customscript): {
  pscript: PScript;
  orderChanged: boolean;
} {
  const cached = parsedScriptActionCache.get(script);
  if (cached && cached.rawFlag === script.flag) {
    return { pscript: cached.pscript, orderChanged: cached.orderChanged };
  }

  let order = 0;
  let orderChanged = false;
  const actions: string[] = [];
  const strippedFlag = script.flag?.replace(
    SCRIPT_ACTION_RE,
    (_match: string, p1: string) => {
      const meta = p1.split(",").map((v) => v.trim());
      for (const item of meta) {
        if (item.startsWith("order ")) {
          order = Number.parseInt(item.substring(6));
          orderChanged = true;
        } else actions.push(item);
      }
      return "";
    },
  );
  const scriptData: customscript = { ...script, flag: strippedFlag };
  const pscript: PScript = { script: scriptData, order, actions };
  parsedScriptActionCache.set(script, {
    rawFlag: script.flag,
    pscript,
    orderChanged,
  });
  return { pscript, orderChanged };
}

export function parseScripts(scripts: customscript[]): PScript[] {
  const parsedScripts: PScript[] = [];
  let orderChanged = false;
  for (const script of scripts) {
    if (script.ableFlag && script.flag?.includes("<")) {
      const parsed = parseScriptActions(script);
      if (parsed.orderChanged) orderChanged = true;
      parsedScripts.push(parsed.pscript);
      continue;
    }
    parsedScripts.push({ script, order: 0, actions: [] });
  }
  if (orderChanged) parsedScripts.sort((a, b) => b.order - a.order);
  return parsedScripts;
}
