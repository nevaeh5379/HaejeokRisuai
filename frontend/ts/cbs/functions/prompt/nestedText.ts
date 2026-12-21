import type { matcherArg } from "../../types";

/**
 * Reads the first nested output segment from `matcherArg` when available.
 * `matcherArg`에 중첩 출력 구간이 있으면 첫 번째 구간을 읽음.
 *
 * @param matcherArg - Current parser state and chat info. 현재 파서 상태와 채팅 정보.
 * @returns First nested segment, or `undefined` when unavailable. 첫 번째 중첩 구간, 없으면 `undefined`.
 */
export function readNestedRoot(matcherArg: matcherArg): string | undefined {
  const nested = matcherArg.getNested?.();
  if (!nested) return undefined;
  return nested[0];
}
