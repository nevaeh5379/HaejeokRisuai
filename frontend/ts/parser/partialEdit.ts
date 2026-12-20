/**
 * Epsilon threshold for confidence comparison
 * Ignores differences smaller than this value to handle floating-point errors
 */
const CONFIDENCE_EPSILON = 0.001;

const TYPOMAP: Record<string, string> = {
  "\u2018": "'", // '
  "\u2019": "'", // '
  "\u201C": '"', // "
  "\u201D": '"', // "
  "\u2013": "-", // –
  "\u2014": "-", // —
  "\u3000": " ",
};

export interface RangeResult {
  start: number;
  end: number;
  method:
    | "exact"
    | "anchor"
    | "fuzzy"
    | "fuzzy+eol"
    | "fuzzy+eol+snap"
    | "bigram";
  confidence: number;
}

export interface RangeResultWithContext extends RangeResult {
  lineNumber: number;
  contextBefore: string;
  contextAfter: string;
}

export interface FindRangeOptions {
  anchor?: number;
  fuzzyMaxLen?: number;
  fuzzyCutoff?: number;
  extendToEOL?: boolean;
  extendMax?: number;
  snapStartToPrevEOL?: boolean;
  snapMaxBack?: number;
  snapTrimSpaces?: boolean;
  bigramThreshold?: number;
  bigramMaxLen?: number;
  maxResults?: number;
  minConfidence?: number;
  contextLines?: number;
  contextMaxChars?: number;
}

/**
 * Converts an HTML string or element into plain text, folding ruby annotations
 * into `base(ruby)` form.
 * HTML 문자열이나 요소를 평문 텍스트로 변환하며, 루비 주석은 `base(ruby)`
 * 형태로 합칩니다.
 *
 * @param htmlOrFragment - HTML string or element. HTML 문자열 또는 요소입니다.
 * @returns Plain text content. 평문 텍스트 내용입니다.
 */
function htmlToPlain(htmlOrFragment: string | HTMLElement): string {
  let html: string;
  if (typeof htmlOrFragment === "string") {
    html = htmlOrFragment;
  } else if (htmlOrFragment.outerHTML) {
    html = htmlOrFragment.outerHTML;
  } else if (htmlOrFragment.innerHTML) {
    html = htmlOrFragment.innerHTML;
  } else {
    return "";
  }

  const div = document.createElement("div");
  div.innerHTML = html;

  // Convert ruby tags: <ruby>base<rt>ruby</rt></ruby> → "base(ruby)"
  div.querySelectorAll("ruby").forEach((rb) => {
    const cloned = rb.cloneNode(true);
    if (!(cloned instanceof HTMLElement)) return;
    cloned.querySelectorAll("rt, rp").forEach((n) => n.remove());
    const rt = rb.querySelector("rt")?.textContent || "";
    const text = `${cloned.textContent || ""}${rt ? `(${rt})` : ""}`;
    rb.replaceWith(document.createTextNode(text));
  });

  return div.textContent || "";
}

/**
 * Stage 1: Transform CBS patterns {{ruby::A::B}} → A(B) with position map
 * Maps each character back to its original position in input string
 */
/**
 * @example
 * Input:  "Hello {{ruby::漢字::かんじ}} world"
 * Output: { processed: "Hello 漢字(かんじ) world", positionMap: [0,1,2,3,4,5,6,6,7,8,9,10,...] }
 */
function transformCBSPatterns(s: string): {
  processed: string;
  positionMap: number[];
} {
  let processed = "";
  const positionMap: number[] = [];
  const rubyRegex = /\{\{ruby::([^:}]+)::([^}]+)\}\}/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = rubyRegex.exec(s)) !== null) {
    const matchStart = match.index;
    const matchEnd = matchStart + match[0].length;
    const baseText = match[1];
    const rubyText = match[2];

    for (let j = lastIndex; j < matchStart; j++) {
      processed += s[j];
      positionMap.push(j);
    }

    const baseStart = matchStart + 8;
    for (let j = 0; j < baseText.length; j++) {
      processed += baseText[j];
      positionMap.push(j === 0 ? matchStart : baseStart + j);
    }

    processed += "(";
    positionMap.push(baseStart + baseText.length);

    const rubyStart = baseStart + baseText.length + 2;
    for (let j = 0; j < rubyText.length; j++) {
      processed += rubyText[j];
      positionMap.push(rubyStart + j);
    }

    processed += ")";
    positionMap.push(matchEnd - 1);

    lastIndex = matchEnd;
  }

  for (let j = lastIndex; j < s.length; j++) {
    processed += s[j];
    positionMap.push(j);
  }

  return { processed, positionMap };
}

interface NormalizeState {
  sourceMap: number[];
  out: string[];
  map: number[];
}

/**
 * Checks whether a character is a zero-width joiner/non-joiner/mark that is
 * removed during normalization.
 * 정규화 과정에서 제거되는 제로 너비 연결자/비연결자/마크 문자인지 확인합니다.
 *
 * @param ch - Character to check. 확인할 문자입니다.
 * @returns `true` when zero-width. 제로 너비면 `true`입니다.
 */
function isZeroWidth(ch: string): boolean {
  return (ch >= "\u200B" && ch <= "\u200D") || ch === "\uFEFF";
}

/**
 * Handles CR, zero-width, NBSP, typographic, and ellipsis characters.
 * CR, 제로 너비, 공백 없는 스페이스(NBSP), 오타 대체 문자, 말줄임표를 처리합니다.
 *
 * @param ch - Current character. 현재 문자입니다.
 * @param i - Index in the source text. 원본 텍스트에서의 인덱스입니다.
 * @param text - Source text. 원본 텍스트입니다.
 * @param state - Output buffers and source map. 출력 버퍼와 소스 맵입니다.
 * @returns Characters consumed, or `null` when not a special character.
 */
function normalizeSpecialChar(
  ch: string,
  i: number,
  text: string,
  state: NormalizeState,
): number | null {
  if (ch === "\r") {
    state.out.push("\n");
    state.map.push(state.sourceMap[i]);
    return text[i + 1] === "\n" ? 2 : 1;
  }
  if (isZeroWidth(ch)) return 0;
  if (ch === "\u00A0") {
    state.out.push(" ");
    state.map.push(state.sourceMap[i]);
    return 1;
  }
  const typo = TYPOMAP[ch];
  if (typo) {
    state.out.push(typo);
    state.map.push(state.sourceMap[i]);
    return 1;
  }
  if (ch === "\u2026") {
    const basePos = state.sourceMap[i];
    state.out.push(".", ".", ".");
    state.map.push(basePos, basePos, basePos + 1);
    return 1;
  }
  return null;
}

/**
 * Trims leading/trailing spaces from normalized output and slices the map.
 * 정규화된 출력의 앞뒤 공백을 자르고 맵도 함께 슬라이스합니다.
 *
 * @param out - Normalized characters. 정규화된 문자 목록입니다.
 * @param map - Position map. 위치 맵입니다.
 * @returns Trimmed text and map. 자른 텍스트와 맵입니다.
 */
function trimNormalizedSpaces(
  out: string[],
  map: number[],
): { norm: string; map: number[] } {
  let startIdx = 0;
  while (startIdx < out.length && out[startIdx] === " ") startIdx++;

  let endIdx = out.length;
  while (endIdx > startIdx && out[endIdx - 1] === " ") endIdx--;

  const norm =
    startIdx === 0 && endIdx === out.length
      ? out.join("")
      : out.slice(startIdx, endIdx).join("");
  const finalMap =
    startIdx === 0 && endIdx === map.length ? map : map.slice(startIdx, endIdx);

  return { norm, map: finalMap };
}

/**
 * Stage 2: Normalize text (CRLF, typographic chars, zero-width chars, whitespace)
 * Maps final result back to original string positions via sourceMap
 */
function normalizeText(
  text: string,
  sourceMap: number[],
): { norm: string; map: number[] } {
  const state: NormalizeState = { sourceMap, out: [], map: [] };
  let i = 0;

  while (i < text.length) {
    const ch = text[i];
    const advance = normalizeSpecialChar(ch, i, text, state);
    if (advance !== null) {
      i += advance;
      continue;
    }

    if (ch === " " || ch === "\t") {
      const last = state.out[state.out.length - 1];
      if (state.out.length > 0 && last === " ") {
        i++;
        continue;
      }
      state.out.push(" ");
      state.map.push(sourceMap[i]);
      i++;
      continue;
    }

    state.out.push(ch);
    state.map.push(sourceMap[i]);
    i++;
  }

  return trimNormalizedSpaces(state.out, state.map);
}

/**
 * Two-stage normalization pipeline:
 * 1. Stage 1: Transform CBS patterns + create positionMap
 * 2. Stage 2: Normalize text + create final map to original positions
 */
function normalizeWithMap(s: string): { norm: string; map: number[] } {
  const stage1 = transformCBSPatterns(s);
  return normalizeText(stage1.processed, stage1.positionMap);
}

/**
 * Computes one Levenshtein DP row and returns the row minimum.
 * Levenshtein DP 한 행을 계산하고 행 최솟값을 반환합니다.
 *
 * @param a - First string. 첫 번째 문자열입니다.
 * @param b - Second string. 두 번째 문자열입니다.
 * @param i - Current row index. 현재 행 인덱스입니다.
 * @param dp - DP row buffer reused across rows. 행 사이에 재사용되는 DP 버퍼입니다.
 * @returns Minimum value in the row. 행의 최솟값입니다.
 */
function runEditDistanceRow(a: string, b: string, i: number, dp: number[]): number {
  const m = b.length;
  let prev = dp[0];
  dp[0] = i;
  let rowMin = dp[0];
  for (let j = 1; j <= m; j++) {
    const tmp = dp[j];
    const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
    dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
    prev = tmp;
    if (dp[j] < rowMin) rowMin = dp[j];
  }
  return rowMin;
}

// Fast edit distance with pruning
function fastEditDistance(a: string, b: string, cutoff: number = 30): number {
  const n = a.length;
  const m = b.length;
  if (Math.abs(n - m) > cutoff) return cutoff + 1;

  const dp: number[] = [];
  for (let j = 0; j <= m; j++) dp[j] = j;

  for (let i = 1; i <= n; i++) {
    if (runEditDistanceRow(a, b, i, dp) > cutoff) return cutoff + 1;
  }
  return dp[m];
}

interface BigramProfile {
  counts: Map<number, number>;
  total: number;
}

function buildBigramProfile(s: string): BigramProfile {
  const counts = new Map<number, number>();
  const len = s.length;

  for (let i = 0; i < len - 1; i++) {
    const k = (s.charCodeAt(i) << 16) | s.charCodeAt(i + 1);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }

  return { counts, total: Math.max(0, len - 1) };
}

/**
 * Bigram Dice coefficient similarity between two profiles.
 * 두 프로필 사이의 바이그램 Dice 계수 유사도입니다.
 *
 * @param a - First profile. 첫 번째 프로필입니다.
 * @param b - Second profile. 두 번째 프로필입니다.
 * @returns Dice coefficient in `[0, 1]`. `[0, 1]` 범위의 Dice 계수입니다.
 */
function diceFromProfiles(a: BigramProfile, b: BigramProfile): number {
  if (a.total === 0 || b.total === 0) return 0;

  const [small, large] =
    a.counts.size > b.counts.size ? [b, a] : [a, b];

  let inter = 0;
  for (const [k, ca] of small.counts) {
    const cb = large.counts.get(k);
    if (cb) inter += Math.min(ca, cb);
  }

  return (2 * inter) / (a.total + b.total);
}

// Prefix/Suffix matching score
function prefixSuffixScore(a: string, b: string): number {
  const la = a.length;
  const lb = b.length;
  const minLen = Math.min(la, lb);
  if (!minLen) return la === lb ? 1 : 0;

  let prefix = 0;
  while (prefix < minLen && a.charCodeAt(prefix) === b.charCodeAt(prefix)) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix + prefix < minLen &&
    a.charCodeAt(la - 1 - suffix) === b.charCodeAt(lb - 1 - suffix)
  ) {
    suffix++;
  }

  const maxLen = Math.max(la, lb);
  const edgeMatchCount = prefix + suffix;
  const sMax = edgeMatchCount / maxLen;
  const sMin = edgeMatchCount / minLen;
  const lengthRatio = minLen / maxLen;
  const boosted = sMax + (sMin - sMax) * lengthRatio;
  return boosted;
}

// Blended similarity: Prefix/Suffix + Bigram Dice coefficient
const PS_WEIGHT = 0.4;
const DICE_WEIGHT = 0.6;

function bigramSimilarityWithProfile(
  a: string,
  profileA: BigramProfile,
  b: string,
): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;

  const ps = prefixSuffixScore(a, b);
  const profileB = buildBigramProfile(b);
  const dice = diceFromProfiles(profileA, profileB);

  return PS_WEIGHT * ps + DICE_WEIGHT * dice;
}

type ResolvedRangeConfig = {
  maxResults: number;
  minConfidence: number;
  contextLines: number;
  contextMaxChars: number;
  anchor: number;
  fuzzyMaxLen: number;
  cutoff: number;
  extendEol: boolean;
  extendMax: number;
  snapBol: boolean;
  snapBack: number;
  snapTrim: boolean;
  bigramThreshold: number;
  bigramMaxLen: number;
};

interface RangeSearchContext {
  originalMd: string;
  mdN: string;
  mdMap: number[];
  plN: string;
  cfg: ResolvedRangeConfig;
  results: RangeResultWithContext[];
}

interface RangeOutcome {
  method: RangeResult["method"];
  confidence: number;
}

/**
 * Resolves caller options into concrete search configuration values.
 * 호출자 옵션을 구체적인 검색 설정 값으로 확정합니다.
 *
 * @param opts - Caller-provided options. 호출자가 제공한 옵션입니다.
 * @returns Resolved configuration. 확정된 설정입니다.
 */
/**
 * Returns the value when defined, otherwise the fallback.
 * 값이 정의되어 있으면 값을, 그렇지 않으면 대체값을 반환합니다.
 *
 * @param value - Possibly undefined value. 정의되지 않을 수 있는 값입니다.
 * @param fallback - Fallback value. 대체값입니다.
 * @returns Resolved value. 확정된 값입니다.
 */
function orDefault<T>(value: T | undefined, fallback: T): T {
  return value ?? fallback;
}

function resolveRangeConfig(opts: FindRangeOptions): ResolvedRangeConfig {
  return {
    maxResults: orDefault(opts.maxResults, 10),
    minConfidence: orDefault(opts.minConfidence, 0.3),
    contextLines: orDefault(opts.contextLines, 1),
    contextMaxChars: orDefault(opts.contextMaxChars, 200),
    anchor: orDefault(opts.anchor, 12),
    fuzzyMaxLen: orDefault(opts.fuzzyMaxLen, 500),
    cutoff: orDefault(opts.fuzzyCutoff, 20),
    extendEol: !!opts.extendToEOL,
    extendMax: orDefault(opts.extendMax, 5000),
    snapBol: !!opts.snapStartToPrevEOL,
    snapBack: orDefault(opts.snapMaxBack, 4),
    snapTrim: orDefault(opts.snapTrimSpaces, true),
    bigramThreshold: orDefault(opts.bigramThreshold, 0.35),
    bigramMaxLen: orDefault(opts.bigramMaxLen, 2000),
  };
}

/**
 * Maps normalized-index bounds back to original markdown positions.
 * 정규화 인덱스 범위를 원본 마크다운 위치로 되돌립니다.
 *
 * @param ctx - Search context. 검색 컨텍스트입니다.
 * @param nStart - Normalized start. 정규화된 시작 위치입니다.
 * @param nEnd - Normalized end. 정규화된 끝 위치입니다.
 * @param outcome - Method and confidence. 메서드와 신뢰도입니다.
 * @returns Mapped range. 되돌려진 범위입니다.
 */
function mapRangeOutcome(
  ctx: RangeSearchContext,
  nStart: number,
  nEnd: number,
  outcome: RangeOutcome,
): RangeResult {
  const start = ctx.mdMap[nStart];
  const end =
    nEnd - 1 < ctx.mdMap.length ? ctx.mdMap[nEnd - 1] + 1 : ctx.originalMd.length;
  return { start, end, method: outcome.method, confidence: outcome.confidence };
}

/**
 * Attaches line number and surrounding context to a range.
 * 범위에 행 번호와 주변 컨텍스트를 붙입니다.
 *
 * @param ctx - Search context. 검색 컨텍스트입니다.
 * @param range - Range to enrich. 정보를 채울 범위입니다.
 * @returns Range with context. 컨텍스트가 붙은 범위입니다.
 */
function addContextToRange(
  ctx: RangeSearchContext,
  range: RangeResult,
): RangeResultWithContext {
  const lineNumber = calculateLineNumber(ctx.originalMd, range.start);
  const context = extractContext(ctx.originalMd, range.start, range.end, {
    linesBefore: ctx.cfg.contextLines,
    linesAfter: ctx.cfg.contextLines,
    maxChars: ctx.cfg.contextMaxChars,
  });
  return {
    ...range,
    lineNumber,
    contextBefore: context.before,
    contextAfter: context.after,
  };
}

/**
 * Pushes a context-enriched range when it does not overlap recent results.
 * 최근 결과와 겹치지 않을 때 컨텍스트가 붙은 범위를 추가합니다.
 *
 * @param ctx - Search context. 검색 컨텍스트입니다.
 * @param range - Range to add. 추가할 범위입니다.
 */
function pushRangeIfDistinct(ctx: RangeSearchContext, range: RangeResult): void {
  const hasOverlap = ctx.results.some(
    (existing) =>
      Math.abs(existing.start - range.start) < ctx.plN.length * 0.3,
  );
  if (!hasOverlap) ctx.results.push(addContextToRange(ctx, range));
}

/**
 * Compares two ranges by confidence (descending) then position (ascending).
 * 두 범위를 신뢰도(내림차순) 후 위치(오름차순) 순으로 비교합니다.
 *
 * @param a - First range. 첫 번째 범위입니다.
 * @param b - Second range. 두 번째 범위입니다.
 * @returns Comparator result. 비교 결과입니다.
 */
function compareRanges(a: RangeResultWithContext, b: RangeResultWithContext): number {
  if (Math.abs(a.confidence - b.confidence) > CONFIDENCE_EPSILON) {
    return b.confidence - a.confidence;
  }
  return a.start - b.start;
}

/**
 * Keeps only the highest-confidence match per line.
 * 행별 최고 신뢰도 일치 항목만 남깁니다.
 *
 * @param matches - Matches to deduplicate. 중복 제거할 일치 항목들입니다.
 * @returns Deduplicated matches. 중복 제거된 항목들입니다.
 */
function deduplicateByLine(
  matches: RangeResultWithContext[],
): RangeResultWithContext[] {
  const byLine = new Map<number, RangeResultWithContext>();
  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    const existing = byLine.get(match.lineNumber);
    if (!existing || match.confidence > existing.confidence) {
      byLine.set(match.lineNumber, match);
    }
  }
  const deduplicated: RangeResultWithContext[] = [];
  for (const match of byLine.values()) deduplicated.push(match);
  return deduplicated;
}

/**
 * Sorts, deduplicates, and slices the final result list.
 * 최종 결과 목록을 정렬하고 중복을 제거한 뒤 자릅니다.
 *
 * @param ctx - Search context. 검색 컨텍스트입니다.
 * @returns Final results. 최종 결과입니다.
 */
function finalizeResults(ctx: RangeSearchContext): RangeResultWithContext[] {
  ctx.results.sort(compareRanges);
  return deduplicateByLine(ctx.results).slice(0, ctx.cfg.maxResults);
}

/**
 * Extends a normalized end index to the next line break, capped by `extendMax`.
 * 정규화 끝 인덱스를 다음 줄바꿈까지 확장하되 `extendMax`로 제한합니다.
 *
 * @param ctx - Search context. 검색 컨텍스트입니다.
 * @param nEnd - Normalized end. 정규화된 끝 위치입니다.
 * @returns Extended end. 확장된 끝 위치입니다.
 */
function extendRangeEnd(ctx: RangeSearchContext, nEnd: number): number {
  const nl = ctx.mdN.indexOf("\n", nEnd);
  const hardCapEnd = Math.min(ctx.mdN.length, nEnd + ctx.cfg.extendMax);
  return nl === -1 ? hardCapEnd : Math.min(nl, hardCapEnd);
}

/**
 * Snaps a normalized start index back to the previous line start.
 * 정규화 시작 인덱스를 이전 행의 시작 위치로 스냅합니다.
 *
 * @param ctx - Search context. 검색 컨텍스트입니다.
 * @param nStart - Normalized start. 정규화된 시작 위치입니다.
 * @param nEnd - Normalized end. 정규화된 끝 위치입니다.
 * @returns Snapped start. 스냅된 시작 위치입니다.
 */
function snapRangeStart(
  ctx: RangeSearchContext,
  nStart: number,
  nEnd: number,
): number {
  const scanStart = Math.max(0, nStart - ctx.cfg.snapBack);
  const local = ctx.mdN.slice(scanStart, nStart);
  const nlLocalIdx = local.lastIndexOf("\n");
  if (nlLocalIdx === -1) return nStart;

  let s = scanStart + nlLocalIdx + 1;
  if (ctx.cfg.snapTrim) {
    while (s < nStart && (ctx.mdN[s] === " " || ctx.mdN[s] === "\t")) s++;
  }
  return s < nEnd ? s : nStart;
}

/**
 * Applies EOL extension/snapping and maps a candidate position to a range.
 * EOL 확장/스냅을 적용하고 후보 위치를 범위로 매핑합니다.
 *
 * @param ctx - Search context. 검색 컨텍스트입니다.
 * @param pos - Candidate normalized position. 후보 정규화 위치입니다.
 * @param outcome - Method and confidence. 메서드와 신뢰도입니다.
 * @returns Mapped range. 매핑된 범위입니다.
 */
function extendAndMapRange(
  ctx: RangeSearchContext,
  pos: number,
  outcome: RangeOutcome,
): RangeResult {
  let nStart = pos;
  let nEnd = pos + ctx.plN.length;

  if (ctx.cfg.extendEol) {
    nEnd = extendRangeEnd(ctx, nEnd);
    if (ctx.cfg.snapBol) nStart = snapRangeStart(ctx, nStart, nEnd);
  }

  return mapRangeOutcome(ctx, nStart, nEnd, outcome);
}

/**
 * Collects exact substring matches of the normalized plain text.
 * 정규화된 평문 텍스트의 완전 일치 부분 문자열을 수집합니다.
 *
 * @param ctx - Search context. 검색 컨텍스트입니다.
 */
function collectExactMatches(ctx: RangeSearchContext): void {
  let searchPos = 0;
  while (
    ctx.results.length < ctx.cfg.maxResults &&
    searchPos <= ctx.mdN.length - ctx.plN.length
  ) {
    const idx = ctx.mdN.indexOf(ctx.plN, searchPos);
    if (idx < 0) break;
    ctx.results.push(
      addContextToRange(
        ctx,
        mapRangeOutcome(ctx, idx, idx + ctx.plN.length, {
          method: "exact",
          confidence: 1.0,
        }),
      ),
    );
    searchPos = idx + ctx.plN.length;
  }
}

/**
 * Collects anchor matches using the head/tail slices of the plain text.
 * 평문 텍스트의 앞뒤 부분 문자열을 사용해 앵커 일치를 수집합니다.
 *
 * @param ctx - Search context. 검색 컨텍스트입니다.
 */
function collectAnchorMatches(ctx: RangeSearchContext): void {
  const n = Math.max(8, Math.min(ctx.cfg.anchor, Math.floor(ctx.plN.length / 3)));
  if (ctx.plN.length < n * 2) return;

  const head = ctx.plN.slice(0, n);
  const tail = ctx.plN.slice(-n);
  let headPos = ctx.mdN.indexOf(head, 0);

  while (ctx.results.length < ctx.cfg.maxResults && headPos >= 0) {
    const tailPos = ctx.mdN.indexOf(tail, headPos + head.length);
    if (tailPos < 0) {
      headPos = ctx.mdN.indexOf(head, headPos + 1);
      continue;
    }
    const confidence = Math.min(0.95, 0.7 + ((n * 2) / ctx.plN.length) * 0.25);
    if (confidence >= ctx.cfg.minConfidence) {
      ctx.results.push(
        addContextToRange(
          ctx,
          mapRangeOutcome(ctx, headPos, tailPos + n, {
            method: "anchor",
            confidence,
          }),
        ),
      );
    }
    headPos = tailPos + n;
  }
}

interface CandidateStrategy {
  evaluate: (pos: number) => number;
  accepts: (score: number) => boolean;
  isBetter: (candidate: number, existing: number) => boolean;
}

/**
 * Scans the normalized markdown at a fixed step and collects accepted candidates.
 * 고정 간격으로 정규화 마크다운을 훑어 승인된 후보를 수집합니다.
 *
 * @param ctx - Search context. 검색 컨텍스트입니다.
 * @param step - Scan step. 스캔 간격입니다.
 * @param strategy - Acceptance strategy. 승인 전략입니다.
 * @param stopEarly - Early-stop check on collected candidates. 수집 후보에 대한 조기 종료 판단입니다.
 * @returns Candidate positions mapped to scores. 점수에 매핑된 후보 위치들입니다.
 */
function scanCandidates(
  ctx: RangeSearchContext,
  step: number,
  strategy: CandidateStrategy,
  stopEarly: (score: number, count: number) => boolean,
): Map<number, number> {
  const candidates = new Map<number, number>();
  for (let i = 0; i + ctx.plN.length <= ctx.mdN.length; i += step) {
    const score = strategy.evaluate(i);
    if (!strategy.accepts(score)) continue;
    candidates.set(i, score);
    if (stopEarly(score, candidates.size)) break;
  }
  return candidates;
}

/**
 * Refines a candidate position within a local window around it.
 * 후보 위치 주변 로컬 창에서 후보를 정제합니다.
 *
 * @param ctx - Search context. 검색 컨텍스트입니다.
 * @param candidates - Collected candidates. 수집된 후보들입니다.
 * @param i - Position to refine. 정제할 위치입니다.
 * @param strategy - Acceptance strategy. 승인 전략입니다.
 */
function refineCandidate(
  ctx: RangeSearchContext,
  candidates: Map<number, number>,
  i: number,
  strategy: CandidateStrategy,
): void {
  const score = strategy.evaluate(i);
  if (!strategy.accepts(score)) return;
  const existing = candidates.get(i);
  if (!existing || strategy.isBetter(score, existing)) {
    candidates.set(i, score);
  }
}

/**
 * Densely re-checks positions around every collected candidate.
 * 수집된 모든 후보 주변 위치를 조밀하게 다시 검사합니다.
 *
 * @param ctx - Search context. 검색 컨텍스트입니다.
 * @param candidates - Collected candidates. 수집된 후보들입니다.
 * @param step - Original scan step. 원래 스캔 간격입니다.
 * @param strategy - Acceptance strategy. 승인 전략입니다.
 */
function refineCandidates(
  ctx: RangeSearchContext,
  candidates: Map<number, number>,
  step: number,
  strategy: CandidateStrategy,
): void {
  const refinedPositions = new Set<number>();
  const initialCandidates = Array.from(candidates.keys());
  for (let c = 0; c < initialCandidates.length; c++) {
    const candPos = initialCandidates[c];
    const refineStart = Math.max(0, candPos - Math.floor(step / 2));
    const refineEnd = Math.min(
      ctx.mdN.length - ctx.plN.length,
      candPos + Math.floor(step / 2),
    );

    for (let i = refineStart; i <= refineEnd; i++) {
      if (refinedPositions.has(i) || candidates.has(i)) continue;
      refinedPositions.add(i);
      refineCandidate(ctx, candidates, i, strategy);
    }
  }
}

/**
 * Ranks candidates by confidence and keeps the top slice above the minimum.
 * 후보를 신뢰도순으로 정렬해 최소 값 이상의 상위 항목만 남깁니다.
 *
 * @param candidates - Collected candidates. 수집된 후보들입니다.
 * @param confidenceOf - Score-to-confidence conversion. 점수를 신뢰도로 바꾸는 함수입니다.
 * @param minConfidence - Minimum confidence. 최소 신뢰도입니다.
 * @param limit - Maximum results. 최대 결과 수입니다.
 * @returns Top candidates with confidence. 신뢰도가 붙은 상위 후보들입니다.
 */
function topCandidates(
  candidates: Map<number, number>,
  confidenceOf: (score: number) => number,
  minConfidence: number,
  limit: number,
): Array<{ pos: number; score: number }> {
  const scored: Array<{ pos: number; score: number }> = [];
  for (const [pos, value] of candidates) {
    const confidence = confidenceOf(value);
    if (confidence >= minConfidence) {
      scored.push({ pos, score: confidence });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

/**
 * Chooses the fuzzy method label based on EOL/snap configuration.
 * EOL/스냅 설정에 따라 퍼지 메서드 레이블을 결정합니다.
 *
 * @param cfg - Resolved configuration. 확정된 설정입니다.
 * @returns Method label. 메서드 레이블입니다.
 */
function fuzzyMethodLabel(cfg: ResolvedRangeConfig): RangeResult["method"] {
  if (!cfg.extendEol) return "fuzzy";
  if (cfg.snapBol) return "fuzzy+eol+snap";
  return "fuzzy+eol";
}

/**
 * Collects fuzzy edit-distance matches and pushes the top candidates.
 * 편집 거리 기반 퍼지 일치를 수집해 상위 후보를 추가합니다.
 *
 * @param ctx - Search context. 검색 컨텍스트입니다.
 */
function collectFuzzyMatches(ctx: RangeSearchContext): void {
  const step = Math.max(1, Math.min(8, Math.floor(ctx.plN.length / 20)));
  const threshold = Math.max(5, Math.floor(ctx.plN.length * 0.15));
  const method = fuzzyMethodLabel(ctx.cfg);
  const strategy: CandidateStrategy = {
    evaluate: (pos) =>
      fastEditDistance(ctx.plN, ctx.mdN.slice(pos, pos + ctx.plN.length), ctx.cfg.cutoff),
    accepts: (score) => score <= threshold,
    isBetter: (candidate, existing) => candidate < existing,
  };

  const candidates = scanCandidates(
    ctx,
    step,
    strategy,
    (score, count) => 1 - score / threshold >= 0.9 && count >= ctx.cfg.maxResults,
  );
  refineCandidates(ctx, candidates, step, strategy);

  const tops = topCandidates(
    candidates,
    (score) => Math.max(0, 1 - score / threshold),
    ctx.cfg.minConfidence,
    ctx.cfg.maxResults,
  );
  for (const { pos, score } of tops) {
    pushRangeIfDistinct(ctx, extendAndMapRange(ctx, pos, { method, confidence: score }));
  }
}

/**
 * Collects bigram-similarity matches and pushes the top candidates.
 * 바이그램 유사도 기반 일치를 수집해 상위 후보를 추가합니다.
 *
 * @param ctx - Search context. 검색 컨텍스트입니다.
 */
function collectBigramMatches(ctx: RangeSearchContext): void {
  const step = Math.max(1, Math.floor(ctx.plN.length / 10));
  const profile = buildBigramProfile(ctx.plN);
  const strategy: CandidateStrategy = {
    evaluate: (pos) =>
      bigramSimilarityWithProfile(
        ctx.plN,
        profile,
        ctx.mdN.slice(pos, pos + ctx.plN.length),
      ),
    accepts: (score) => score >= ctx.cfg.bigramThreshold,
    isBetter: (candidate, existing) => candidate > existing,
  };

  const candidates = scanCandidates(
    ctx,
    step,
    strategy,
    (score, count) => score >= 0.9 && count >= ctx.cfg.maxResults,
  );
  refineCandidates(ctx, candidates, step, strategy);

  const tops = topCandidates(
    candidates,
    (score) => score,
    ctx.cfg.minConfidence,
    ctx.cfg.maxResults,
  );
  for (const { pos, score } of tops) {
    pushRangeIfDistinct(ctx, extendAndMapRange(ctx, pos, { method: "bigram", confidence: score }));
  }
}

/**
 * Creates the shared search context for all matching stages.
 * 모든 매칭 단계가 공유하는 검색 컨텍스트를 만듭니다.
 *
 * @param originalMd - Original markdown. 원본 마크다운입니다.
 * @param plainText - Plain text to find. 찾을 평문 텍스트입니다.
 * @param opts - Caller options. 호출자 옵션입니다.
 * @returns Search context. 검색 컨텍스트입니다.
 */
function createRangeSearch(
  originalMd: string,
  plainText: string,
  opts: FindRangeOptions,
): RangeSearchContext {
  const { norm: mdN, map: mdMap } = normalizeWithMap(originalMd);
  const { norm: plN } = normalizeWithMap(plainText);
  return {
    originalMd,
    mdN,
    mdMap,
    plN,
    cfg: resolveRangeConfig(opts),
    results: [],
  };
}

/**
 * Find all matching ranges in original markdown for given plain text
 * Tries multiple strategies: exact, anchor, fuzzy, and bigram matching
 */
export function findAllOriginalRangesFromText(
  originalMd: string,
  plainText: string,
  opts: FindRangeOptions = {},
): RangeResultWithContext[] {
  if (!plainText) return [];

  const ctx = createRangeSearch(originalMd, plainText, opts);

  collectExactMatches(ctx);
  if (ctx.results.length > 0) return finalizeResults(ctx);

  collectAnchorMatches(ctx);
  if (ctx.results.length > 0) return finalizeResults(ctx);

  if (ctx.plN.length <= ctx.cfg.fuzzyMaxLen) {
    collectFuzzyMatches(ctx);
    if (ctx.results.length > 0) return finalizeResults(ctx);
  }

  if (
    ctx.plN.length > ctx.cfg.fuzzyMaxLen ||
    ctx.plN.length <= ctx.cfg.bigramMaxLen
  ) {
    collectBigramMatches(ctx);
  }

  return finalizeResults(ctx);
}

/**
 * Find all matching ranges for rendered HTML block
 * Converts HTML to plain text, then delegates to findAllOriginalRangesFromText
 */
export function findAllOriginalRangesFromHtml(
  originalMd: string,
  replacedHtml: string | HTMLElement,
  opts: FindRangeOptions = {},
): RangeResultWithContext[] {
  const plain = htmlToPlain(replacedHtml);
  if (!plain) return [];
  return findAllOriginalRangesFromText(originalMd, plain, opts);
}

export function replaceRange(
  original: string,
  range: RangeResult,
  newText: string,
): string {
  return original.slice(0, range.start) + newText + original.slice(range.end);
}

function calculateLineNumber(text: string, position: number): number {
  let line = 1;
  for (let i = 0; i < position && i < text.length; i++) {
    if (text[i] === "\n") line++;
  }

  return line;
}

interface ContextWindow {
  linesBefore: number;
  linesAfter: number;
  maxChars: number;
}

/**
 * Scans backwards for non-empty content lines and returns the context start.
 * 역방향으로 비어 있지 않은 내용 행을 찾아 컨텍스트 시작 위치를 반환합니다.
 *
 * @param text - Full text. 전체 텍스트입니다.
 * @param start - Match start position. 일치 시작 위치입니다.
 * @param linesBefore - Desired content lines. 원하는 내용 행 수입니다.
 * @returns Start index of the context window. 컨텍스트 창의 시작 인덱스입니다.
 */
function collectBackLines(text: string, start: number, linesBefore: number): number {
  let pos = start;
  let contentLinesFound = 0;
  let beforeStart = start;

  while (pos > 0) {
    const newline = text.lastIndexOf("\n", pos - 1);
    const lineStart = newline + 1;
    const lineContent = text.slice(lineStart, pos);

    if (lineContent.trim().length > 0) {
      contentLinesFound++;
      if (contentLinesFound >= linesBefore) return lineStart;
    }

    beforeStart = lineStart;
    pos = newline;
  }

  return beforeStart;
}

/**
 * Scans forwards for non-empty content lines and returns the context end.
 * 정방향으로 비어 있지 않은 내용 행을 찾아 컨텍스트 끝 위치를 반환합니다.
 *
 * @param text - Full text. 전체 텍스트입니다.
 * @param end - Match end position. 일치 끝 위치입니다.
 * @param linesAfter - Desired content lines. 원하는 내용 행 수입니다.
 * @returns End index of the context window. 컨텍스트 창의 끝 인덱스입니다.
 */
function collectAfterLines(text: string, end: number, linesAfter: number): number {
  let pos = end;
  let contentLinesFound = 0;
  let afterEnd = end;

  while (pos <= text.length) {
    const newline = text.indexOf("\n", pos);
    const lineEnd = newline === -1 ? text.length : newline;
    const lineContent = text.slice(pos, lineEnd);

    if (lineContent.trim().length > 0) {
      contentLinesFound++;
      afterEnd = lineEnd;
      if (contentLinesFound >= linesAfter) return lineEnd;
    } else {
      afterEnd = lineEnd;
    }

    pos = lineEnd + 1;
    if (lineEnd === text.length) break;
  }

  return afterEnd;
}

/**
 * Extract context before/after match position
 * Empty lines are skipped; only lines with content are counted
 */
function extractContext(
  text: string,
  start: number,
  end: number,
  window: ContextWindow,
): { before: string; after: string } {
  const beforeStart = collectBackLines(text, start, window.linesBefore);
  let before = text.slice(beforeStart, start).trim();
  if (before.length > window.maxChars) {
    before = "..." + before.slice(-window.maxChars);
  }

  const afterEnd = collectAfterLines(text, end, window.linesAfter);
  let after = text.slice(end, afterEnd).trim();
  if (after.length > window.maxChars) {
    after = after.slice(0, window.maxChars) + "...";
  }

  return { before, after };
}

export const EDITABLE_BLOCK_SELECTORS = [
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "span",
  "ul",
  "ol",
  "blockquote",
  "pre",
  "div",
];