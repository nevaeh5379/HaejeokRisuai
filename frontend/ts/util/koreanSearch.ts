import {
  getChoseong,
  disassemble,
  convertQwertyToHangul,
  romanize,
} from "es-hangul";

const CHOSEONG_LIST: readonly string[] = [
  "ㄱ",
  "ㄲ",
  "ㄴ",
  "ㄷ",
  "ㄸ",
  "ㄹ",
  "ㅁ",
  "ㅂ",
  "ㅃ",
  "ㅅ",
  "ㅆ",
  "ㅇ",
  "ㅈ",
  "ㅉ",
  "ㅊ",
  "ㅋ",
  "ㅌ",
  "ㅍ",
  "ㅎ",
];

const HANGUL_BASE = 0xac00;
const HANGUL_END = 0xd7a3;
const JONGSEONG_COUNT = 28;
const JUNGSEONG_COUNT = 21;

const BATCHIM_EXPANSIONS = new Map<number, number[]>([
  [1, [1, 2, 3]], // ㄱ, ㄲ, ㄳ
  [4, [4, 5, 6]], // ㄴ, ㄵ, ㄶ
  [8, [8, 9, 10, 11, 12, 13, 14, 15]], // ㄹ and compounds
  [17, [17, 18]], // ㅂ, ㅄ
  [19, [19, 20]], // ㅅ, ㅆ
]);

/**
 * Escapes characters with special meaning in RegExp.
 */
function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Creates a regular expression pattern for a single character in Korean search.
 * Handles choseong (e.g. `'ㄱ'` → `[ㄱ가-깋]`), in-progress syllables (e.g. `'호'` → `[호-홓]`),
 * and standard characters.
 * 한국어 검색에서 단일 문자에 대한 정규식 패턴을 생성함.
 * 초성(예: `'ㄱ'` → `[ㄱ가-깋]`), 조합 중인 음절(예: `'호'` → `[호-홓]`), 일반 문자를 처리함.
 */
function charToPattern(ch: string, isLastChar: boolean): string {
  const code = ch.charCodeAt(0);

  // 1. Compatibility Choseong (ㄱ-ㅎ)
  const choseongIndex = CHOSEONG_LIST.indexOf(ch);
  if (choseongIndex !== -1) {
    const startCode =
      HANGUL_BASE + choseongIndex * JUNGSEONG_COUNT * JONGSEONG_COUNT;
    const endCode = startCode + JUNGSEONG_COUNT * JONGSEONG_COUNT - 1;
    const startChar = String.fromCharCode(startCode);
    const endChar = String.fromCharCode(endCode);
    return `[${ch}${startChar}-${endChar}]`;
  }

  // 2. Hangul Syllables (가-힣)
  if (code >= HANGUL_BASE && code <= HANGUL_END) {
    const jongseongIndex = (code - HANGUL_BASE) % JONGSEONG_COUNT;

    // If it has no batchim (e.g. '호'), match all 28 possible batchim syllables ('호'~'홓')
    if (jongseongIndex === 0) {
      const startChar = ch;
      const endChar = String.fromCharCode(code + JONGSEONG_COUNT - 1);
      return `[${startChar}-${endChar}]`;
    }

    // If it's the last character and has a batchim that can form a compound batchim
    if (isLastChar) {
      const extraIndices = BATCHIM_EXPANSIONS.get(jongseongIndex);
      if (extraIndices && extraIndices.length > 1) {
        const baseSyllableWithoutBatchim = code - jongseongIndex;
        const chars = extraIndices.map((idx) =>
          String.fromCharCode(baseSyllableWithoutBatchim + idx),
        );
        return `(?:${chars.join("|")})`;
      }
    }

    return escapeRegExp(ch);
  }

  // 3. Whitespace
  if (/\s/.test(ch)) return "\\s*";

  // 4. Other characters
  return escapeRegExp(ch);
}

/**
 * Builds a Korean search RegExp from a query string.
 * Supports flexible whitespace and in-progress syllable / choseong matching.
 */
export function buildKoreanSearchRegex(
  query: string,
  flags = "i",
): RegExp | null {
  const trimmed = query.trim();
  if (!trimmed) return null;

  const chars = Array.from(trimmed);
  const patterns: string[] = [];

  for (let i = 0; i < chars.length; i++) {
    const isLast = i === chars.length - 1;
    const pattern = charToPattern(chars[i], isLast);
    patterns.push(pattern);
  }

  // Allow optional spaces between characters
  const regexStr = patterns.join("\\s*");
  try {
    return new RegExp(regexStr, flags);
  } catch {
    return null;
  }
}

/**
 * Normalizes phonetic variants between English and Korean Romanization
 * (e.g. l/r, soft/hard c/k, sh/s, ee/i, oo/u, double consonants, loanword filler vowels).
 */
export function normalizePhonetic(str: string): string {
  return str
    .toLowerCase()
    .replace(/[\s\-_.]+/g, "")
    .replace(/c(?=[eiy])/g, "s") // soft c -> s (e.g. Alice -> Alise)
    .replace(/c/g, "k") // hard c -> k (e.g. Cat -> Kat)
    .replace(/q/g, "k")
    .replace(/r/g, "l") // r and l interchangeability
    .replace(/sh/g, "s") // sh -> s (Shiroko -> Siroko)
    .replace(/z/g, "j") // z -> j
    .replace(/oo/g, "u") // oo -> u
    .replace(/ee/g, "i") // ee -> i
    .replace(/ae/g, "a") // ae -> a (e.g. aelriseu / Alice)
    .replace(/eu$/g, "") // trailing 'eu' in Korean loanword endings
    .replace(/e$/g, "") // trailing silent 'e' in English words (e.g. Alice -> Alis)
    .replace(/ng$/g, "n") // trailing ng/n variance (Meguming -> Megumin)
    .replace(/([a-z])\1+/g, "$1"); // collapse double consonants (ll -> l, ss -> s, etc.)
}

export interface MatchResult {
  matched: boolean;
  score: number;
  isQwertyConverted?: boolean;
  isRomanized?: boolean;
}

/**
 * Normalized strings shared by every matching strategy.
 * 모든 매칭 전략이 공유하는 정규화된 문자열 모음.
 */
interface KoreanMatchContext {
  target: string;
  targetNorm: string;
  targetLower: string;
  targetNoSpace: string;
  queryNorm: string;
  queryLower: string;
  queryNoSpace: string;
}

type KoreanMatchStrategy = (context: KoreanMatchContext) => MatchResult | null;

/**
 * Matches exact, prefix, substring, and whitespace-insensitive equality.
 * 완전 일치, 접두어, 부분 문자열, 공백 무시 일치를 매칭함.
 */
function matchBasic(context: KoreanMatchContext): MatchResult | null {
  if (context.targetLower === context.queryLower)
    {return { matched: true, score: 1000 };}
  if (context.targetLower.startsWith(context.queryLower))
    {return { matched: true, score: 800 };}
  if (context.targetLower.includes(context.queryLower))
    {return { matched: true, score: 600 };}
  if (context.targetNoSpace.includes(context.queryNoSpace))
    {return { matched: true, score: 550 };}
  return null;
}

/**
 * Matches with the dynamic Korean search regex, rewarding prefix hits.
 * 동적 한글 검색 정규식으로 매칭하며 접두어 일치를 보상함.
 */
function matchRegex(context: KoreanMatchContext): MatchResult | null {
  const regex = buildKoreanSearchRegex(context.queryLower);
  if (!regex || !regex.test(context.targetNorm)) return null;
  const isStart = regex.test(
    context.targetNorm.slice(0, Math.max(context.queryLower.length + 2, 4)),
  );
  return { matched: true, score: isStart ? 500 : 450 };
}

/**
 * Matches Jamo-disassembled forms via es-hangul disassemble.
 * es-hangul의 disassemble로 자모 분해 형태를 매칭함.
 */
function matchJamo(context: KoreanMatchContext): MatchResult | null {
  try {
    const targetDisassembled = disassemble(context.targetLower).replace(
      /\s+/g,
      "",
    );
    const queryDisassembled = disassemble(context.queryLower).replace(
      /\s+/g,
      "",
    );
    if (
      !queryDisassembled ||
      !targetDisassembled.includes(queryDisassembled)
    )
      {return null;}
    const isStart = targetDisassembled.startsWith(queryDisassembled);
    return { matched: true, score: isStart ? 420 : 380 };
  } catch {
    // Fallthrough if disassemble fails on unusual characters
    return null;
  }
}

/**
 * Matches pure choseong substrings via es-hangul getChoseong.
 * es-hangul의 getChoseong으로 순수 초성 부분 문자열을 매칭함.
 */
function matchChoseong(context: KoreanMatchContext): MatchResult | null {
  try {
    const targetChoseong = getChoseong(context.targetLower, {
      keepNonHangul: true,
    }).replace(/\s+/g, "");
    if (
      !targetChoseong ||
      !targetChoseong.includes(context.queryNoSpace)
    )
      {return null;}
    const isStart = targetChoseong.startsWith(context.queryNoSpace);
    return { matched: true, score: isStart ? 400 : 350 };
  } catch {
    // Fallthrough
    return null;
  }
}

/**
 * Compares phonetically normalized target and romanized query strings.
 * 음운 정규화된 대상과 로마자 쿼리 문자열을 비교함.
 */
function matchPhonetic(
  context: KoreanMatchContext,
  romanizedQuery: string,
): MatchResult | null {
  const phonTarget = normalizePhonetic(context.targetNoSpace);
  const phonQuery = normalizePhonetic(romanizedQuery);
  if (!phonTarget || !phonQuery) return null;
  if (phonTarget === phonQuery)
    {return { matched: true, score: 460, isRomanized: true };}
  if (phonTarget.startsWith(phonQuery))
    {return { matched: true, score: 420, isRomanized: true };}
  if (phonTarget.includes(phonQuery))
    {return { matched: true, score: 380, isRomanized: true };}
  return null;
}

/**
 * Matches a romanized candidate against the target with equality checks.
 * 로마자화 후보를 대상과 동등성 검사로 매칭함.
 */
function matchRomanizedCandidate(
  context: KoreanMatchContext,
  romanizedQuery: string,
): MatchResult | null {
  if (context.targetNoSpace === romanizedQuery)
    {return { matched: true, score: 480, isRomanized: true };}
  if (context.targetNoSpace.startsWith(romanizedQuery))
    {return { matched: true, score: 440, isRomanized: true };}
  if (context.targetNoSpace.includes(romanizedQuery))
    {return { matched: true, score: 400, isRomanized: true };}
  return matchPhonetic(context, romanizedQuery);
}

/**
 * Matches Hangul queries through their romanization (`"아로나"` → `"Arona"`).
 * 한글 쿼리를 로마자화를 통해 매칭함 (`"아로나"` → `"Arona"`).
 */
function matchRomanized(context: KoreanMatchContext): MatchResult | null {
  if (!/[가-힣]/.test(context.queryNorm)) return null;
  try {
    const romanizedQuery = romanize(context.queryNorm)
      .toLowerCase()
      .replace(/\s+/g, "");
    if (!romanizedQuery) return null;
    return matchRomanizedCandidate(context, romanizedQuery);
  } catch {
    // Fallthrough
    return null;
  }
}

/**
 * Falls back to QWERTY-to-Hangul conversion (`"fltn"` → `"리수"`).
 * QWERTY-한글 변환으로 대체함 (`"fltn"` → `"리수"`).
 */
function matchQwerty(context: KoreanMatchContext): MatchResult | null {
  if (!/[a-zA-Z]/.test(context.queryNorm)) return null;
  try {
    const convertedQuery = convertQwertyToHangul(context.queryNorm);
    if (!convertedQuery || convertedQuery === context.queryNorm) return null;
    const subResult = matchKoreanText(context.target, convertedQuery);
    if (!subResult.matched) return null;
    return {
      matched: true,
      score: Math.max(subResult.score - 150, 200),
      isQwertyConverted: true,
    };
  } catch {
    // Fallthrough
    return null;
  }
}

const KOREAN_MATCH_STRATEGIES: readonly KoreanMatchStrategy[] = [
  matchBasic,
  matchRegex,
  matchJamo,
  matchChoseong,
  matchRomanized,
  matchQwerty,
];

/**
 * Matches a single target string against a search query with scoring.
 * Higher score indicates a better/closer match.
 */
export function matchKoreanText(
  target: string | undefined | null,
  query: string,
): MatchResult {
  if (!target) return { matched: false, score: 0 };

  const targetNorm = target.normalize("NFC").trim();
  const queryNorm = query.normalize("NFC").trim();
  if (!queryNorm) return { matched: true, score: 0 };

  const targetLower = targetNorm.toLowerCase();
  const queryLower = queryNorm.toLowerCase();
  const context: KoreanMatchContext = {
    target,
    targetNorm,
    targetLower,
    targetNoSpace: targetLower.replace(/[\s\-_]+/g, ""),
    queryNorm,
    queryLower,
    queryNoSpace: queryLower.replace(/[\s\-_]+/g, ""),
  };

  for (const strategy of KOREAN_MATCH_STRATEGIES) {
    const result = strategy(context);
    if (result) return result;
  }

  return { matched: false, score: 0 };
}

/**
 * Finds the best weighted tag score for the query.
 * 쿼리에 대해 가중치가 적용된 최고의 태그 점수를 찾음.
 */
function bestTagMatch(
  tags: string[] | undefined,
  q: string,
): { score: number; matched: boolean } {
  if (!Array.isArray(tags)) return { score: 0, matched: false };
  let bestTagScore = 0;
  let tagMatched = false;
  for (const tag of tags) {
    const res = matchKoreanText(tag, q);
    if (res.matched && res.score * 0.7 > bestTagScore) {
      bestTagScore = res.score * 0.7;
      tagMatched = true;
    }
  }
  return { score: bestTagScore, matched: tagMatched };
}

/**
 * Evaluates whether a character matches the query across its name, creator, and tags,
 * and calculates an overall relevance score.
 */
export function matchCharacterKorean(
  char: { name?: string; creator?: string; tags?: string[] },
  query: string,
): MatchResult {
  const q = query.trim();
  if (!q) return { matched: true, score: 0 };

  // Check name (highest weight: 1.0)
  const nameResult = matchKoreanText(char.name, q);

  // Check creator (weight: 0.6)
  const creatorResult = matchKoreanText(char.creator, q);
  const creatorScore = creatorResult.matched ? creatorResult.score * 0.6 : 0;

  // Check tags (weight: 0.7)
  const tagResult = bestTagMatch(char.tags, q);

  const isMatched =
    nameResult.matched || creatorResult.matched || tagResult.matched;
  if (!isMatched) return { matched: false, score: 0 };

  const finalScore = Math.max(nameResult.score, creatorScore, tagResult.score);
  return {
    matched: true,
    score: finalScore,
    isQwertyConverted:
      nameResult.isQwertyConverted || creatorResult.isQwertyConverted,
    isRomanized: nameResult.isRomanized || creatorResult.isRomanized,
  };
}
