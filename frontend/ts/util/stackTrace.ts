import {
  captureV8StackTrace,
  hasV8CaptureStackTrace,
} from "../boundaries/runtime";

type OmitAboveFn = Parameters<typeof captureV8StackTrace>[1];

/**
 * Marker line separating a frameless error from caller frames captured at `alert.error`.
 * 프레임 없는 오류와 `alert.error`에서 수집한 호출자 프레임을 구분하는 마커 줄.
 */
export const CAPTURED_ALERT_STACK_MARKER = "[Captured at alert.error]";

/**
 * Marker prefix separating a frameless fetch error from caller frames captured at `fetch()`.
 * 프레임 없는 페치 오류와 `fetch()`에서 수집한 호출자 프레임을 구분하는 마커 접두사.
 */
export const CAPTURED_FETCH_STACK_MARKER = "[Captured at fetch]";

const V8_FRAME_LINE_PATTERN = /^[ \t]*at[ \t]+\S/;
const TRAILING_LINE_COL_PATTERN = /:\d+(?::\d+)?[ \t]*$/;

/**
 * Checks whether a stack line is a supplemental captured-stack marker
 * inserted by `alert.error` or the `fetch()` diagnostics wrapper.
 * 스택 줄이 `alert.error` 또는 `fetch()` 진단 래퍼가 삽입한 보충 스택 마커인지 확인함.
 *
 * @param line - One line from a stack trace. 스택 트레이스의 한 줄.
 * @returns `true` if the line is a supplemental capture marker. 보충 캡처 마커 줄이면 `true`.
 */
export function isCapturedStackMarkerLine(line: string): boolean {
  const trimmed = line.trim();
  return (
    trimmed === CAPTURED_ALERT_STACK_MARKER ||
    trimmed === CAPTURED_FETCH_STACK_MARKER ||
    trimmed.startsWith(`${CAPTURED_FETCH_STACK_MARKER} `)
  );
}

/**
 * Checks whether a single stack line represents a V8 or Firefox/Safari stack frame.
 * 단일 스택 줄이 V8 또는 Firefox/Safari 스택 프레임인지 확인함.
 *
 * @param line - One line from an error stack trace. 오류 스택 트레이스의 한 줄.
 * @returns `true` if the line is a stack frame. 스택 프레임 줄이면 `true`.
 */
export function isStackFrameLine(line: string): boolean {
  if (V8_FRAME_LINE_PATTERN.test(line)) return true;
  const atIndex = line.indexOf("@");
  if (atIndex < 0) return false;
  // Reject URLs containing credentials like `https://user@host:8080` inside error messages.
  // 오류 메시지 안에 포함된 `https://user@host:8080` 같은 자격증명 URL은 제외함.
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
export function hasStackFrames(stack: string): boolean {
  return stack.split("\n").some(isStackFrameLine);
}

/**
 * Creates a lazy caller-stack reader using V8's `Error.captureStackTrace` when available
 * so successful calls avoid formatting stack strings on the hot path.
 * 가능하면 V8 `Error.captureStackTrace`를 사용해 지연 호출자 스택 리더를 생성하여
 * 성공 경로에서 스택 문자열 포맷팅 비용을 피함.
 *
 * @param omitAbove - Entry function above which frames should be omitted in V8. V8에서 그 위 프레임을 제외할 진입 함수.
 * @param skipInternalFrames - Fixed number of internal helper frames to drop when `Error.captureStackTrace` is unavailable. `Error.captureStackTrace`가 없을 때 제거할 내부 헬퍼 프레임 수.
 * @returns Lazy reader returning caller stack frame lines. 호출자 스택 프레임 줄 배열을 반환하는 지연 리더.
 */
export function createLazyCallerStackCapture(
  omitAbove: OmitAboveFn,
  skipInternalFrames: number,
): () => string[] {
  if (hasV8CaptureStackTrace()) {
    const holder: { stack?: string } = {};
    captureV8StackTrace(holder, omitAbove);
    return () => {
      if (!holder.stack) return [];
      return holder.stack.split("\n").filter((line) => isStackFrameLine(line));
    };
  }

  const capturedError = new Error();
  return () => {
    const captured = capturedError.stack;
    if (!captured) return [];
    const frameLines = captured
      .split("\n")
      .filter((line) => isStackFrameLine(line));
    return frameLines.slice(skipInternalFrames);
  };
}

/**
 * Captures caller frames immediately using V8's `Error.captureStackTrace` when available
 * (resilient to minification) or positional frame skipping as a fallback.
 * 가능하면 난독화에 안전한 V8 `Error.captureStackTrace`를 사용하고,
 * 그렇지 않으면 위치 기반 프레임 건너뛰기로 호출자 스택 프레임을 즉시 수집함.
 *
 * @param omitAbove - Entry function above which frames should be omitted in V8. V8에서 그 위 프레임을 제외할 진입 함수.
 * @param skipInternalFrames - Fixed number of internal helper frames to drop when `Error.captureStackTrace` is unavailable. `Error.captureStackTrace`가 없을 때 제거할 내부 헬퍼 프레임 수.
 * @returns Caller stack frame lines, or an empty array if unavailable. 호출자 스택 프레임 줄 배열, 없으면 빈 배열.
 */
export function captureCallerStackFrames(
  omitAbove: OmitAboveFn,
  skipInternalFrames: number,
): string[] {
  return createLazyCallerStackCapture(omitAbove, skipInternalFrames + 1)();
}
