const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface BeforeTTSContext {
  text: string;
  ttsMode: string;
  characterId: string;
}

export interface BeforeTTSResult {
  text?: string;
  skip?: boolean;
}

export interface AfterTTSContext {
  audio: ArrayBuffer;
  mimeType: string;
  ttsMode: string;
  characterId: string;
}

export interface AfterTTSResult {
  audio?: ArrayBuffer;
  mimeType?: string;
  skip?: boolean;
}

export type TTSHookFn<Ctx, Res> = (
  ctx: Ctx,
) => Promise<Res | void> | Res | void;

const preprocessors: TTSHookFn<BeforeTTSContext, BeforeTTSResult>[] = [];
const postprocessors: TTSHookFn<AfterTTSContext, AfterTTSResult>[] = [];

export function registerTTSPreprocessor(
  fn: TTSHookFn<BeforeTTSContext, BeforeTTSResult>,
): void {
  preprocessors.push(fn);
}

export function unregisterTTSPreprocessor(
  fn: TTSHookFn<BeforeTTSContext, BeforeTTSResult>,
): void {
  const idx = preprocessors.indexOf(fn);
  if (idx !== -1) preprocessors.splice(idx, 1);
}

export function registerTTSPostprocessor(
  fn: TTSHookFn<AfterTTSContext, AfterTTSResult>,
): void {
  postprocessors.push(fn);
}

export function unregisterTTSPostprocessor(
  fn: TTSHookFn<AfterTTSContext, AfterTTSResult>,
): void {
  const idx = postprocessors.indexOf(fn);
  if (idx !== -1) postprocessors.splice(idx, 1);
}

export function getTTSPreprocessors(): ReadonlyArray<
  TTSHookFn<BeforeTTSContext, BeforeTTSResult>
> {
  // Defensive copy: callers iterate over this while hooks may be registered
  // or unregistered mid-flight (e.g. a plugin unloading). Handing out the
  // backing array would let such mutations skip or duplicate iterations.
  // 방어 복사: 후크가 등록/해제되는 중(예: 플러그인 언로드)에도 호출자가 이
  // 배열을 순회할 수 있으므로 복사본을 전달합니다. 원본 배열을 그대로 넘기면
  // 이러한 변경으로 순회가 건너뛰어지거나 중복될 수 있습니다.
  return preprocessors.slice();
}

export function getTTSPostprocessors(): ReadonlyArray<
  TTSHookFn<AfterTTSContext, AfterTTSResult>
> {
  return postprocessors.slice();
}

const TIMEOUT = Symbol("TIMEOUT");

type BeforeHookOutcome =
  | { kind: "timeout" }
  | { kind: "error" }
  | { kind: "result"; result: BeforeTTSResult | void };

/**
 * Invokes a single preprocessor hook, optionally racing it against a timeout,
 * and classifies the result as timeout, error, or a hook return value.
 *
 * 단일 전처리 후크를 한 번 호출하고, 선택적으로 타임아웃과 경쟁시키며, 결과를
 * 타임아웃, 오류, 또는 후크 반환 값으로 분류합니다.
 *
 * @param hook - Hook function to invoke. 호출할 후크 함수입니다.
 * @param ctx - Shared preprocessor context. 공유 전처리 컨텍스트입니다.
 * @param timeoutMs - Optional timeout in milliseconds; ignored when not positive. 옵션 타임아웃(밀리초); 양수가 아니면 무시됩니다.
 * @returns The classified outcome. 분류된 결과입니다.
 */
async function runSingleBeforeHook(
  hook: TTSHookFn<BeforeTTSContext, BeforeTTSResult>,
  ctx: BeforeTTSContext,
  timeoutMs: number | undefined,
): Promise<BeforeHookOutcome> {
  try {
    const hookPromise = Promise.resolve().then(() => hook(ctx));
    if (timeoutMs === undefined || timeoutMs <= 0) {
      return { kind: "result", result: await hookPromise };
    }
    const raced = await Promise.race<BeforeTTSResult | void | typeof TIMEOUT>([
      hookPromise,
      sleep(timeoutMs).then(() => TIMEOUT),
    ]);
    if (raced === TIMEOUT) return { kind: "timeout" };
    return { kind: "result", result: raced };
  } catch (err) {
    console.error("[TTS hook] threw, continuing with next hook:", err);
    return { kind: "error" };
  }
}

/**
 * Runs registered TTS preprocessor hooks in order, merging each hook's text
 * result into the shared context and stopping early when a hook requests a
 * skip. Throwing and timing-out hooks are logged and skipped.
 *
 * 등록된 TTS 전처리 후크를 순서대로 실행하며, 각 후크의 텍스트 결과를 공유
 * 컨텍스트에 병합하고, 후크가 skip을 요청하면 즉시 중단합니다. 예외를 던지거나
 * 시간 초과된 후크는 기록하고 건너뜁니다.
 *
 * @param hooks - Preprocessor hooks to run. 실행할 전처리 후크입니다.
 * @param ctx - Initial context passed to the first hook. 첫 번째 후크에 전달될 초기 컨텍스트입니다.
 * @param timeoutMs - Optional per-hook timeout in milliseconds. 옵션: 후크별 타임아웃(밀리초)입니다.
 * @returns The merged context and whether playback should be skipped. 병합된 컨텍스트와 재생 건너뛰기 여부입니다.
 */
export async function runHookPipeline(
  hooks: ReadonlyArray<TTSHookFn<BeforeTTSContext, BeforeTTSResult>>,
  ctx: BeforeTTSContext,
  timeoutMs?: number,
): Promise<{ ctx: BeforeTTSContext; skip: boolean }> {
  const current: BeforeTTSContext = { ...ctx };

  for (const hook of hooks) {
    const outcome = await runSingleBeforeHook(hook, current, timeoutMs);
    if (outcome.kind === "timeout") {
      console.error("[TTS hook] timed out, continuing with next hook");
      continue;
    }
    if (outcome.kind === "error") continue;
    const result = outcome.result;
    if (!result) continue;

    if (result.skip) return { ctx: current, skip: true };

    if (result.text !== undefined) current.text = result.text;
  }

  return { ctx: current, skip: false };
}