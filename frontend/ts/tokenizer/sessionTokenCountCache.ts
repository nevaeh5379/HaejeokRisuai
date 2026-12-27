import { LRUMap } from "mnemonist";

const MAX_SESSION_TOKEN_CACHE_ENTRIES = 512;

/** Mapping from one caller result slot to its index in the unique missing batch. */
interface MissingTextSlot {
  readonly resultIndex: number;
  readonly missingIndex: number;
}

/**
 * Per-session bounded cache for text token counts within a single generation
 * turn. Deduplicates repeated texts within one batch and reuses previously
 * counted texts across prompt estimation, history building, memory trimming,
 * and final generation planning without retaining long-lived memory.
 * 단일 생성 턴 내에서 텍스트 토큰 수를 보관하는 상한 기반 세션 캐시.
 * 한 배치 안의 중복 텍스트를 제거하고 프롬프트 추정, 이력 구성, 메모리 트리밍,
 * 최종 생성 계획 전반에서 이미 계산한 텍스트 토큰 수를 재사용하며 장기 메모리를
 * 점유하지 않음.
 */
export class SessionTokenCountCache {
  private readonly counts = new LRUMap<string, number>(
    MAX_SESSION_TOKEN_CACHE_ENTRIES,
  );

  /**
   * Counts token lengths for `texts`, reusing cached values and invoking
   * `loadUncached` only once per unique uncached non-empty string.
   * `texts`의 토큰 길이를 계산하며 캐시된 값을 재사용하고, 캐시에 없는 고유한
   * 비어 있지 않은 문자열에 대해서만 `loadUncached`를 한 번 호출함.
   *
   * @param texts - Input strings to count. 토큰 수를 계산할 입력 문자열 목록.
   * @param loadUncached - Batch loader for uncached unique strings. 미캐시 고유 문자열 일괄 계산기.
   * @returns Token counts aligned with `texts`. `texts`와 순서가 일치하는 토큰 수 배열.
   */
  async countTexts(
    texts: readonly string[],
    loadUncached: (uniqueTexts: string[]) => Promise<number[]>,
  ): Promise<number[]> {
    if (texts.length === 0) return [];
    const results = new Array<number>(texts.length);
    const uniqueMissing: string[] = [];
    const missingIndexByText = new Map<string, number>();
    const missingSlots: MissingTextSlot[] = [];

    for (let i = 0; i < texts.length; i++) {
      const text = texts[i];
      if (text.length === 0) {
        results[i] = 0;
        continue;
      }
      const cached = this.counts.get(text);
      if (cached !== undefined) {
        results[i] = cached;
        continue;
      }
      let missingIndex = missingIndexByText.get(text);
      if (missingIndex === undefined) {
        missingIndex = uniqueMissing.length;
        uniqueMissing.push(text);
        missingIndexByText.set(text, missingIndex);
      }
      missingSlots.push({ resultIndex: i, missingIndex });
    }

    if (uniqueMissing.length === 0) return results;

    const loadedCounts = await loadUncached(uniqueMissing);
    for (let i = 0; i < uniqueMissing.length; i++) {
      this.counts.set(uniqueMissing[i], loadedCounts[i]);
    }
    for (const slot of missingSlots) {
      results[slot.resultIndex] = loadedCounts[slot.missingIndex];
    }
    return results;
  }

  /**
   * Reports whether any non-empty string in `texts` is already cached in this
   * session, or all texts are empty.
   * `texts` 중 비어 있지 않은 문자열이 하나 이상 이 세션에 이미 캐시되어
   * 있는지(또는 모든 문자열이 비어 있는지) 확인함.
   *
   * @param texts - Candidate strings to inspect. 확인할 후보 문자열 목록.
   * @returns True when at least one non-empty text hits cache or all are empty.
   * 비어 있지 않은 텍스트가 하나 이상 캐시에 적중하거나 모두 비어 있으면 true.
   */
  hasCachedOverlap(texts: readonly string[]): boolean {
    let hasNonEmpty = false;
    for (const text of texts) {
      if (text.length === 0) continue;
      hasNonEmpty = true;
      if (this.counts.has(text)) return true;
    }
    return !hasNonEmpty;
  }
}
