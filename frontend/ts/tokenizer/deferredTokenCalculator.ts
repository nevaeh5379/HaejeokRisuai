import { z } from "zod";

export type TokenResult = { [key: string]: number | null };

const tokenResultSchema = z.record(
  z.string(),
  z.union([z.number(), z.null()]),
);

export type TokenSource = Record<string, string | null | undefined>;

interface DeferredTokenCalculatorOptions {
  calculate: (text: string) => Promise<number>;
  apply: (tokens: TokenResult) => void;
  requestFrame?: (callback: () => void) => number;
  cancelFrame?: (handle: number) => void;
  requestIdle?: (
    callback: () => void,
  ) => number | ReturnType<typeof setTimeout>;
  cancelIdle?: (handle: number | ReturnType<typeof setTimeout>) => void;
  setTimer?: (
    callback: () => void,
    delay: number,
  ) => ReturnType<typeof setTimeout>;
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
  debounceMs?: number;
}

export interface DeferredTokenCalculator<T extends TokenSource> {
  update: (source: T) => (keyof T)[];
  dispose: () => void;
}

/**
 * Shared mutable state of one deferred token calculator instance.
 * 하나의 지연 토큰 계산기 인스턴스가 공유하는 가변 상태입니다.
 */
interface CalculatorContext<T extends TokenSource> {
  calculate: (text: string) => Promise<number>;
  apply: (tokens: TokenResult) => void;
  requestFrame: (callback: () => void) => number;
  cancelFrame: (handle: number) => void;
  requestIdle: (
    callback: () => void,
  ) => number | ReturnType<typeof setTimeout>;
  cancelIdle: (handle: number | ReturnType<typeof setTimeout>) => void;
  setTimer: (
    callback: () => void,
    delay: number,
  ) => ReturnType<typeof setTimeout>;
  clearTimer: (handle: ReturnType<typeof setTimeout>) => void;
  debounceMs: number;
  desired: T | undefined;
  appliedSource: T | undefined;
  appliedTokens: TokenResult | undefined;
  generation: number;
  initialScheduled: boolean;
  initialStarted: boolean;
  disposed: boolean;
  frameHandle: number | undefined;
  idleHandle: number | ReturnType<typeof setTimeout> | undefined;
  timerHandle: ReturnType<typeof setTimeout> | undefined;
}

/**
 * Reads the disposal flag through a function so control-flow analysis never
 * assumes the flag stayed unchanged across awaited work.
 * 제어 흐름 분석이 대기 중인 작업 사이에 플래그가 변하지 않았다고
 * 가정하지 않도록 해제 플래그를 함수를 통해 읽습니다.
 *
 * @param context - Calculator state. 계산기 상태입니다.
 * @returns Whether the calculator was disposed. 해제되었으면 `true`입니다.
 */
function isDisposed<T extends TokenSource>(
  context: CalculatorContext<T>,
): boolean {
  return context.disposed;
}

/**
 * Resolves the token count for one key, reusing the cached token when the
 * text is unchanged and calculating it otherwise.
 * 텍스트가 변하지 않으면 캐시된 토큰을 재사용하고, 그렇지 않으면
 * 계산하여 한 키의 토큰 수를 해석합니다.
 *
 * @param context - Calculator state. 계산기 상태입니다.
 * @param key - Source key being resolved. 해석 중인 소스 키입니다.
 * @param text - Current text for the key. 키의 현재 텍스트입니다.
 * @returns Token count, or `null` for missing text.
 * 토큰 수이며, 텍스트가 없으면 `null`입니다.
 */
async function resolveKeyTokens<T extends TokenSource>(
  context: CalculatorContext<T>,
  key: string,
  text: string | null | undefined,
): Promise<number | null> {
  if (context.appliedSource?.[key] === text && context.appliedTokens) {
    return context.appliedTokens[key];
  }
  return text == null ? null : await context.calculate(text);
}

/**
 * Recomputes token counts for the desired source, reusing cached tokens for
 * unchanged keys, and applies the result when the run is still current.
 * 대상 소스에 대해 토큰 수를 다시 계산하고 변하지 않은 키는 캐시를
 * 재사용하며, 실행이 현재 상태이면 결과를 적용합니다.
 *
 * @param context - Calculator state. 계산기 상태입니다.
 */
async function runCalculator<T extends TokenSource>(
  context: CalculatorContext<T>,
): Promise<void> {
  if (isDisposed(context) || !context.desired) return;

  context.initialStarted = true;
  const runGeneration = context.generation;
  const source = { ...context.desired };
  const result = tokenResultSchema.parse({});

  for (const key in source) {
    if (isDisposed(context) || runGeneration !== context.generation) return;
    result[key] = await resolveKeyTokens(context, key, source[key]);
  }

  if (!isDisposed(context) && runGeneration === context.generation) {
    context.appliedSource = source;
    context.appliedTokens = result;
    context.apply(result);
  }
}

/**
 * Schedules the first calculation run through an animation frame and an
 * idle callback, honouring disposal at every hop.
 * 첫 계산 실행을 애니메이션 프레임과 유휴 콜백을 통해 예약하고,
 * 모든 단계에서 해제를 존중합니다.
 *
 * @param context - Calculator state. 계산기 상태입니다.
 */
function scheduleInitialRun<T extends TokenSource>(
  context: CalculatorContext<T>,
): void {
  context.initialScheduled = true;
  context.frameHandle = context.requestFrame(() => {
    context.frameHandle = undefined;
    if (isDisposed(context)) return;
    context.idleHandle = context.requestIdle(() => {
      context.idleHandle = undefined;
      void runCalculator(context);
    });
  });
}

/**
 * Collects the keys whose value differs from the desired source, as plain
 * strings before the public key type conversion.
 * 대상 소스와 값이 다른 키들을, 공개 키 타입 변환 전의 일반 문자열로
 * 수집합니다.
 *
 * @param context - Calculator state. 계산기 상태입니다.
 * @param source - Newly supplied source. 새로 제공된 소스입니다.
 * @returns Changed keys, or `null` when nothing changed.
 * 변경된 키들, 변경이 없으면 `null`입니다.
 */
function collectChangedKeys<T extends TokenSource>(
  context: CalculatorContext<T>,
  source: T,
): (keyof T)[] | null {
  let changedKeys: (keyof T)[] | null = null;
  for (const key in source) {
    if (!context.desired || context.desired[key] !== source[key]) {
      if (!changedKeys) changedKeys = [];
      changedKeys.push(key);
    }
  }
  return changedKeys;
}

/**
 * Applies an updated source: records changed keys, schedules the initial
 * run, or debounces a recomputation when one already started.
 * 업데이트된 소스를 적용합니다: 변경된 키를 기록하고, 최초 실행을
 * 예약하거나, 이미 시작된 경우 재계산을 디바운스합니다.
 *
 * @param context - Calculator state. 계산기 상태입니다.
 * @param source - Newly supplied source. 새로 제공된 소스입니다.
 * @returns Changed keys in public key type. 공개 키 타입의 변경된 키들입니다.
 */
function updateCalculator<T extends TokenSource>(
  context: CalculatorContext<T>,
  source: T,
): (keyof T)[] {
  if (isDisposed(context)) return [];
  const changedKeys = collectChangedKeys(context, source);
  if (!changedKeys) return [];

  context.desired = { ...source };
  context.generation += 1;

  if (!context.initialScheduled) {
    scheduleInitialRun(context);
    return changedKeys;
  }
  if (!context.initialStarted) return changedKeys;

  if (context.timerHandle !== undefined) context.clearTimer(context.timerHandle);
  context.timerHandle = context.setTimer(() => {
    context.timerHandle = undefined;
    void runCalculator(context);
  }, context.debounceMs);
  return changedKeys;
}

/**
 * Disposes the calculator: bumps the generation so in-flight runs bail out
 * and cancels every pending frame, idle callback, and debounce timer.
 * 계산기를 해제합니다: 진행 중인 실행이 탈출하도록 generation을 올리고,
 * 대기 중인 프레임, 유휴 콜백, 디바운스 타이머를 모두 취소합니다.
 *
 * @param context - Calculator state. 계산기 상태입니다.
 */
function disposeCalculator<T extends TokenSource>(
  context: CalculatorContext<T>,
): void {
  context.disposed = true;
  context.generation += 1;
  if (context.frameHandle !== undefined) context.cancelFrame(context.frameHandle);
  if (context.idleHandle !== undefined) context.cancelIdle(context.idleHandle);
  if (context.timerHandle !== undefined) context.clearTimer(context.timerHandle);
}

export function createDeferredTokenCalculator<T extends TokenSource = TokenSource>({
  calculate,
  apply,
  requestFrame = (callback) => requestAnimationFrame(callback),
  cancelFrame = (handle) => cancelAnimationFrame(handle),
  requestIdle = (callback) => {
    if ("requestIdleCallback" in globalThis) {
      return globalThis.requestIdleCallback(callback);
    }

    return globalThis.setTimeout(callback, 0);
  },
  cancelIdle = (handle) => {
    if (typeof handle === "number" && "cancelIdleCallback" in globalThis) {
      globalThis.cancelIdleCallback(handle);
    } else globalThis.clearTimeout(handle);
  },
  setTimer = (callback, delay) => globalThis.setTimeout(callback, delay),
  clearTimer = (handle) => globalThis.clearTimeout(handle),
  debounceMs = 150,
}: DeferredTokenCalculatorOptions): DeferredTokenCalculator<T> {
  const context: CalculatorContext<T> = {
    calculate,
    apply,
    requestFrame,
    cancelFrame,
    requestIdle,
    cancelIdle,
    setTimer,
    clearTimer,
    debounceMs,
    desired: undefined,
    appliedSource: undefined,
    appliedTokens: undefined,
    generation: 0,
    initialScheduled: false,
    initialStarted: false,
    disposed: false,
    frameHandle: undefined,
    idleHandle: undefined,
    timerHandle: undefined,
  };

  return {
    update(source) {
      return updateCalculator(context, source);
    },
    dispose() {
      disposeCalculator(context);
    },
  };
}