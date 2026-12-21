import { cardsToLines } from "./PromptDiffModalCards";
import type {
  BigramProfile,
  CardBodyDiff,
  CardDiffResult,
  CardDiffSummary,
  CardDiffSummaryPart,
  DiffCounts,
  DiffPart,
  DiffResult,
  DiffStyle,
  Pair,
  PairCell,
  PreparedLine,
  PromptCard,
  PromptLine,
  WordToken,
} from "./PromptDiffModalTypes";

const SIM_THRESHOLD = 0.35;
const DEFAULT_BAND_MIN = 15;
const DEFAULT_BAND_RATIO = 0.15;
const FULL_DP_LIMIT = 100;
const BANDED_DP_LIMIT = 1000;
const DIR_UP = 1;
const DIR_LEFT = 2;
const DIR_DIAG = 3;

let diffModulePromise: Promise<typeof import("diff")> | null = null;

/**
 * Lazily loads the diff library.
 * diff 라이브러리를 지연 로드합니다.
 *
 * @returns Promise resolving to the diff module. diff 모듈로 해결되는 프로미스입니다.
 */
function loadDiffModule() {
  return (diffModulePromise ??= import("diff"));
}

/**
 * Creates zeroed diff counts.
 * 0으로 초기화된 차이 집계를 생성합니다.
 *
 * @returns Zeroed counts object. 0으로 초기화된 집계 객체입니다.
 */
function emptyCounts(): DiffCounts {
  return { modifiedCount: 0, addedCount: 0, removedCount: 0 };
}

/**
 * Adds counts from one result into another.
 * 한 결과의 집계를 다른 결과에 더합니다.
 *
 * @param target - Counts object to mutate. 변경할 집계 객체입니다.
 * @param source - Counts to add. 더할 집계입니다.
 */
function addCounts(target: DiffCounts, source: DiffCounts): void {
  target.modifiedCount += source.modifiedCount;
  target.addedCount += source.addedCount;
  target.removedCount += source.removedCount;
}

/**
 * Updates counts for a modify part under the active style.
 * 활성 스타일에 따라 수정 파트 집계를 갱신합니다.
 *
 * @param counts - Counts to update. 갱신할 집계입니다.
 * @param style - Active diff style. 현재 차이 스타일입니다.
 */
function addModifyCounts(counts: DiffCounts, style: DiffStyle): void {
  if (style === 'intraline') {
    counts.modifiedCount++;
  } else {
    counts.removedCount++;
    counts.addedCount++;
  }
}

/**
 * Computes intraline word tokens between two strings.
 * 두 문자열 사이의 인트라라인 단어 토큰을 계산합니다.
 *
 * @param string1 - Original text. 원본 텍스트입니다.
 * @param string2 - Updated text. 갱신된 텍스트입니다.
 * @returns Word token list. 단어 토큰 목록입니다.
 */
async function diffIntralineTokens(string1: string, string2: string): Promise<WordToken[]> {
  const diff = await loadDiffModule();
  const charDiffs = diff.diffWordsWithSpace(string1, string2);
  return charDiffs.map((charPart) => {
    if (charPart.added) return { t: 'add', v: charPart.value };
    if (charPart.removed) return { t: 'remove', v: charPart.value };
    return { t: 'same', v: charPart.value };
  });
}

/**
 * Builds same-card body lines.
 * 동일 카드의 본문 라인을 생성합니다.
 *
 * @param card - Unchanged prompt card. 변경되지 않은 프롬프트 카드입니다.
 * @returns Same-card body diff. 동일 카드 본문 차이입니다.
 */
function sameCardBodyDiff(card: PromptCard): CardBodyDiff {
  const lines = cardsToLines([card]);
  return {
    k: 'same',
    bodyLines: {
      parts: lines.map((line) => ({ k: 'same' as const, src: 'linebyline', line })),
      counts: emptyCounts(),
    },
  };
}

/**
 * Computes card-level body diffs.
 * 카드 수준 본문 차이를 계산합니다.
 *
 * @param prompt1 - Original prompt cards. 원본 프롬프트 카드입니다.
 * @param prompt2 - Updated prompt cards. 갱신된 프롬프트 카드입니다.
 * @param style - Active diff style. 현재 차이 스타일입니다.
 * @returns Card view diff result. 카드 보기 차이 결과입니다.
 */
export async function computeCardViewDiff(
  prompt1: PromptCard[],
  prompt2: PromptCard[],
  style: DiffStyle,
): Promise<CardDiffResult> {
  const summary = await computeDiffCardLine(prompt1, prompt2);
  const out: CardBodyDiff[] = [];
  const counts = emptyCounts();

  for (const part of summary.parts) {
    if (part.k === 'same') {
      out.push(sameCardBodyDiff(part.card));
      continue;
    }
    let bodyDiff: CardBodyDiff;
    if (part.k === 'add') {
      const bodyLines = await computeDiffLineByLine([], cardsToLines([part.card]), style);
      bodyDiff = { k: 'add', bodyLines };
    } else if (part.k === 'remove') {
      const bodyLines = await computeDiffLineByLine(cardsToLines([part.card]), [], style);
      bodyDiff = { k: 'remove', bodyLines };
    } else {
      const leftLines = cardsToLines([part.left]);
      const rightLines = cardsToLines([part.right]);
      const bodyLines = await computeDiffLineByLine(leftLines, rightLines, style);
      bodyDiff = { k: 'modify', left: part.left, right: part.right, bodyLines };
    }
    out.push(bodyDiff);
    addCounts(counts, bodyDiff.bodyLines.counts);
  }

  return { parts: out, counts, cardCounts: summary.counts };
}

/**
 * Creates a paired removed/added card block.
 * 제거/추가 카드 쌍 블록을 생성합니다.
 *
 * @param leftParts - Removed cards. 제거된 카드입니다.
 * @param rightParts - Added cards. 추가된 카드입니다.
 * @returns Parts and counts for the pair. 쌍에 대한 파트와 집계입니다.
 */
function pairRemovedAddedCards(leftParts: PromptCard[], rightParts: PromptCard[]): {
  parts: CardDiffSummaryPart[];
  counts: DiffCounts;
} {
  const parts: CardDiffSummaryPart[] = [];
  const counts = emptyCounts();
  const n = Math.min(leftParts.length, rightParts.length);
  for (let j = 0; j < n; j++) {
    const left = leftParts[j];
    const right = rightParts[j];
    if (left.header === right.header) {
      parts.push({ k: 'modify', left, right });
      counts.modifiedCount++;
    } else {
      parts.push({ k: 'remove', card: left });
      parts.push({ k: 'add', card: right });
      counts.removedCount++;
      counts.addedCount++;
    }
  }
  for (let j = n; j < leftParts.length; j++) {
    parts.push({ k: 'remove', card: leftParts[j] });
    counts.removedCount++;
  }
  for (let j = n; j < rightParts.length; j++) {
    parts.push({ k: 'add', card: rightParts[j] });
    counts.addedCount++;
  }
  return { parts, counts };
}

/**
 * Computes card-level diff between two prompt card arrays.
 * 두 프롬프트 카드 배열 사이의 카드 수준 차이를 계산합니다.
 *
 * @param prompt1 - Original prompt cards. 원본 프롬프트 카드입니다.
 * @param prompt2 - Updated prompt cards. 갱신된 프롬프트 카드입니다.
 * @returns Card diff summary. 카드 차이 요약입니다.
 */
interface CardArrayChange {
  added?: boolean;
  removed?: boolean;
  value: PromptCard[];
}

/**
 * Appends add/remove card parts and updates counts.
 * 추가/제거 카드 파트를 추가하고 집계를 갱신합니다.
 *
 * @param parts - Target summary parts. 대상 요약 파트입니다.
 * @param counts - Counts to update. 갱신할 집계입니다.
 * @param cards - Cards to append. 추가할 카드입니다.
 * @param kind - Add or remove kind. 추가 또는 제거 종류입니다.
 */
function appendSummaryCards(
  parts: CardDiffSummaryPart[],
  counts: DiffCounts,
  cards: PromptCard[],
  kind: 'add' | 'remove',
): void {
  for (const card of cards) {
    parts.push({ k: kind, card });
  }
  if (kind === 'add') counts.addedCount += cards.length;
  else counts.removedCount += cards.length;
}

/**
 * Processes one card change entry and returns the last consumed index.
 * 카드 변경 항목 하나를 처리하고 마지막으로 소비한 인덱스를 반환합니다.
 *
 * @param arrayDiffs - Card change list. 카드 변경 목록입니다.
 * @param index - Current index. 현재 인덱스입니다.
 * @param parts - Target summary parts. 대상 요약 파트입니다.
 * @param counts - Counts to update. 갱신할 집계입니다.
 * @returns Last consumed index. 마지막으로 소비한 인덱스입니다.
 */
function processCardChange(
  arrayDiffs: CardArrayChange[],
  index: number,
  parts: CardDiffSummaryPart[],
  counts: DiffCounts,
): number {
  const cardPart = arrayDiffs[index];
  if (cardPart.removed) {
    const nextPart = arrayDiffs.at(index + 1);
    if (nextPart?.added) {
      const paired = pairRemovedAddedCards(cardPart.value, nextPart.value);
      parts.push(...paired.parts);
      addCounts(counts, paired.counts);
      return index + 1;
    }
    appendSummaryCards(parts, counts, cardPart.value, 'remove');
    return index;
  }
  if (cardPart.added) {
    appendSummaryCards(parts, counts, cardPart.value, 'add');
    return index;
  }
  for (const card of cardPart.value) {
    parts.push({ k: 'same', card });
  }
  return index;
}

/**
 * Computes card-level diff between two prompt card arrays.
 * 두 프롬프트 카드 배열 사이의 카드 수준 차이를 계산합니다.
 *
 * @param prompt1 - Original prompt cards. 원본 프롬프트 카드입니다.
 * @param prompt2 - Updated prompt cards. 갱신된 프롬프트 카드입니다.
 * @returns Card diff summary. 카드 차이 요약입니다.
 */
async function computeDiffCardLine(prompt1: PromptCard[], prompt2: PromptCard[]): Promise<CardDiffSummary> {
  const diff = await loadDiffModule();
  const arrayDiffs = diff.diffArrays(prompt1, prompt2, {
    comparator: (x, y) => x.body === y.body && x.header === y.header && x.kind === y.kind && x.name === y.name,
  });
  const parts: CardDiffSummaryPart[] = [];
  const counts = emptyCounts();
  for (let i = 0; i < arrayDiffs.length; i++) {
    i = processCardChange(arrayDiffs, i, parts, counts);
  }
  return { parts, counts };
}

/**
 * Picks a line by optional index.
 * 선택적 인덱스로 라인을 선택합니다.
 *
 * @param lines - Source lines. 원본 라인입니다.
 * @param index - Optional index. 선택적 인덱스입니다.
 * @returns Line or null. 라인 또는 null입니다.
 */
function pickLine(lines: PromptLine[], index: number | null): PromptLine | null {
  if (index === null) return null;
  return lines.at(index) ?? null;
}

/**
 * Appends simple line-by-line parts and returns their counts.
 * 단순 라인 단위 파트를 추가하고 집계를 반환합니다.
 *
 * @param parts - Target part list. 대상 파트 목록입니다.
 * @param lines - Source lines. 원본 라인입니다.
 * @param kind - Simple diff kind. 단순 차이 종류입니다.
 * @returns Counts for appended parts. 추가된 파트의 집계입니다.
 */
function appendLineParts(
  parts: DiffPart[],
  lines: PromptLine[],
  kind: 'same' | 'add' | 'remove',
): DiffCounts {
  const counts = emptyCounts();
  for (const line of lines) {
    parts.push({ k: kind, src: 'linebyline', line });
  }
  if (kind === 'add') counts.addedCount = lines.length;
  if (kind === 'remove') counts.removedCount = lines.length;
  return counts;
}

/**
 * Diffs a large replaced block with direct pairing.
 * 큰 교체 블록을 직접 쌍으로 비교합니다.
 *
 * @param leftLines - Removed lines. 제거된 라인입니다.
 * @param rightLines - Added lines. 추가된 라인입니다.
 * @param style - Active diff style. 현재 차이 스타일입니다.
 * @returns Diff result for the block. 블록의 차이 결과입니다.
 */
async function diffLargeLineReplacement(
  leftLines: PromptLine[],
  rightLines: PromptLine[],
  style: DiffStyle,
): Promise<DiffResult> {
  const parts: DiffPart[] = [];
  const counts = emptyCounts();
  const n = Math.min(leftLines.length, rightLines.length);
  for (let j = 0; j < n; j++) {
    const left = leftLines[j];
    const right = rightLines[j];
    const tokens = await diffIntralineTokens(left.text, right.text);
    parts.push({ k: 'modify', src: 'linebyline', left, right, tokens });
    addModifyCounts(counts, style);
  }
  addCounts(counts, appendLineParts(parts, leftLines.slice(n), 'remove'));
  addCounts(counts, appendLineParts(parts, rightLines.slice(n), 'add'));
  return { parts, counts };
}

/**
 * Resolves an optional DP band width.
 * 선택적 DP 밴드 폭을 결정합니다.
 *
 * @param bandWidth - Requested band width. 요청된 밴드 폭입니다.
 * @param maxLength - Maximum sequence length. 최대 시퀀스 길이입니다.
 * @returns Effective band width or null. 적용 밴드 폭 또는 null입니다.
 */
function resolveBandWidth(bandWidth: number | null, maxLength: number): number | null {
  if (bandWidth === null) return null;
  if (bandWidth < 0) return null;
  if (bandWidth >= maxLength) return null;
  return bandWidth;
}

/**
 * Diffs a replaced block using DP alignment.
 * DP 정렬을 사용하여 교체 블록을 비교합니다.
 *
 * @param leftLines - Removed lines. 제거된 라인입니다.
 * @param rightLines - Added lines. 추가된 라인입니다.
 * @param style - Active diff style. 현재 차이 스타일입니다.
 * @returns Diff result for the block. 블록의 차이 결과입니다.
 */
async function diffAlignedLineReplacement(
  leftLines: PromptLine[],
  rightLines: PromptLine[],
  style: DiffStyle,
): Promise<DiffResult> {
  const parts: DiffPart[] = [];
  const counts = emptyCounts();
  const maxLen = Math.max(leftLines.length, rightLines.length);
  const band = maxLen <= FULL_DP_LIMIT
    ? null
    : Math.max(DEFAULT_BAND_MIN, Math.floor(maxLen * DEFAULT_BAND_RATIO));
  const pairs = alignByDP(leftLines, rightLines, SIM_THRESHOLD, band);
  const cells = buildAlignmentFromAnchorPair(leftLines.length, rightLines.length, pairs);
  for (const pair of cells) {
    const left = pickLine(leftLines, pair.leftIndex);
    const right = pickLine(rightLines, pair.rightIndex);
    if (left && right) {
      const tokens = await diffIntralineTokens(left.text, right.text);
      parts.push({ k: 'modify', src: 'linebyline', left, right, tokens });
      addModifyCounts(counts, style);
    } else if (left) {
      parts.push({ k: 'remove', src: 'linebyline', line: left });
      counts.removedCount++;
    } else if (right) {
      parts.push({ k: 'add', src: 'linebyline', line: right });
      counts.addedCount++;
    }
  }
  return { parts, counts };
}

/**
 * Computes line-by-line diff between two prompt line arrays.
 * 두 프롬프트 라인 배열 사이의 라인 단위 차이를 계산합니다.
 *
 * @param prompt1 - Original prompt lines. 원본 프롬프트 라인입니다.
 * @param prompt2 - Updated prompt lines. 갱신된 프롬프트 라인입니다.
 * @param style - Active diff style. 현재 차이 스타일입니다.
 * @returns Line-by-line diff result. 라인 단위 차이 결과입니다.
 */
async function computeDiffLineByLine(
  prompt1: PromptLine[],
  prompt2: PromptLine[],
  style: DiffStyle,
): Promise<DiffResult> {
  const diff = await loadDiffModule();
  const arrayDiffs = diff.diffArrays(prompt1, prompt2, {
    comparator: (x, y) => x.text === y.text && x.lineRole === y.lineRole,
  });
  const parts: DiffPart[] = [];
  const counts = emptyCounts();

  for (let i = 0; i < arrayDiffs.length; i++) {
    const linePart = arrayDiffs[i];
    if (linePart.removed) {
      const nextPart = arrayDiffs.at(i + 1);
      if (nextPart?.added) {
        const leftLines = linePart.value;
        const rightLines = nextPart.value;
        const maxLen = Math.max(leftLines.length, rightLines.length);
        const result = maxLen > BANDED_DP_LIMIT
          ? await diffLargeLineReplacement(leftLines, rightLines, style)
          : await diffAlignedLineReplacement(leftLines, rightLines, style);
        parts.push(...result.parts);
        addCounts(counts, result.counts);
        i++;
        continue;
      }
      addCounts(counts, appendLineParts(parts, linePart.value, 'remove'));
      continue;
    }
    if (linePart.added) {
      addCounts(counts, appendLineParts(parts, linePart.value, 'add'));
      continue;
    }
    addCounts(counts, appendLineParts(parts, linePart.value, 'same'));
  }
  return { parts, counts };
}

/**
 * Computes a flat text diff.
 * 평면 텍스트 차이를 계산합니다.
 *
 * @param prompt1 - Original text. 원본 텍스트입니다.
 * @param prompt2 - Updated text. 갱신된 텍스트입니다.
 * @param style - Active diff style. 현재 차이 스타일입니다.
 * @returns Flat diff result. 평면 차이 결과입니다.
 */
export async function computeDiffFlat(
  prompt1: string,
  prompt2: string,
  style: DiffStyle,
): Promise<DiffResult> {
  const diff = await loadDiffModule();
  const lineDiffs = diff.diffLines(prompt1, prompt2);
  const parts: DiffPart[] = [];
  const counts = emptyCounts();

  for (let i = 0; i < lineDiffs.length; i++) {
    const linePart = lineDiffs[i];
    if (linePart.removed) {
      const nextPart = lineDiffs.at(i + 1);
      if (nextPart?.added) {
        const tokens = await diffIntralineTokens(linePart.value, nextPart.value);
        parts.push({
          k: 'modify',
          src: 'flattext',
          left: linePart.value,
          right: nextPart.value,
          tokens,
        });
        addModifyCounts(counts, style);
        i++;
        continue;
      }
      parts.push({ k: 'remove', src: 'flattext', v: linePart.value });
      counts.removedCount++;
      continue;
    }
    if (linePart.added) {
      parts.push({ k: 'add', src: 'flattext', v: linePart.value });
      counts.addedCount++;
      continue;
    }
    parts.push({ k: 'same', src: 'flattext', v: linePart.value });
  }
  return { parts, counts };
}

/**
 * Normalizes text for similarity comparison.
 * 유사도 비교용으로 텍스트를 정규화합니다.
 *
 * @param s - Raw text. 원시 텍스트입니다.
 * @returns Normalized text. 정규화된 텍스트입니다.
 */
function normalizeText(s: string): string {
  return s.trim().replace(/^[\s>*\-•]+/, "").replace(/\s+/g, " ").replace(/[!?.,]+$/, "").toLowerCase();
}

/**
 * Builds a bigram frequency profile.
 * 바이그램 빈도 프로필을 생성합니다.
 *
 * @param s - Input string. 입력 문자열입니다.
 * @returns Bigram profile. 바이그램 프로필입니다.
 */
function buildBigramProfile(s: string): BigramProfile {
  const len = s.length;
  const counts = new Map<number, number>();
  for (let i = 0; i < len - 1; i++) {
    const k = (s.charCodeAt(i) << 16) | s.charCodeAt(i + 1);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return { counts, total: Math.max(0, len - 1) };
}

/**
 * Prepares prompt lines for similarity scoring.
 * 유사도 점수 계산을 위해 프롬프트 라인을 준비합니다.
 *
 * @param lines - Prompt lines to prepare. 준비할 프롬프트 라인입니다.
 * @returns Prepared lines. 준비된 라인입니다.
 */
function prepareLines(lines: PromptLine[]): PreparedLine[] {
  return lines.map((l) => {
    const norm = normalizeText(l.text);
    const profile = buildBigramProfile(norm);
    return {
      raw: l.text,
      norm,
      rawLen: l.text.length,
      normLen: norm.length,
      trimmedLen: l.text.trim().length,
      profile,
    };
  });
}

/**
 * Computes Dice coefficient from two bigram profiles.
 * 두 바이그램 프로필에서 Dice 계수를 계산합니다.
 *
 * @param a - First profile. 첫 번째 프로필입니다.
 * @param b - Second profile. 두 번째 프로필입니다.
 * @returns Similarity score. 유사도 점수입니다.
 */
function diceFromProfiles(a: BigramProfile, b: BigramProfile): number {
  if (a.total === 0 || b.total === 0) return 0;
  let small = a, large = b;
  if (a.counts.size > b.counts.size) {
    small = b;
    large = a;
  }
  let inter = 0;
  for (const [k, ca] of small.counts) {
    const cb = large.counts.get(k);
    if (cb) inter += Math.min(ca, cb);
  }
  return (2 * inter) / (a.total + b.total);
}

/**
 * Scores common prefix and suffix overlap.
 * 공통 접두사 및 접미사 겹침을 점수화합니다.
 *
 * @param a - First string. 첫 번째 문자열입니다.
 * @param b - Second string. 두 번째 문자열입니다.
 * @returns Overlap score. 겹침 점수입니다.
 */
function prefixSuffixScore(a: string, b: string): number {
  const la = a.length;
  const lb = b.length;
  const minLen = Math.min(la, lb);
  if (!minLen) return la === lb ? 1 : 0;
  let prefix = 0;
  while (prefix < minLen && a.charCodeAt(prefix) === b.charCodeAt(prefix)) prefix++;
  let suffix = 0;
  while (suffix + prefix < minLen && a.charCodeAt(la - 1 - suffix) === b.charCodeAt(lb - 1 - suffix)) {
    suffix++;
  }
  const maxLen = Math.max(la, lb);
  const edgeMatchCount = prefix + suffix;
  const sMax = edgeMatchCount / maxLen;
  const sMin = edgeMatchCount / minLen;
  const lengthRatio = minLen / maxLen;
  return sMax + (sMin - sMax) * lengthRatio;
}

const PS_WEIGHT = 0.4;
const DICE_WEIGHT = 0.6;

/**
 * Mixes prefix/suffix and Dice scores.
 * 접두사/접미사 점수와 Dice 점수를 혼합합니다.
 *
 * @param ps - Prefix/suffix score. 접두사/접미사 점수입니다.
 * @param dice - Dice score. Dice 점수입니다.
 * @returns Mixed score. 혼합 점수입니다.
 */
function mixScore(ps: number, dice: number): number {
  return PS_WEIGHT * ps + DICE_WEIGHT * dice;
}

/**
 * Reports whether both lines have comparable non-empty content.
 * 두 라인 모두 비교 가능한 비어 있지 않은 내용이 있는지 확인합니다.
 *
 * @param a - First prepared line. 첫 번째 준비된 라인입니다.
 * @param b - Second prepared line. 두 번째 준비된 라인입니다.
 * @returns Whether both have content. 둘 다 내용이 있는지 여부입니다.
 */
function hasComparableContent(a: PreparedLine, b: PreparedLine): boolean {
  return a.trimmedLen !== 0 && b.trimmedLen !== 0;
}

/**
 * Computes upper-bound similarity components.
 * 상한 유사도 구성 요소를 계산합니다.
 *
 * @param a - First prepared line. 첫 번째 준비된 라인입니다.
 * @param b - Second prepared line. 두 번째 준비된 라인입니다.
 * @returns Bounds used for early rejection. 조기 제외에 사용할 상한입니다.
 */
function similarityBounds(a: PreparedLine, b: PreparedLine): {
  psUpperBound: number;
  diceUpperBound: number;
  hasBigrams: boolean;
} {
  const minRaw = Math.min(a.rawLen, b.rawLen);
  const maxRaw = Math.max(a.rawLen, b.rawLen);
  const r = maxRaw > 0 ? (minRaw / maxRaw) : 1;
  const psUpperBound = 2 * r - r * r;
  const na = a.profile.total;
  const nb = b.profile.total;
  const hasBigrams = na > 0 && nb > 0;
  const diceUpperBound = hasBigrams ? (2 * Math.min(na, nb)) / (na + nb) : 0;
  return { psUpperBound, diceUpperBound, hasBigrams };
}

/**
 * Computes line similarity score above a threshold.
 * 임계값 이상의 라인 유사도 점수를 계산합니다.
 *
 * @param a - First prepared line. 첫 번째 준비된 라인입니다.
 * @param b - Second prepared line. 두 번째 준비된 라인입니다.
 * @param threshold - Minimum accepted similarity. 허용 최소 유사도입니다.
 * @returns Similarity score or 0 when below threshold. 임계값 미만이면 0입니다.
 */
function lineSimilarity(a: PreparedLine, b: PreparedLine, threshold: number): number {
  if (!hasComparableContent(a, b)) return 0;
  if (a.raw === b.raw) return 1;
  if (a.normLen === 0 || b.normLen === 0) return 0;
  const bounds = similarityBounds(a, b);
  if (mixScore(bounds.psUpperBound, bounds.diceUpperBound) < threshold) return 0;
  const ps = prefixSuffixScore(a.raw, b.raw);
  if (a.norm === b.norm) {
    const sim = mixScore(ps, 1);
    return sim >= threshold ? sim : 0;
  }
  const maxSim = mixScore(ps, bounds.diceUpperBound);
  if (maxSim < threshold) return 0;
  const dice = bounds.hasBigrams ? diceFromProfiles(a.profile, b.profile) : 0;
  return mixScore(ps, dice);
}

interface DpContext {
  scores: Float32Array;
  dirs: Uint8Array;
  left: PreparedLine[];
  right: PreparedLine[];
  threshold: number;
  m: number;
}

/**
 * Resolves the j-range for a banded DP row.
 * 밴드 DP 행의 j 범위를 결정합니다.
 *
 * @param i - Current row index. 현재 행 인덱스입니다.
 * @param m - Right sequence length. 오른쪽 시퀀스 길이입니다.
 * @param bandWidth - Effective band width. 적용 밴드 폭입니다.
 * @param diagSlope - Diagonal slope. 대각선 기울기입니다.
 * @returns Row range bounds. 행 범위 경계입니다.
 */
function getRowRange(i: number, m: number, bandWidth: number, diagSlope: number): {
  start: number;
  end: number;
} {
  const center = Math.round(i * diagSlope);
  return {
    start: Math.max(1, center - bandWidth),
    end: Math.min(m, center + bandWidth),
  };
}

/**
 * Updates one DP cell.
 * DP 셀 하나를 갱신합니다.
 *
 * @param ctx - DP computation context. DP 계산 컨텍스트입니다.
 * @param i - Row index. 행 인덱스입니다.
 * @param j - Column index. 열 인덱스입니다.
 */
function updateDpCell(ctx: DpContext, i: number, j: number): void {
  const stride = ctx.m + 1;
  const upIdx = (i - 1) * stride + j;
  const leftIdx = i * stride + (j - 1);
  const diagIdx = (i - 1) * stride + (j - 1);
  let best = ctx.scores[upIdx];
  let from = DIR_UP;
  if (ctx.scores[leftIdx] > best) {
    best = ctx.scores[leftIdx];
    from = DIR_LEFT;
  }
  const sim = lineSimilarity(ctx.left[i - 1], ctx.right[j - 1], ctx.threshold);
  if (sim >= ctx.threshold) {
    const cand = ctx.scores[diagIdx] + sim;
    if (cand > best) {
      best = cand;
      from = DIR_DIAG;
    }
  }
  const curIdx = i * stride + j;
  ctx.scores[curIdx] = best;
  ctx.dirs[curIdx] = from;
}

/**
 * Backtracks DP directions into matched pairs.
 * DP 방향을 역추적하여 매칭 쌍으로 변환합니다.
 *
 * @param dirs - DP direction table. DP 방향 테이블입니다.
 * @param n - Left sequence length. 왼쪽 시퀀스 길이입니다.
 * @param m - Right sequence length. 오른쪽 시퀀스 길이입니다.
 * @param stride - Row stride. 행 보폭입니다.
 * @returns Matched pairs in order. 순서대로 매칭된 쌍입니다.
 */
function collectDpPairs(dirs: Uint8Array, n: number, m: number, stride: number): Pair[] {
  const pairs: Pair[] = [];
  let i = n;
  let j = m;
  outer: while (i > 0 && j > 0) {
    const d = dirs[i * stride + j];
    switch (d) {
      case DIR_DIAG:
        pairs.push({ leftIndex: i - 1, rightIndex: j - 1 });
        i--;
        j--;
        break;
      case DIR_UP:
        i--;
        break;
      case DIR_LEFT:
        j--;
        break;
      default:
        break outer;
    }
  }
  return pairs.reverse();
}

/**
 * Aligns two prompt line sequences with dynamic programming.
 * 동적 계획법으로 두 프롬프트 라인 시퀀스를 정렬합니다.
 *
 * @param leftOrig - Original lines. 원본 라인입니다.
 * @param rightOrig - Updated lines. 갱신된 라인입니다.
 * @param threshold - Minimum similarity threshold. 최소 유사도 임계값입니다.
 * @param bandWidth - Optional band width. 선택적 밴드 폭입니다.
 * @returns Matched line pairs. 매칭된 라인 쌍입니다.
 */
function alignByDP(
  leftOrig: PromptLine[],
  rightOrig: PromptLine[],
  threshold: number,
  bandWidth: number | null,
): Pair[] {
  const left = prepareLines(leftOrig);
  const right = prepareLines(rightOrig);
  const n = left.length;
  const m = right.length;
  const scores = new Float32Array((n + 1) * (m + 1));
  const dirs = new Uint8Array((n + 1) * (m + 1));
  const ctx: DpContext = { scores, dirs, left, right, threshold, m };
  const activeBand = resolveBandWidth(bandWidth, Math.max(n, m));
  const diagSlope = n > 0 ? m / n : 0;

  for (let i = 1; i <= n; i++) {
    let jStart = 1;
    let jEnd = m;
    if (activeBand !== null) {
      const range = getRowRange(i, m, activeBand, diagSlope);
      jStart = range.start;
      jEnd = range.end;
    }
    for (let j = jStart; j <= jEnd; j++) {
      updateDpCell(ctx, i, j);
    }
  }
  return collectDpPairs(dirs, n, m, m + 1);
}

/**
 * Builds alignment cells from anchor pairs.
 * 앵커 쌍으로부터 정렬 셀을 생성합니다.
 *
 * @param nLeft - Left line count. 왼쪽 라인 수입니다.
 * @param nRight - Right line count. 오른쪽 라인 수입니다.
 * @param pairs - Anchor pairs. 앵커 쌍입니다.
 * @returns Alignment cells. 정렬 셀입니다.
 */
function buildAlignmentFromAnchorPair(nLeft: number, nRight: number, pairs: Pair[]): PairCell[] {
  const cells: PairCell[] = [];
  const extPairs: Pair[] = [
    { leftIndex: -1, rightIndex: -1 },
    ...pairs,
    { leftIndex: nLeft, rightIndex: nRight },
  ];
  for (let k = 0; k < extPairs.length - 1; k++) {
    const curr = extPairs[k];
    const next = extPairs[k + 1];
    let i = curr.leftIndex + 1;
    let j = curr.rightIndex + 1;
    while (i < next.leftIndex && j < next.rightIndex) {
      cells.push({ leftIndex: i, rightIndex: j });
      i++;
      j++;
    }
    while (i < next.leftIndex) {
      cells.push({ leftIndex: i, rightIndex: null });
      i++;
    }
    while (j < next.rightIndex) {
      cells.push({ leftIndex: null, rightIndex: j });
      j++;
    }
    if (next.leftIndex < nLeft && next.rightIndex < nRight) {
      cells.push({ leftIndex: next.leftIndex, rightIndex: next.rightIndex });
    }
  }
  return cells;
}
