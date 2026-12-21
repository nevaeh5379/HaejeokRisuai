import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { groupChat, loreBook } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
import type { LLMModel } from "../model/modellist";
import type { ChatExecutionTarget } from "../process/request/requestContracts";
import type {
  ActiveChatView,
  CBSRegisterArg,
  matcherArg,
  PresetState,
  SettingsState,
} from "./types";

export type CbsRoomInfo = {
  room: CharacterFields | character | undefined;
  chat: ActiveChatView | undefined;
  characterIndex: number;
  chatIndex: number;
};

/**
 * Shared context passed to every CBS function when it runs.
 * Wraps the callbacks from `CBSRegisterArg` and adds common helpers like
 * room/speaker lookup and random item picking.
 *
 * CBS 함수가 실행될 때 공통으로 받는 컨텍스트입니다.
 * `CBSRegisterArg`로 전달된 콜백들을 모아 두고, 방·화자 조회나
 * 무작위 항목 뽑기 같은 공용 기능을 제공합니다.
 */
export class CbsContext {
  private readonly host: CBSRegisterArg;

  /**
   * Creates a context backed by the given `CBSRegisterArg` callbacks.
   * 주어진 `CBSRegisterArg` 콜백을 사용하는 컨텍스트를 만듭니다.
   *
   * @param host - Host callbacks and environment flags. 외부 콜백과 실행 환경 플래그입니다.
   */
  constructor(host: CBSRegisterArg) {
    this.host = host;
  }

  get isTauri(): boolean {
    return this.host.isTauri;
  }

  get isNodeServer(): boolean {
    return this.host.isNodeServer;
  }

  get isMobile(): boolean {
    return this.host.isMobile;
  }

  get appVer(): string {
    return this.host.appVer;
  }

  /**
   * Returns the current app settings.
   * 현재 앱 설정을 반환합니다.
   *
   * @returns Current settings object. 현재 설정 객체입니다.
   */
  getSettings(): SettingsState {
    return this.host.getSettings();
  }

  /**
   * Returns the active preset settings.
   * 현재 선택된 프리셋 설정을 반환합니다.
   *
   * @returns Active preset settings. 현재 프리셋 설정입니다.
   */
  getPresetSettings(): PresetState {
    return this.host.getPresetSettings();
  }

  /**
   * Returns the list of loaded characters and group chats.
   * 불러온 캐릭터와 그룹 채팅 목록을 반환합니다.
   *
   * @returns Array of characters or group chats. 캐릭터 또는 그룹 채팅 배열입니다.
   */
  getCharacters(): (CharacterFields | character | groupChat)[] {
    return this.host.getCharacters();
  }

  /**
   * Returns the user's display name for `target`.
   * `target`에 해당하는 사용자 표시 이름을 반환합니다.
   *
   * @param target - Optional chat target. 선택적 채팅 대상입니다.
   * @returns User display name. 사용자 표시 이름입니다.
   */
  getUserName(target?: ChatExecutionTarget): string {
    return this.host.getUserName(target);
  }

  /**
   * Returns the user's persona prompt text for `target`.
   * `target`에 해당하는 페르소나 프롬프트 텍스트를 반환합니다.
   *
   * @param target - Optional chat target. 선택적 채팅 대상입니다.
   * @returns Persona prompt text. 페르소나 프롬프트 텍스트입니다.
   */
  getPersonaPrompt(target?: ChatExecutionTarget): string {
    return this.host.getPersonaPrompt(target);
  }

  /**
   * Parses nested CBS expressions inside `text`.
   * `text` 안에 들어 있는 중첩 CBS 문법을 파싱합니다.
   *
   * @param text - Text that may contain CBS expressions. CBS 문법이 들어 있을 수 있는 문자열입니다.
   * @param arg - Parser options and context. 파서 옵션과 상태 정보입니다.
   * @returns Parsed text. 파싱된 결과 문자열입니다.
   */
  risuChatParser(text: string, arg: matcherArg): string {
    return this.host.risuChatParser(text, arg);
  }

  /**
   * Converts a JS array into a CBS array string.
   * JS 배열을 CBS 배열 문자열로 변환합니다.
   *
   * @param arr - Array to serialize. 문자열로 바꿀 배열입니다.
   * @returns Serialized CBS array string. 직렬화된 CBS 배열 문자열입니다.
   */
  makeArray(arr: JsonValue[]): string {
    return this.host.makeArray(arr);
  }

  /**
   * Deep-copies `obj` without mutating the original.
   * 원본을 건드리지 않고 `obj`를 깊은 복사합니다.
   *
   * @param obj - Value to copy. 복사할 값입니다.
   * @returns Deep copy of `obj`. 깊은 복사된 값입니다.
   */
  safeStructuredClone<T>(obj: T): T {
    return this.host.safeStructuredClone(obj);
  }

  /**
   * Parses a CBS array string into a JS array.
   * CBS 배열 문자열을 JS 배열로 파싱합니다.
   *
   * @param str - CBS array string. CBS 배열 문자열입니다.
   * @returns Parsed array (empty array if invalid). 파싱된 배열이며 형식이 잘못되면 빈 배열입니다.
   */
  parseArray(str: string): JsonValue[] {
    return this.host.parseArray(str);
  }

  /**
   * Parses a CBS dictionary string into a JS object.
   * CBS 딕셔너리 문자열을 JS 객체로 파싱합니다.
   *
   * @param str - CBS dictionary string. CBS 딕셔너리 문자열입니다.
   * @returns Parsed object (empty object if invalid). 파싱된 객체이며 형식이 잘못되면 빈 객체입니다.
   */
  parseDict(str: string): JsonObject {
    return this.host.parseDict(str);
  }

  /**
   * Reads a chat variable by `key`.
   * `key`에 해당하는 채팅 변수 값을 읽습니다.
   *
   * @param key - Variable name. 변수 이름입니다.
   * @param target - Optional chat target. 선택적 채팅 대상입니다.
   * @returns Variable value as a string. 문자열로 된 변수 값입니다.
   */
  getChatVar(key: string, target?: ChatExecutionTarget): string {
    return this.host.getChatVar(key, target);
  }

  /**
   * Saves a chat variable value for `key`.
   * `key`에 해당하는 채팅 변수 값을 저장합니다.
   *
   * @param key - Variable name. 변수 이름입니다.
   * @param value - Value to store. 저장할 값입니다.
   * @param target - Optional chat target. 선택적 채팅 대상입니다.
   */
  setChatVar(key: string, value: string, target?: ChatExecutionTarget): void {
    this.host.setChatVar(key, value, target);
  }

  /**
   * Reads a global chat variable by `key`.
   * `key`에 해당하는 전역 채팅 변수 값을 읽습니다.
   *
   * @param key - Global variable name. 전역 변수 이름입니다.
   * @param target - Optional chat target. 선택적 채팅 대상입니다.
   * @returns Global variable value as a string. 문자열로 된 전역 변수 값입니다.
   */
  getGlobalChatVar(key: string, target?: ChatExecutionTarget): string {
    return this.host.getGlobalChatVar(key, target);
  }

  /**
   * Calculates a numeric math expression string.
   * 숫자 수식 문자열을 계산합니다.
   *
   * @param str - Math expression string. 계산할 수식 문자열입니다.
   * @returns Calculated number. 계산된 숫자 결과입니다.
   */
  calcString(str: string): number {
    return this.host.calcString(str);
  }

  /**
   * Formats a date or Unix timestamp with `format`.
   * `format` 형식에 맞춰 날짜나 유닉스 타임스탬프를 문자열로 바꿉니다.
   *
   * @param format - Date/time format pattern. 날짜·시간 형식 문자열입니다.
   * @param timestamp - Optional Unix timestamp in seconds. 선택적 초 단위 유닉스 타임스탬프입니다.
   * @returns Formatted date/time string. 형식이 적용된 날짜·시간 문자열입니다.
   */
  dateTimeFormat(format: string, timestamp?: number): string {
    return this.host.dateTimeFormat(format, timestamp);
  }

  /**
   * Returns active modules for `character`.
   * `character`에 켜져 있는 모듈 목록을 반환합니다.
   *
   * @param character - Optional character or group chat. 선택적 캐릭터 또는 그룹 채팅입니다.
   * @returns List of active modules. 활성화된 모듈 목록입니다.
   */
  getModules(
    character?: CharacterFields | character | groupChat,
  ): RisuModule[] {
    return this.host.getModules(character);
  }

  /**
   * Returns module lorebooks for the given character and chat.
   * 지정한 캐릭터와 채팅에 적용되는 모듈 로어북 목록을 반환합니다.
   *
   * @param character - Optional character or group chat. 선택적 캐릭터 또는 그룹 채팅입니다.
   * @param overrideIds - Optional list of module IDs to use instead. 대신 사용할 선택적 모듈 ID 목록입니다.
   * @param chat - Optional chat object. 선택적 채팅 객체입니다.
   * @returns List of lorebook entries. 로어북 항목 목록입니다.
   */
  getModuleLorebooks(
    character?: CharacterFields | character | groupChat,
    overrideIds?: string[],
    chat?: ChatFields | ActiveChatView,
  ): loreBook[] {
    return this.host.getModuleLorebooks(character, overrideIds, chat);
  }

  /**
   * Returns a repeatable random number in `[0, 1)` from `seed` and `hash`.
   * `seed`와 `hash`를 바탕으로 매번 같은 결과가 나오는 `[0, 1)` 범위의 난수를 반환합니다.
   *
   * @param seed - Numeric seed. 숫자 시드입니다.
   * @param hash - Hash string used as salt. 솔트로 쓰는 해시 문자열입니다.
   * @returns Number in `[0, 1)`. `[0, 1)` 범위의 숫자입니다.
   */
  pickHashRand(seed: number, hash: string): number {
    return this.host.pickHashRand(seed, hash);
  }

  /**
   * Returns the index of the currently selected character.
   * 현재 선택된 캐릭터의 인덱스를 반환합니다.
   *
   * @returns Selected character index. 선택된 캐릭터 인덱스입니다.
   */
  getSelectedCharID(): number {
    return this.host.getSelectedCharID();
  }

  /**
   * Looks up model info by model ID.
   * 모델 ID로 모델 정보를 찾습니다.
   *
   * @param model - Model identifier. 모델 식별자입니다.
   * @returns Matching model info object. 해당하는 모델 정보 객체입니다.
   */
  getModelInfo(model: string): LLMModel {
    return this.host.getModelInfo(model);
  }

  /**
   * Calls an internal host function with raw CBS arguments.
   * CBS 인자를 그대로 넘겨 내부 함수를 호출합니다.
   *
   * @param args - Argument list from CBS. CBS에서 넘어온 인자 목록입니다.
   * @returns String result from the internal function. 내부 함수가 돌려준 문자열 결과입니다.
   */
  callInternalFunction(args: string[]): string {
    return this.host.callInternalFunction(args);
  }

  /**
   * Extracts room character and index info from `matcherArg`.
   * `matcherArg`에서 현재 방의 캐릭터와 인덱스 정보를 꺼냅니다.
   *
   * @param matcherArg - Current parser state and character info. 현재 파서 상태와 캐릭터 정보입니다.
   * @returns Room info object. 방 정보 객체입니다.
   */
  getRoom(matcherArg: matcherArg): CbsRoomInfo {
    const fallbackChar = this.host.getCharacters().at(0);
    let room: CharacterFields | character | undefined;
    const chara = matcherArg.chara;
    if (chara && typeof chara !== "string") {
      room = chara;
    } else if (fallbackChar && fallbackChar.type !== "group") {
      room = fallbackChar;
    }
    const chat = this.host.getActiveChat(matcherArg.chatTarget);
    return {
      room,
      chat,
      characterIndex: this.host.getSelectedCharID(),
      chatIndex: chat?.position ?? -1,
    };
  }

  /**
   * Returns the current speaker character object from `matcherArg`, if present.
   * `matcherArg`에 캐릭터 객체가 있으면 현재 화자 캐릭터를 반환합니다.
   *
   * @param matcherArg - Current parser state and character info. 현재 파서 상태와 캐릭터 정보입니다.
   * @returns Speaker character object, or `undefined`. 화자 캐릭터 객체이며 없으면 `undefined`입니다.
   */
  getSpeaker(
    matcherArg: matcherArg,
  ): CharacterFields | character | undefined {
    if (matcherArg.chara && typeof matcherArg.chara !== "string") {
      return matcherArg.chara;
    }
    return this.getRoom(matcherArg).room;
  }

  /**
   * Picks one item from `random`/`pick` arguments using a `[0, 1)` number `rand`.
   * `[0, 1)` 범위의 숫자 `rand`를 사용해 `random`/`pick` 인자 목록에서 항목 하나를 뽑습니다.
   *
   * @param matcherArg - Current parser state (uses `tokenizeAccurate`). 현재 파서 상태입니다(`tokenizeAccurate` 확인).
   * @param args - Candidate values or a single array/delimited string. 후보 값 목록 또는 배열·구분자 문자열 1개입니다.
   * @param rand - Random number in `[0, 1)`. `[0, 1)` 범위의 난수입니다.
   * @returns Selected item as a string. 선택된 항목의 문자열입니다.
   */
  pickRandomItem(matcherArg: matcherArg, args: string[], rand: number): string {
    if (args.length === 0) return rand.toString();

    let arr: JsonValue[];
    if (args.length === 1) {
      if (args[0].startsWith("[") && args[0].endsWith("]")) {
        arr = this.parseArray(args[0]);
      } else {
        arr = args[0].replace(/\\,/g, "§X").split(/[:,]/g);
      }
    } else {
      arr = args;
    }

    const index = matcherArg.tokenizeAccurate
      ? 0
      : Math.floor(rand * arr.length);
    const element = arr[index];
    return typeof element === "string"
      ? element.replace(/§X/g, ",")
      : JSON.stringify(element);
  }
}
