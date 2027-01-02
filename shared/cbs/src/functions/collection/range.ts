import { CbsFunction, type CbsExecuteParams } from "../../base";
import type { RegisterCallbackResult } from "../../types";

const SIMPLE_RANGE_CACHE_LIMIT = 256;
const simpleRangeCache = new Map<number, string>();

/**
 * Returns a cached JSON array string for `[0..end-1]` when `end` is a small
 * non-negative integer, avoiding repeated array allocation and `JSON.stringify`.
 * `end`가 작은 음이 아닌 정수일 때 `[0..end-1]` JSON 배열 문자열을 캐시에서
 * 반환하여 반복적인 배열 할당과 `JSON.stringify`를 피함.
 *
 * @param end - Exclusive upper bound. 미포함 상한.
 * @returns JSON array string. JSON 배열 문자열.
 */
function getCachedSimpleRange(end: number): string {
  const cached = simpleRangeCache.get(end);
  if (cached !== undefined) return cached;
  const out = new Array<string>(end);
  for (let i = 0; i < end; i++) out[i] = i.toString();
  const serialized = JSON.stringify(out);
  simpleRangeCache.set(end, serialized);
  return serialized;
}

/**
 * Returns a cached simple range when `raw` is a small non-negative integer
 * string, or `null` if full parsing is required.
 * `raw`가 작은 음이 아닌 정수 문자열이면 캐시된 단순 범위를 반환하고,
 * 전체 파싱이 필요하면 `null`을 반환함.
 *
 * @param raw - Raw argument string. 원본 인자 문자열.
 * @returns Cached serialized array, or `null`. 캐시된 직렬화 배열 또는 `null`.
 */
function tryFastSimpleRange(raw: string | undefined): string | null {
  if (!raw || raw.includes("§")) return null;
  const c0 = raw.charCodeAt(0);
  if (c0 < 48 || c0 > 57) return null;
  const end = Number(raw);
  if (Number.isInteger(end) && end >= 0 && end <= SIMPLE_RANGE_CACHE_LIMIT) {
    return getCachedSimpleRange(end);
  }
  return null;
}

/**
 * Checks whether a `(start, end, step)` triple qualifies for the simple range cache.
 * `(start, end, step)` 조합이 단순 범위 캐시 대상인지 확인함.
 *
 * @param start - Range start. 시작값.
 * @param end - Range end. 끝값.
 * @param step - Range step. 증분.
 * @returns `true` if cacheable. 캐시 가능하면 `true`.
 */
function isCacheableSimpleRange(
  start: number,
  end: number,
  step: number,
): boolean {
  return (
    start === 0 &&
    step === 1 &&
    end >= 0 &&
    end <= SIMPLE_RANGE_CACHE_LIMIT &&
    Number.isInteger(end)
  );
}

/**
 * CBS function `{{range}}`.
 * `{{range}}` CBS 함수.
 */
export class RangeCbsFunction extends CbsFunction {
  readonly name = "range";
  readonly alias = [];
  readonly description = "Creates a JSON array of sequential numbers. Single argument: 0 to N-1. Two arguments: start to end-1. Three arguments: start to end-1 with step.\n\nUsage:: {{range::[5]}} → [0,1,2,3,4] or {{range::[2,8,2]}} → [2,4,6]";

  /**
   * Runs `{{range}}` and returns the result.
   * `{{range}}`을 실행해 결과를 반환함.
   *
   * @param params - Positional CBS execution tuple `[ctx, str, matcherArg, args, vars]`; only used entries are destructured. 위치 기반 CBS 실행 튜플 `[ctx, str, matcherArg, args, vars]`, 필요한 항목만 구조 분해함.
   * @returns Result text, text/vars object, or `null`. 결과 문자열, 텍스트·변수 객체, 또는 `null`.
   */
  execute(...[ctx, , , args]: CbsExecuteParams): RegisterCallbackResult {
      const fast = tryFastSimpleRange(args[0]);
      if (fast !== null) return fast;

      const arr = Array.from(ctx.parseArray(args[0]));
      const start = arr.length > 1 ? Number(arr[0]) : 0;
      const end = arr.length > 1 ? Number(arr[1]) : Number(arr[0]);
      const step = arr.length > 2 ? Number(arr[2]) : 1;
      if (isCacheableSimpleRange(start, end, step)) {
        return getCachedSimpleRange(end);
      }
      const out: string[] = [];

      for (let i = start; i < end; i += step) out.push(i.toString());

      return ctx.makeArray(out);
    }
}
