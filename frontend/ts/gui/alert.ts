import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { get, writable } from "svelte/store";
import * as m from "src/paraglide/messages";
import { z } from "zod";
import { isCapacitor, isTauri, isNodeServer } from "src/ts/core/platform";
import { CAPTURED_ALERT_STACK_MARKER } from "../util/sourcemap";
import type { MessageGenerationInfo } from "@risuai/protocol/domain/database.ts";

import { alertStore as alertStoreImported } from "../core/stores.svelte";

export interface alertData {
  type:
    | "error"
    | "normal"
    | "none"
    | "ask"
    | "wait"
    | "selectChar"
    | "input"
    | "toast"
    | "wait2"
    | "markdown"
    | "select"
    | "tos"
    | "risu-tos"
    | "cardexport"
    | "requestdata"
    | "addchar"
    | "hypaV2"
    | "selectModule"
    | "chatOptions"
    | "pukmakkurit"
    | "branches"
    | "progress"
    | "pluginconfirm"
    | "requestlogs";
  msg: string;
  submsg?: string;
  datalist?: [string, string][];
  stackTrace?: string;
  defaultValue?: string;
  mascot?: "help" | "backup";
  progressSteps?: string[];
  progressStep?: number;
  progressStepRatio?: number;
  progressBars?: Array<{
    label: string;
    progress: number;
    detail?: string;
  }>;
}

type AlertGenerationInfoStoreData = {
  genInfo: MessageGenerationInfo;
  idx: number;
};
export const alertGenerationInfoStore =
  writable<AlertGenerationInfoStoreData | null>(null);
export const alertStore = {
  set: (d: alertData) => {
    alertStoreImported.set(d);
  },
};

/** Show an alert without waiting for it to be dismissed. */
function show(d: alertData) {
  alertStoreImported.set(d);
}

/** Show an alert, wait until it is dismissed, then read the raw response. */
async function ask(d: alertData): Promise<string> {
  show(d);
  await alert.waitUntilClosed();
  return get(alertStoreImported).msg;
}

/** Zod schema validating the card export dialog response. 카드 내보내기 대화상자 응답을 검증하는 Zod 스키마. */
const cardExportResponseSchema = z.object({
  type: z.string(),
  type2: z.string(),
});

const V8_FRAME_LINE_PATTERN = /^[ \t]*at[ \t]+\S/;
const TRAILING_LINE_COL_PATTERN = /:\d+(?::\d+)?[ \t]*$/;

/**
 * Checks whether a single stack line represents a V8 or Firefox/Safari stack frame.
 * 단일 스택 줄이 V8 또는 Firefox/Safari 스택 프레임인지 확인함.
 *
 * @param line - One line from an error stack trace. 오류 스택 트레이스의 한 줄.
 * @returns `true` if the line is a stack frame. 스택 프레임 줄이면 `true`.
 */
function isStackFrameLine(line: string): boolean {
  if (V8_FRAME_LINE_PATTERN.test(line)) return true;
  const atIndex = line.indexOf("@");
  if (atIndex < 0) return false;
  // Reject URLs containing credentials like `https://user@host:8080` inside error messages.
  if (line.slice(0, atIndex).includes("://")) return false;
  const location = line.slice(atIndex + 1);
  return location.length > 0 && TRAILING_LINE_COL_PATTERN.test(location);
}

/**
 * Checks whether a stack trace string contains at least one stack frame line.
 * 스택 트레이스 문자열에 스택 프레임 줄이 하나 이상 포함되어 있는지 확인함.
 *
 * @param stack - Raw stack trace string. 원본 스택 트레이스 문자열.
 * @returns `true` if at least one stack frame line exists. 스택 프레임 줄이 하나 이상 있으면 `true`.
 */
function hasStackFrames(stack: string): boolean {
  return stack.split("\n").some(isStackFrameLine);
}

/**
 * Captures caller frames using V8's `Error.captureStackTrace` when available
 * (resilient to minification) or positional frame skipping as a fallback.
 * 가능하면 난독화에 안전한 V8 `Error.captureStackTrace`를 사용하고,
 * 그렇지 않으면 위치 기반 프레임 건너뛰기로 호출자 스택 프레임을 수집함.
 *
 * @param omitAbove - Entry function above which frames should be omitted in V8. V8에서 그 위 프레임을 제외할 진입 함수.
 * @param skipInternalFrames - Fixed number of internal helper frames to drop when `Error.captureStackTrace` is unavailable. `Error.captureStackTrace`가 없을 때 제거할 내부 헬퍼 프레임 수.
 * @returns Caller stack frame lines, or an empty array if unavailable. 호출자 스택 프레임 줄 배열, 없으면 빈 배열.
 */
function captureCallerStackFrames(
  omitAbove: (...args: never[]) => unknown,
  skipInternalFrames: number,
): string[] {
  if (typeof Error.captureStackTrace === "function") {
    const holder: { stack?: string } = {};
    Error.captureStackTrace(holder, omitAbove);
    if (!holder.stack) return [];
    return holder.stack
      .split("\n")
      .filter((line) => isStackFrameLine(line));
  }

  const captured = new Error().stack;
  if (!captured) return [];
  const frameLines = captured
    .split("\n")
    .filter((line) => isStackFrameLine(line));
  return frameLines.slice(skipInternalFrames);
}

/**
 * Ensures an Error stack trace includes caller frames when the runtime omitted them
 * (for example, Chromium/WebView `TypeError: Failed to fetch`).
 * 런타임이 스택 프레임을 생략한 경우(예: Chromium/WebView의 `TypeError: Failed to fetch`)
 * 호출 지점 스택 프레임을 덧붙여 스택 트레이스를 보강함.
 *
 * @param error - Error instance being reported. 보고할 Error 인스턴스.
 * @param omitAbove - Entry function to omit from V8 captured stacks. V8 캡처 스택에서 제외할 진입 함수.
 * @param skipInternalFrames - Internal frames to skip in non-V8 engines. 비-V8 엔진에서 건너뛸 내부 프레임 수.
 * @returns Stack trace with caller frames attached when originally frameless. 원래 프레임이 없으면 호출자 프레임이 덧붙은 스택 트레이스.
 */
function ensureStackTraceHasFrames(
  error: Error,
  omitAbove: (...args: never[]) => unknown,
  skipInternalFrames: number,
): string {
  if (error.stack && hasStackFrames(error.stack)) {
    return error.stack;
  }

  const rawStack = error.stack?.trim() || `${error.name}: ${error.message}`;
  const callerFrames = captureCallerStackFrames(omitAbove, skipInternalFrames);
  if (callerFrames.length === 0) return rawStack;
  return `${rawStack}\n${CAPTURED_ALERT_STACK_MARKER}\n${callerFrames.join("\n")}`;
}

/**
 * Selects the localized network failure sub message for the given runtime flags.
 * 주어진 런타임 플래그에 맞는 지역화된 네트워크 실패 하위 메시지를 선택함.
 *
 * @param env - Platform and fetch transport flags. 플랫폼 및 페치 전송 플래그.
 * @returns Localized network error sub message. 지역화된 네트워크 오류 하위 메시지.
 */
export function selectNetworkFetchSubmsg(env: {
  isTauri: boolean;
  isCapacitor: boolean;
  isNodeServer: boolean;
  usePlainFetch: boolean;
}): string {
  if (!env.isTauri && !env.isCapacitor && !env.isNodeServer) {
    return m.errors_networkFetchWeb();
  }
  if (env.usePlainFetch) return m.errors_networkFetchPlain();
  return m.errors_networkFetch();
}

/**
 * Extracts the display text and stack trace from an arbitrary alert error.
 * 임의의 알림 오류에서 표시 텍스트와 스택 트레이스를 추출함.
 *
 * @param msg - Raw error value passed to `alert.error`. `alert.error`에 전달된 원본 오류 값.
 * @param omitAbove - Optional entry function to omit when capturing fallback stacks. 폴백 스택 수집 시 제외할 선택적 진입 함수.
 * @param skipInternalFrames - Internal frames to skip on non-V8 runtimes. 비-V8 런타임에서 건너뛸 내부 프레임 수.
 * @returns Trimmed text with optional stack trace. 선택적 스택 트레이스가 포함된 정리된 텍스트.
 */
export function resolveErrorText(
  msg: unknown,
  omitAbove: (...args: never[]) => unknown = resolveErrorText,
  skipInternalFrames = 3,
): {
  text: string;
  stackTrace: string | undefined;
} {
  let stackTrace: string | undefined = undefined;
  let text: string;

  if (typeof msg === "string") {
    text = msg;
  } else {
    try {
      if (msg instanceof Error) {
        stackTrace = ensureStackTraceHasFrames(
          msg,
          omitAbove,
          skipInternalFrames,
        );
        text = msg.message;
      } else {
        text = String(JSON.stringify(msg));
      }
    } catch {
      text = `${msg}`;
    }
  }

  return { text: text.trim(), stackTrace };
}

/**
 * Resolves the localized sub message for known network failure texts.
 * 알려진 네트워크 실패 텍스트에 대한 지역화된 하위 메시지를 반환함.
 *
 * @param text - Trimmed error text. 정리된 오류 텍스트.
 * @returns Localized sub message, empty for other errors. 지역화된 하위 메시지, 다른 오류이면 빈 문자열.
 */
export async function resolveErrorSubmsg(text: string): Promise<string> {
  const isNetworkError =
    text.includes("Failed to fetch") ||
    text.includes("NetworkError when attempting to fetch resource.");
  if (!isNetworkError) return "";

  let usePlainFetch = false;
  try {
    const sql = await getSqlStorage();
    usePlainFetch = (await sql.setting.get("usePlainFetch")) ?? false;
  } catch {
    // Fall back to the standard network error message.
  }

  return selectNetworkFetchSubmsg({
    isTauri,
    isCapacitor,
    isNodeServer,
    usePlainFetch,
  });
}

/** Show a TOS dialog once per acceptance key and remember the answer. */
async function askTos(type: "tos" | "risu-tos", acceptanceKey: string) {
  if (localStorage.getItem(acceptanceKey) === "true") return true;

  const accepted = (await ask({ type, msg: type })) === "yes";
  if (accepted) localStorage.setItem(acceptanceKey, "true");

  return accepted;
}

/**
 * Namespaced alert API. This object holds the real implementations; the flat
 * `alertXxx` exports at the bottom of this file are deprecated references kept
 * only for backward compatibility.
 *
 * New code should use `alert.error()`, `alert.normal()`, `alert.confirm()`, ...
 */
export const alert = {
  /** Wait until the currently shown alert is dismissed. */
  waitUntilClosed(): Promise<void> {
    if (get(alertStoreImported).type === "none") {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let settled = false;
      let unsubscribe: (() => void) | null = null;
      unsubscribe = alertStoreImported.subscribe((value) => {
        if (settled || value.type !== "none") return;
        settled = true;
        if (unsubscribe) {
          unsubscribe();
        } else {
          queueMicrotask(() => {
            unsubscribe?.();
          });
        }
        resolve();
      });
    });
  },

  /** True while a blocking (user interaction required) alert is shown. */
  isActive() {
    const type = get(alertStoreImported).type;
    return (
      type !== "none" &&
      type !== "toast" &&
      type !== "wait" &&
      type !== "progress"
    );
  },

  /** Show a plain (non error) alert message. */
  normal(msg: string) {
    show({ type: "normal", msg });
  },

  /** Show a plain alert message and wait until it is dismissed. */
  async normalWait(msg: string) {
    await ask({ type: "normal", msg });
  },

  /** Show a blocking "please wait" alert and wait until it is dismissed. */
  async errorWait(msg: string) {
    await ask({ type: "wait2", msg });
  },

  /** Show a transient toast message. */
  toast(msg: string) {
    show({ type: "toast", msg });
  },

  /** Show a non blocking "wait" message. */
  wait(msg: string) {
    show({ type: "wait", msg });
  },

  /** Close the currently shown alert. */
  clear() {
    show({ type: "none", msg: "" });
  },

  /** Show the HypaMemory V2 dialog. */
  hypaV2() {
    show({ type: "hypaV2", msg: "" });
  },

  /** Show the request logs dialog. */
  requestLogs() {
    show({ type: "requestlogs", msg: "" });
  },

  /** Ask a yes/no question. */
  async confirm(msg: string) {
    return (await ask({ type: "ask", msg })) === "yes";
  },

  /** Ask a plugin permission question. */
  async pluginConfirm(msg: string) {
    return (await ask({ type: "pluginconfirm", msg })) === "yes";
  },

  /** Ask the user to pick a character and return its id. */
  selectChar() {
    return ask({ type: "selectChar", msg: "" });
  },

  /** Show the module select dialog and return the selected module id. */
  moduleSelect() {
    return ask({ type: "selectModule", msg: "" });
  },

  /** Ask for a new character name and return it. */
  addCharacter() {
    return ask({ type: "addchar", msg: m.addCharacter() });
  },

  /** Show the chat options dialog and return the selected option index. */
  async chatOptions() {
    return parseInt(
      await ask({ type: "chatOptions", msg: m.chatOptions() }),
    );
  },

  /** Show an error alert. Accepts an Error and keeps its stack trace. */
  async error(msg: unknown) {
    console.error(msg);

    const { text, stackTrace } = resolveErrorText(msg, alert.error, 4);
    if (["{}"].includes(text)) return;

    const submsg = await resolveErrorSubmsg(text);
    show({
      type: "error",
      msg: text,
      submsg: submsg,
      stackTrace: stackTrace,
    });
  },

  /** Show a progress alert. */
  progress(
    msg: string,
    progress: number | string,
    mascot?: "backup",
    stepState?: {
      steps: string[];
      currentStep: number;
      currentStepRatio?: number;
      bars?: Array<{
        label: string;
        progress: number;
        detail?: string;
      }>;
    },
  ) {
    const percentStr =
      typeof progress === "number"
        ? Math.min(100, Math.max(0, progress)).toFixed(1)
        : progress;
    show({
      type: "progress",
      msg: msg,
      submsg: percentStr,
      mascot,
      progressSteps: stepState?.steps,
      progressStep: stepState?.currentStep,
      progressStepRatio: stepState?.currentStepRatio,
      progressBars: stepState?.bars?.map((bar) => ({
        label: bar.label,
        progress: Math.min(100, Math.max(0, bar.progress)),
        detail: bar.detail,
      })),
    });
  },

  /** Show the request data dialog for a generation. */
  requestData(info: AlertGenerationInfoStoreData) {
    alertGenerationInfoStore.set(info);
    show({
      type: "requestdata",
      msg: info.genInfo.generationId ?? "none",
    });
  },

  /** Show a markdown alert. */
  md(msg: string, mascot?: "help") {
    show({ type: "markdown", msg, mascot });
  },

  /** Show a select list and return the selected value. */
  select(msgs: string[], display?: string) {
    return ask({
      type: "select",
      msg:
        display !== undefined
          ? `__DISPLAY__${display}||${msgs.join("||")}`
          : msgs.join("||"),
    });
  },

  /** Ask for a text input and return it. */
  input(msg: string, datalist?: [string, string][], defaultValue?: string) {
    return ask({
      type: "input",
      msg,
      datalist: datalist ?? [],
      defaultValue: defaultValue ?? "",
    });
  },

  /** Show the card export dialog and return the chosen export options. */
  async cardExport(type: string = "") {
    const response = await ask({ type: "cardexport", msg: "", submsg: type });
    return cardExportResponseSchema.parse(JSON.parse(response));
  },

  /** Show the Haejeok TOS dialog and return whether it was accepted. */
  tos: () => askTos("tos", "haejeok_tos_2026_08_23"),

  /** Show the Risu service TOS dialog and return whether it was accepted. */
  risuServiceTos: () => askTos("risu-tos", "risu_service_tos_2026_08_23"),
};

/**
 * Backward compatible references.
 *
 * Every `alertXxx` helper below is only a reference to its `alert.xxx`
 * implementation. They are kept so existing call sites keep working, but new
 * code must use the `alert` namespace.
 */

/** @deprecated Use `alert.waitUntilClosed()` instead. */
export const waitAlert = alert.waitUntilClosed;
/** @deprecated Use `alert.isActive()` instead. */
export const doingAlert = alert.isActive;
/** @deprecated Use `alert.error(msg)` instead. */
export const alertError = alert.error;
/** @deprecated Use `alert.normal(msg)` instead. */
export const alertNormal = alert.normal;
/** @deprecated Use `alert.normalWait(msg)` instead. */
export const alertNormalWait = alert.normalWait;
/** @deprecated Use `alert.errorWait(msg)` instead. */
export const alertErrorWait = alert.errorWait;
/** @deprecated Use `alert.addCharacter()` instead. */
export const alertAddCharacter = alert.addCharacter;
/** @deprecated Use `alert.chatOptions()` instead. */
export const alertChatOptions = alert.chatOptions;
/** @deprecated Use `alert.select(msgs, display)` instead. */
export const alertSelect = alert.select;
/** @deprecated Use `alert.md(msg, mascot)` instead. */
export const alertMd = alert.md;
/** @deprecated Use `alert.toast(msg)` instead. */
export const alertToast = alert.toast;
/** @deprecated Use `alert.wait(msg)` instead. */
export const alertWait = alert.wait;
/** @deprecated Use `alert.progress(...)` instead. */
export const alertProgress = alert.progress;
/** @deprecated Use `alert.clear()` instead. */
export const alertClear = alert.clear;
/** @deprecated Use `alert.selectChar()` instead. */
export const alertSelectChar = alert.selectChar;
/** @deprecated Use `alert.confirm(msg)` instead. */
export const alertConfirm = alert.confirm;
/** @deprecated Use `alert.pluginConfirm(msg)` instead. */
export const alertPluginConfirm = alert.pluginConfirm;
/** @deprecated Use `alert.cardExport(type)` instead. */
export const alertCardExport = alert.cardExport;
/** @deprecated Use `alert.tos()` instead. */
export const alertTOS = alert.tos;
/** @deprecated Use `alert.risuServiceTos()` instead. */
export const alertRisuServiceTOS = alert.risuServiceTos;
/** @deprecated Use `alert.input(msg, datalist, defaultValue)` instead. */
export const alertInput = alert.input;
/** @deprecated Use `alert.moduleSelect()` instead. */
export const alertModuleSelect = alert.moduleSelect;
/** @deprecated Use `alert.requestData(info)` instead. */
export const alertRequestData = alert.requestData;
/** @deprecated Use `alert.hypaV2()` instead. */
export const showHypaV2Alert = alert.hypaV2;
/** @deprecated Use `alert.requestLogs()` instead. */
export const alertRequestLogs = alert.requestLogs;
