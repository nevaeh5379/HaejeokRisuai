import {
  describeBoundaryError,
  readBoundaryErrorCode,
  readBoundaryErrorStatus,
  toBoundaryError,
} from "@risuai/protocol/boundaries/error.ts";
import {
  captureCallerStackFrames,
  CAPTURED_ALERT_STACK_MARKER,
  hasStackFrames,
} from "../util/stackTrace";
import {
  redactNonFrameLines,
  redactUrlsInErrorMessageLine,
} from "../util/fetchDiagnostics";

export {
  describeBoundaryError,
  readBoundaryErrorCode,
  readBoundaryErrorStatus,
  toBoundaryError,
};

/**
 * Formatted error alert payload containing display text and optional stack trace.
 * 표시 텍스트와 선택적 스택 트레이스를 담은 포맷된 오류 알림 페이로드.
 */
export interface FormattedAlertError {
  text: string;
  stackTrace: string | undefined;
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
 * Extracts the display text and stack trace from an arbitrary alert error value.
 * 임의의 알림 오류 값에서 표시 텍스트와 스택 트레이스를 추출함.
 *
 * @param msg - Raw error value passed to `alert.error`. `alert.error`에 전달된 원본 오류 값.
 * @param omitAbove - Optional entry function to omit when capturing fallback stacks. 폴백 스택 수집 시 제외할 선택적 진입 함수.
 * @param skipInternalFrames - Internal frames to skip on non-V8 runtimes. 비-V8 런타임에서 건너뛸 내부 프레임 수.
 * @returns Trimmed text with optional stack trace. 선택적 스택 트레이스가 포함된 정리된 텍스트.
 */
export function resolveBoundaryAlertErrorText(
  msg: unknown,
  omitAbove: (...args: never[]) => unknown = resolveBoundaryAlertErrorText,
  skipInternalFrames = 3,
): FormattedAlertError {
  let stackTrace: string | undefined = undefined;
  let text: string;

  if (typeof msg === "string") {
    text = msg;
  } else {
    try {
      if (msg instanceof Error) {
        stackTrace = redactNonFrameLines(
          ensureStackTraceHasFrames(msg, omitAbove, skipInternalFrames),
        );
        text = redactUrlsInErrorMessageLine(msg.message);
      } else {
        text = JSON.stringify(msg);
      }
    } catch {
      text = String(msg);
    }
  }

  return { text: text.trim(), stackTrace };
}

/**
 * Creates an `alert.error` handler bound to a concrete UI display callback.
 * 구체 UI 표시 콜백에 바인딩된 `alert.error` 핸들러를 생성함.
 *
 * @param resolveSubmsg - Resolves an optional localized sub-message for the error text. 오류 텍스트의 선택적 지역화 하위 메시지를 해석함.
 * @param showError - Displays the formatted error alert. 포맷된 오류 알림을 표시함.
 * @returns Async error alert handler accepting arbitrary thrown values. 임의의 던져진 값을 받는 비동기 오류 알림 핸들러.
 */
export function createBoundaryAlertErrorHandler(
  resolveSubmsg: (text: string) => Promise<string>,
  showError: (payload: {
    text: string;
    submsg: string;
    stackTrace: string | undefined;
  }) => void,
): (msg: unknown) => Promise<void> {
  async function handleAlertError(msg: unknown): Promise<void> {
    console.error(msg);

    const { text, stackTrace } = resolveBoundaryAlertErrorText(
      msg,
      handleAlertError,
      4,
    );
    if (["{}"].includes(text)) return;

    const submsg = await resolveSubmsg(text);
    showError({ text, submsg, stackTrace });
  }
  return handleAlertError;
}

/**
 * Creates a callback wrapper that formats a thrown boundary error before invoking a handler.
 * 던져진 경계 오류를 포맷한 뒤 핸들러를 호출하는 콜백 래퍼를 생성함.
 *
 * @param handler - Callback receiving the concrete error message. 구체 오류 메시지를 받는 콜백.
 * @returns Boundary error handler accepting thrown values. 던져진 값을 받는 경계 오류 핸들러.
 */
export function createBoundaryErrorReporter(
  handler: (error: Error) => void,
): (error: unknown) => void {
  return (error: unknown) => {
    handler(toBoundaryError(error));
  };
}

/**
 * Wraps a chat message parse failure into a concrete `Error` preserving the stack trace.
 * 채팅 메시지 파싱 실패를 스택 트레이스를 유지한 구체 `Error`로 감쌈.
 *
 * @param error - Caught parse failure value. 잡힌 파싱 실패 값.
 * @returns Concrete `Error` ready for alert display. 알림 표시에 사용할 구체 `Error`.
 */
export function wrapChatParseError(error: unknown): Error {
  const detail = describeBoundaryError(error, String(error));
  const wrapped = new Error(`Error while parsing chat message: ${detail}`);
  if (error instanceof Error) {
    wrapped.stack = error.stack;
  }
  return wrapped;
}

/**
 * Logs a stale suggestion request failure when its signal is not aborted and it matches the active request.
 * 신호가 중단되지 않았고 활성 요청과 일치할 때 오래된 제안 요청 실패를 기록함.
 *
 * @param error - Caught rejection value. 잡힌 거부 값.
 * @param shouldLog - Whether the failure belongs to the active, non-aborted request. 실패가 활성화된 비중단 요청에 속하는지 여부.
 */
export function logBoundaryErrorIf(error: unknown, shouldLog: boolean): void {
  if (shouldLog) {
    console.error(error);
  }
}

/**
 * Schedules a retry or reports an error after catching a boundary rejection.
 * 경계 거부를 잡은 뒤 재시도를 예약하거나 오류를 보고함.
 *
 * @param caught - Caught rejection value. 잡힌 거부 값.
 * @param onReport - Callback invoked with the converted `Error`. 변환된 `Error`로 호출되는 콜백.
 */
export function reportIllustrationLoadError(
  caught: unknown,
  onReport: (error: Error) => void,
): void {
  onReport(toBoundaryError(caught, "Illustration load failed"));
}

/**
 * Formats an error thrown during a boundary operation into a readable string, keeping non-empty object `message` fields.
 * 경계 작업 중 던져진 오류를 읽기 쉬운 문자열로 포맷하며 비어 있지 않은 객체 `message` 필드를 유지함.
 *
 * @param error - Thrown boundary value. 던져진 경계 값.
 * @param fallback - Optional fallback message when no text can be extracted. 텍스트를 추출할 수 없을 때의 선택적 대체 메시지.
 * @returns Displayable error message. 표시 가능한 오류 메시지.
 */
export function formatBoundaryErrorMessage(
  error: unknown,
  fallback?: string,
): string {
  return describeBoundaryError(error, fallback ?? String(error));
}

/**
 * Converts a caught rejection into a concrete `Error` instance and forwards it to a handler.
 * 잡힌 거부를 구체 `Error` 인스턴스로 변환해 핸들러에 전달함.
 *
 * @param onError - Handler expecting a concrete `Error`. 구체 `Error`를 기대하는 핸들러.
 * @returns Rejection callback compatible with Promise `.catch`. Promise `.catch`와 호환되는 거부 콜백.
 */
export function toErrorCatchHandler(
  onError: (error: Error) => void,
): (error: unknown) => void {
  return (error: unknown) => {
    onError(toBoundaryError(error, String(error)));
  };
}

/**
 * Logs a boundary error to `console.error` with a prefix label.
 * 경계 오류를 접두 라벨과 함께 `console.error`에 기록함.
 *
 * @param label - Context label for the log line. 로그 줄의 컨텍스트 라벨.
 * @returns Rejection callback for `.catch`. `.catch`용 거부 콜백.
 */
export function createErrorLogger(label: string): (error: unknown) => void {
  return (error: unknown) => {
    console.error(label, error);
  };
}

/**
 * Logs a boundary warning to `console.warn` with a prefix label.
 * 경계 경고를 접두 라벨과 함께 `console.warn`에 기록함.
 *
 * @param label - Context label for the log line. 로그 줄의 컨텍스트 라벨.
 * @returns Rejection callback for `.catch`. `.catch`용 거부 콜백.
 */
export function createWarningLogger(label: string): (error: unknown) => void {
  return (error: unknown) => {
    console.warn(label, error);
  };
}

/**
 * Reports whether a boundary value is truthy and does not originate from a `Worker` target.
 * 경계 값이 참이고 `Worker` 대상에서 비롯되지 않았는지 반환함.
 *
 * @param error - Raw event error value. 원시 이벤트 오류 값.
 * @returns `true` when the error should be surfaced to the user. 사용자에게 표시해야 하면 `true`.
 */
export function isSurfaceableWindowError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === "object" && "target" in error) {
    return !(error.target instanceof Worker);
  }
  return true;
}
