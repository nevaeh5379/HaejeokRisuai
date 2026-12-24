import { calcString } from "../calc";
import { substituteCalcVarsWithReader } from "../calcVars";
import { getDefaultCbsRegistry } from "../register";
import type { CbsRegistry } from "../registry";
import type { CbsChatTarget } from "../types";
import { createCbsMatcher } from "./cbsMatcher";
import {
  createDefaultCbsHost,
  type CbsContextOverrides,
  type CbsHostOptions,
  type CbsRuntimeHost,
} from "./host";
import {
  hasAnyContextOverride,
  hasCbsMarkup,
  runRisuChatSession,
  type CbsParserRuntime,
  type RisuChatParserArg,
} from "./risuChatParser";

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

/**
 * Assigns an override field only when a defined value was supplied.
 * 정의된 값이 제공된 경우에만 재정의 필드를 할당함.
 *
 * @param overrides - Override object being populated. 채울 재정의 객체.
 * @param key - Override field name. 재정의 필드 이름.
 * @param value - Candidate value; `undefined` values are skipped. 후보 값이며 `undefined`는 건너뜀.
 */
function setOverride<K extends keyof CbsContextOverrides>(
  overrides: CbsContextOverrides,
  key: K,
  value: CbsContextOverrides[K] | undefined,
): void {
  if (value !== undefined) overrides[key] = value;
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
      return runRisuChatSession(runtime, da, arg);
    }
    const overrides: CbsContextOverrides = {};
    setOverride(overrides, "db", arg.db);
    setOverride(overrides, "presetSettings", arg.presetSettings);
    setOverride(overrides, "chara", arg.chara);
    setOverride(overrides, "chat", arg.chat);
    setOverride(overrides, "messages", arg.messages);
    setOverride(overrides, "userName", arg.userName);
    setOverride(overrides, "personaPrompt", arg.personaPrompt);
    setOverride(overrides, "modules", arg.modules);
    setOverride(overrides, "moduleLorebooks", arg.moduleLorebooks);
    return host.withOverrides(overrides, () =>
      runRisuChatSession(runtime, da, arg),
    );
  };

  const matcherRuntime = createCbsMatcher(
    host,
    (text, nestedArg) => parse(text, nestedArg),
    registry,
  );
  const runtime: CbsParserRuntime = { host, matcherRuntime };

  const substituteCalcVars = (
    expression: string,
    target?: CbsChatTarget,
    readChatVar?: (name: string) => string,
  ): string =>
    substituteCalcVarsWithReader(expression, {
      getChatVar: readChatVar ?? ((name) => host.getChatVar(name, target)),
      getGlobalChatVar: (name) => host.getGlobalChatVar(name, target),
    });

  return {
    parse,
    evaluateCalc: (expression, target) =>
      calcString(substituteCalcVars(expression, target)),
    substituteCalcVars,
    host,
    registry,
  };
}
