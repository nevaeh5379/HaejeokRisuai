import type { customscript } from "@risuai/protocol/domain/database.ts";
import {
  risuChatParser,
  type simpleCharacterArgument,
} from "../parser/parser.svelte";
import { getModuleRegexScripts } from "../process/modules/modules";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import {
  readPresetFields,
  readTranslationCharacter,
  type TranslationCharacter,
} from "./translatorShared";

interface pEdittransScript {
  script: customscript;
  flag: string;
  order: number;
  actions: string[];
}

/** Extra options for edittrans regex application.
 * edittrans 정규식 적용을 위한 추가 옵션. */
export type EdittransOptions = {
  chatID?: number;
  chatTarget?: ChatExecutionTarget;
};

/**
 * Collects edittrans scripts from the preset, modules, and the always-existing
 * character.
 * 프리셋, 모듈, 그리고 항상 존재하는 캐릭터로부터 edittrans 스크립트를
 * 수집함.
 *
 * @param alwaysExistChar - Character used for module script lookup. / 모듈 스크립트 조회에 사용되는 캐릭터.
 * @param options - Edittrans options. / edittrans 옵션.
 * @returns Concatenated edittrans scripts. / 연결된 edittrans 스크립트.
 */
async function collectEdittransScripts(
  alwaysExistChar: TranslationCharacter,
  options: EdittransOptions,
): Promise<customscript[]> {
  const activeChaId = activeSelection.chaId;
  const activeChatId = activeSelection.chatId;
  const sql = await getSqlStorage();
  const chatTarget = options.chatTarget;
  const [presetFields, targetCharacter, targetChat] = await Promise.all([
    readPresetFields("regex"),
    chatTarget && activeChaId === chatTarget.characterId
      ? readTranslationCharacter(activeChaId)
      : undefined,
    chatTarget && activeChatId && activeChatId === chatTarget.chatId
      ? sql.chat.read(activeChatId, "modules").catch(() => undefined)
      : undefined,
  ]);
  const moduleCharacter =
    targetCharacter ??
    (alwaysExistChar.type === "simple" ? undefined : alwaysExistChar);
  const moduleScripts = await getModuleRegexScripts(
    moduleCharacter,
    undefined,
    targetChat,
  );
  return (presetFields?.regex ?? [])
    .concat(moduleScripts)
    .concat(alwaysExistChar.customscript);
}

/** Parsed custom flag metadata of one edittrans script.
 * 하나의 edittrans 스크립트를 파싱한 커스텀 플래그 메타데이터. */
type ParsedEdittransFlags = {
  flag: string;
  order: number;
  actions: string[];
  orderChanged: boolean;
};

/**
 * Parses custom flags such as `<order N>` out of the raw flag string.
 * 원본 플래그 문자열에서 `<order N>` 등의 커스텀 플래그를 파싱함.
 *
 * @param rawFlag - Flag string possibly containing custom metadata. / 커스텀 메타데이터를 포함할 수 있는 플래그 문자열.
 * @returns Parsed flag, order, actions, and order-change marker. / 파싱된 플래그, 순서, 액션, 순서 변경 표시.
 */
function parseEdittransFlags(rawFlag: string): ParsedEdittransFlags {
  const actions: string[] = [];
  const orders: number[] = [];
  let flag = rawFlag.replace(/<([^>\n]+)>/g, (v: string, p1: string) => {
    const meta = p1.split(",").map((entry) => entry.trim());
    for (const item of meta) {
      if (item.startsWith("order ")) orders.push(Number.parseInt(item.substring(6)));
      else actions.push(item);
    }
    return "";
  });

  if (actions.includes("move_top") || actions.includes("move_bottom")) {
    flag = flag.replace("g", "");
  } //temperary fix

  //remove unsupported flag
  flag = flag.trim().replace(/[^dgimsuvy]/g, "");

  //remove repeated flags
  flag = flag
    .split("")
    .filter((v, i, a) => a.indexOf(v) === i)
    .join("");

  if (flag.length === 0) flag = "u";

  return {
    flag,
    order: orders.length > 0 ? orders[orders.length - 1] : 0,
    actions,
    orderChanged: orders.length > 0,
  };
}

/**
 * Filters edittrans scripts and normalizes their flags.
 * edittrans 스크립트를 필터링하고 플래그를 정규화함.
 *
 * @param scripts - Raw scripts to filter. / 필터링할 원본 스크립트.
 * @returns Parsed edittrans scripts sorted when orders changed. / 순서가 변경된 경우 정렬된 파싱된 edittrans 스크립트.
 */
function parseEdittransScripts(scripts: customscript[]): pEdittransScript[] {
  const parsedScripts: pEdittransScript[] = [];
  let orderChanged = false;

  for (const script of scripts) {
    if (script.type !== "edittrans") continue;

    if (!script.in) continue;

    const initialFlag = script.ableFlag ? script.flag || "g" : "g";
    const parsedFlags = parseEdittransFlags(initialFlag);
    if (parsedFlags.orderChanged) orderChanged = true;

    parsedScripts.push({
      script,
      flag: parsedFlags.flag,
      order: parsedFlags.order,
      actions: parsedFlags.actions,
    });
  }

  if (orderChanged) parsedScripts.sort((a, b) => b.order - a.order); //sort by order
  return parsedScripts;
}

/**
 * Expands capture/group references of one match into the output script.
 * 한 일치 항목의 캡처/그룹 참조를 출력 스크립트로 확장함.
 *
 * @param outScript - Output script template. / 출력 스크립트 템플릿.
 * @param matched - The regular expression match. / 정규식 일치 항목.
 * @returns The expanded output text. / 확장된 출력 텍스트.
 */
function buildOutScript(outScript: string, matched: RegExpMatchArray): string {
  return outScript
    .replace(/(?<!\$)\$[0-9]+/g, (v) => {
      const index = Number.parseInt(v.substring(1));
      if (index < matched.length) return matched[index];

      return v;
    })
    .replace(/\$&/g, matched[0])
    //kept identical to processScriptFull, where parseInt on a group name never resolves
    .replace(/(?<!\$)\$<([^>]+)>/g, (v) => {
      const groupName = Number.parseInt(v.substring(2, v.length - 1));
      if (matched.groups && matched.groups[groupName]) {
        return matched.groups[groupName];
      }

      return v;
    });
}

/**
 * Applies a move-style script by removing all matches and re-inserting their
 * outputs above or below the text.
 * 이동 방식 스크립트를 적용하기 위해 모든 일치 항목을 제거하고 그
 * 출력을 텍스트 위나 아래에 다시 삽입함.
 *
 * @param text - Text to transform. / 변환할 텍스트.
 * @param reg - Compiled script regex. / 컴파일된 스크립트 정규식.
 * @param outScript - Output script template. / 출력 스크립트 템플릿.
 * @param pscript - Parsed script metadata. / 파싱된 스크립트 메타데이터.
 * @returns The transformed text. / 변환된 텍스트.
 */
function applyMoveScript(
  text: string,
  reg: RegExp,
  outScript: string,
  pscript: pEdittransScript,
): string {
  const isGlobal = pscript.flag.includes("g");
  const matchAll = isGlobal ? text.matchAll(reg) : [text.match(reg)];
  let result = text.replace(reg, "");
  for (const matched of matchAll) {
    if (!matched) continue;
    const out = buildOutScript(outScript, matched);
    if (pscript.actions.includes("move_top")) result = out + "\n" + result;
    else result = result + "\n" + out;
  }
  return result;
}

/**
 * Applies one parsed edittrans script to the text, logging and keeping the
 * text unchanged when the script fails.
 * 파싱된 edittrans 스크립트 하나를 텍스트에 적용하며, 실패 시 로그를
 * 남기고 텍스트를 유지함.
 *
 * @param text - Text to transform. / 변환할 텍스트.
 * @param pscript - Parsed script to apply. / 적용할 파싱된 스크립트.
 * @param chatID - Chat ID used by the cbs action. / cbs 액션이 사용하는 채팅 ID.
 * @returns The transformed text. / 변환된 텍스트.
 */
function applyEdittransScript(
  text: string,
  pscript: pEdittransScript,
  chatID: number,
): string {
  try {
    const script = pscript.script;

    let input = script.in;
    if (pscript.actions.includes("cbs")) {
      input = risuChatParser(input, { chatID: chatID });
    }

    const reg = new RegExp(input, pscript.flag);
    const outScript = script.out.replaceAll("$n", "\n");

    if (
      pscript.actions.includes("move_top") ||
      pscript.actions.includes("move_bottom")
    ) {
      return applyMoveScript(text, reg, outScript, pscript);
    }
    return text.replace(reg, outScript);
  } catch (error) {
    console.error(error);
    return text;
  }
}

/**
 * Applies the character's edittrans regex scripts to the translated text.
 * 캐릭터의 edittrans 정규식 스크립트를 번역된 텍스트에 적용함.
 *
 * @param text - Text to transform. / 변환할 텍스트.
 * @param charArg - Character argument; empty string skips processing. / 캐릭터 인자; 빈 문자열이면 처리를 건너뜀.
 * @param alwaysExistChar - Character used for module scripts. / 모듈 스크립트에 사용되는 캐릭터.
 * @param options - Chat ID and execution target options. / 채팅 ID 및 실행 대상 옵션.
 * @returns The transformed text. / 변환된 텍스트.
 */
export async function applyEdittransRegex(
  text: string,
  charArg: simpleCharacterArgument | string,
  alwaysExistChar: TranslationCharacter,
  options: EdittransOptions = {},
): Promise<string> {
  if (charArg === "") return text;

  const scripts = await collectEdittransScripts(alwaysExistChar, options);
  const parsedScripts = parseEdittransScripts(scripts);
  const chatID = options.chatID ?? -1;

  let result = text;
  for (const pscript of parsedScripts) {
    result = applyEdittransScript(result, pscript, chatID);
  }

  return result;
}
