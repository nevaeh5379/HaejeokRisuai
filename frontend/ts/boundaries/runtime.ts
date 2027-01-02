/**
 * Loads an optional module by runtime specifier without bundler resolution.
 * 번들러 해석 없이 런타임 지정자로 선택적 모듈을 불러옴.
 *
 * @param specifier - Module specifier. 모듈 지정자.
 * @returns Loaded module namespace object, or `null` when non-object. 불러온 모듈 네임스페이스 객체 또는 객체가 아니면 `null`.
 */
export async function loadOptionalModule(
  specifier: string,
): Promise<object | null> {
  const moduleValue: unknown = await import(/* @vite-ignore */ specifier);
  return moduleValue !== null && typeof moduleValue === "object"
    ? moduleValue
    : null;
}

/**
 * Captures a V8 stack trace onto `holder`, omitting frames above `omitAbove`.
 * `omitAbove` 위쪽 프레임을 제외하고 V8 스택 트레이스를 `holder`에 수집함.
 *
 * @param holder - Target object receiving the `stack` property. `stack` 속성을 받을 대상 객체.
 * @param omitAbove - Entry function to omit above. 제외 기준이 되는 진입 함수.
 */
export function captureV8StackTrace(
  holder: { stack?: string },
  omitAbove: (...args: never[]) => unknown,
): void {
  if (typeof Error.captureStackTrace === "function") {
    Error.captureStackTrace(holder, omitAbove);
  }
}

/**
 * Returns whether the runtime provides V8's `Error.captureStackTrace`.
 * 런타임이 V8의 `Error.captureStackTrace`를 제공하는지 반환함.
 *
 * @returns `true` when `Error.captureStackTrace` is available. 사용 가능하면 `true`.
 */
export function hasV8CaptureStackTrace(): boolean {
  return typeof Error.captureStackTrace === "function";
}

/**
 * Returns `error` when it is an `Error` instance, otherwise `null`.
 * `error`가 `Error` 인스턴스면 그대로 반환하고, 아니면 `null`을 반환함.
 *
 * @param error - Caught or rejected boundary value. 포획되거나 거부된 경계 값.
 * @returns `Error` instance or `null`. `Error` 인스턴스 또는 `null`.
 */
export function asErrorInstance(error: unknown): Error | null {
  return error instanceof Error ? error : null;
}

/**
 * Logs a console error message with an optional boundary cause value.
 * 선택적 경계 원인 값과 함께 콘솔 오류 메시지를 출력함.
 *
 * @param message - Error message text. 오류 메시지 텍스트.
 * @param cause - Optional thrown cause value. 선택적 원인 값.
 */
export function logConsoleErrorWithCause(
  message: string,
  cause?: unknown,
): void {
  if (cause === undefined) {
    console.error(message);
  } else {
    console.error(message, cause);
  }
}
