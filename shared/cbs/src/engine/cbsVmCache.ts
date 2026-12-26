import { compileCbsTemplate, type CompiledProgram } from "./cbsCompiler";

const HOT_TEMPLATE_MAX_LEN = 262144;
const HOT_TEMPLATE_MAX_BYTES = 524288;
const HOT_SEEN_MAX_ENTRIES = 64;
const HOT_COMPILED_MAX_ENTRIES = 32;
const seenHotTemplates = new Set<string>();
const compiledTemplateCache = new Map<string, CompiledProgram | null>();
let compiledTemplateCacheBytes = 0;

const HOT_BLOCK_MAX_LEN = 16384;
const HOT_BLOCK_SEEN_MAX = 512;
const HOT_BLOCK_MAX_TOTAL_BYTES = 262144;
const seenHotBlocks = new Set<string>();
export const compiledBlockCache = new Map<string, CompiledProgram | null>();
let compiledBlockCacheBytes = 0;

const UTF16_DECODER =
  typeof TextDecoder !== "undefined" ? new TextDecoder("utf-16le") : null;
let hotCharBuf = new Uint16Array(4096);
let hotCharLen = 0;

/**
 * Returns the current cursor offset in `hotCharBuf`.
 * `hotCharBuf`의 현재 커서 오프셋을 반환함.
 *
 * @returns Current length. 현재 길이.
 */
export function getHotCharLen(): number {
  return hotCharLen;
}

/**
 * Restores `hotCharBuf` cursor to `base`, shrinking oversized buffers back to
 * 4096 code units when returning to top level.
 * `hotCharBuf` 커서를 `base`로 복원하며, 최상위 복귀 시 과대 확장된 버퍼를
 * 4096 코드 유닛으로 되돌림.
 *
 * @param base - Saved cursor offset. 저장된 커서 오프셋.
 */
export function restoreHotCharLen(base: number): void {
  hotCharLen = base;
  if (base === 0 && hotCharBuf.length > 65536) {
    hotCharBuf = new Uint16Array(4096);
  }
}

/**
 * Appends `text` into the reusable UTF-16 code-unit buffer `hotCharBuf` with
 * zero JS array growth or ConsString allocation.
 * JS 배열 확장이나 ConsString 할당 없이 `text`를 재사용 UTF-16 코드 유닛 버퍼
 * `hotCharBuf`에 추가함.
 *
 * @param text - Non-empty text chunk. 비어 있지 않은 텍스트 청크.
 */
export function appendToHotCharBuf(text: string): void {
  const n = text.length;
  if (n === 0) return;
  const needed = hotCharLen + n;
  if (needed > hotCharBuf.length) {
    const grown = new Uint16Array(Math.max(hotCharBuf.length * 2, needed));
    grown.set(hotCharBuf);
    hotCharBuf = grown;
  }
  const buf = hotCharBuf;
  let pos = hotCharLen;
  for (let i = 0; i < n; i++) buf[pos++] = text.charCodeAt(i);
  hotCharLen = pos;
}

/**
 * Decodes `hotCharBuf[base..hotCharLen)` into a single flat JS string.
 * `hotCharBuf[base..hotCharLen)`를 단일 평탄 JS 문자열로 디코딩함.
 *
 * @param base - Start offset in `hotCharBuf`. `hotCharBuf` 시작 오프셋.
 * @returns Decoded output string. 디코딩된 출력 문자열.
 */
export function decodeHotCharBuf(base: number): string {
  const len = hotCharLen - base;
  if (len <= 0) return "";
  if (UTF16_DECODER !== null) {
    return UTF16_DECODER.decode(hotCharBuf.subarray(base, hotCharLen));
  }
  let out = "";
  for (let i = base; i < hotCharLen; i += 4096) {
    const end = Math.min(i + 4096, hotCharLen);
    out += String.fromCharCode(...hotCharBuf.subarray(i, end));
  }
  return out;
}

/**
 * Inserts a compiled block into the byte-bounded global hot block cache,
 * evicting the oldest entries when `HOT_BLOCK_MAX_TOTAL_BYTES` would be exceeded.
 * `HOT_BLOCK_MAX_TOTAL_BYTES`를 초과하면 가장 오래된 항목을 제거하며
 * 컴파일된 블록을 바이트 제한 전역 핫 블록 캐시에 저장함.
 *
 * @param code - Block source string. 블록 소스 문자열.
 * @param prog - Compiled program or `null`. 컴파일된 프로그램 또는 `null`.
 */
function storeHotBlock(code: string, prog: CompiledProgram | null): void {
  const cost = code.length;
  while (
    compiledBlockCache.size > 0 &&
    compiledBlockCacheBytes + cost > HOT_BLOCK_MAX_TOTAL_BYTES
  ) {
    const oldest = compiledBlockCache.keys().next().value;
    if (oldest === undefined) break;
    compiledBlockCache.delete(oldest);
    compiledBlockCacheBytes -= oldest.length;
  }
  compiledBlockCache.set(code, prog);
  compiledBlockCacheBytes += cost;
}

/**
 * Records a first-seen block source in `seenHotBlocks` or promotes a
 * second-seen block into `compiledBlockCache`.
 * 처음 본 블록 소스를 `seenHotBlocks`에 기록하거나 두 번째 본 블록을
 * `compiledBlockCache`로 승격함.
 *
 * @param code - Block source string. 블록 소스 문자열.
 * @param prog - Compiled program or `null`. 컴파일된 프로그램 또는 `null`.
 */
function promoteOrRecordHotBlock(
  code: string,
  prog: CompiledProgram | null,
): void {
  if (seenHotBlocks.has(code)) {
    storeHotBlock(code, prog);
    return;
  }
  if (seenHotBlocks.size >= HOT_BLOCK_SEEN_MAX) {
    const oldest = seenHotBlocks.values().next().value;
    if (oldest !== undefined) seenHotBlocks.delete(oldest);
  }
  seenHotBlocks.add(code);
}

/**
 * Resolves a compiled program for a dynamically executed `#each` code block,
 * using the session map first and promoting repeatedly executed blocks into
 * the byte-bounded 2-hit global cache.
 * 동적으로 실행되는 `#each` 코드 블록의 컴파일된 프로그램을 세션 맵에서 먼저
 * 조회하고, 반복 실행되는 블록은 바이트 제한 2회 히트 전역 캐시로 승격함.
 *
 * @param code - Trimmed CBS code block string. 공백 정리된 CBS 코드 블록 문자열.
 * @param sessionBlocks - Per-session block compilation cache. 세션별 블록 컴파일 캐시.
 * @returns Compiled program or `null`. 컴파일된 프로그램 또는 `null`.
 */
export function getOrCompileBlock(
  code: string,
  sessionBlocks: Map<string, CompiledProgram | null>,
): CompiledProgram | null {
  const sessionHit = sessionBlocks.get(code);
  if (sessionHit !== undefined) return sessionHit;

  const isCacheable = code.length <= HOT_BLOCK_MAX_LEN;
  if (isCacheable) {
    const globalHit = compiledBlockCache.get(code);
    if (globalHit !== undefined) {
      sessionBlocks.set(code, globalHit);
      return globalHit;
    }
  }

  const prog = compileCbsTemplate(code, null);
  sessionBlocks.set(code, prog);
  if (isCacheable) promoteOrRecordHotBlock(code, prog);
  return prog;
}

/**
 * Evicts oldest entries from `compiledTemplateCache` until `cost` bytes fit.
 * `cost` 바이트가 들어갈 수 있을 때까지 `compiledTemplateCache`에서 오래된
 * 항목을 제거함.
 *
 * @param cost - Incoming template byte length. 새로 추가할 템플릿 바이트 길이.
 */
function evictHotTemplatesFor(cost: number): void {
  while (
    compiledTemplateCache.size > 0 &&
    (compiledTemplateCache.size >= HOT_COMPILED_MAX_ENTRIES ||
      compiledTemplateCacheBytes + cost > HOT_TEMPLATE_MAX_BYTES)
  ) {
    const oldest = compiledTemplateCache.keys().next().value;
    if (oldest === undefined) break;
    compiledTemplateCache.delete(oldest);
    compiledTemplateCacheBytes -= oldest.length;
  }
}

/**
 * Looks up or promotes a repeatedly rendered CBS template (2-hit promotion,
 * byte-bounded) into a compiled IR program. Never caches outputs; every render
 * still evaluates all variables and dynamic state fresh.
 * 반복 렌더링되는 CBS 템플릿을 2회 히트 시 컴파일된 IR 프로그램으로 승격함
 * (바이트 상한 적용). 출력은 절대 캐싱하지 않으며 매 실행마다 모든 변수와
 * 동적 상태를 새로 평가함.
 *
 * @param da - Raw template string. 원본 템플릿 문자열.
 * @returns Compiled IR program, or `null` to use the streaming scanner. 컴파일된 IR 프로그램 또는 `null`.
 */
export function getOrPromoteHotTemplate(da: string): CompiledProgram | null {
  if (da.length > HOT_TEMPLATE_MAX_LEN) return null;
  const cached = compiledTemplateCache.get(da);
  if (cached !== undefined) return cached;
  if (!seenHotTemplates.has(da)) {
    if (seenHotTemplates.size >= HOT_SEEN_MAX_ENTRIES) {
      const oldest = seenHotTemplates.values().next().value;
      if (oldest !== undefined) seenHotTemplates.delete(oldest);
    }
    seenHotTemplates.add(da);
    return null;
  }
  const prog = compileCbsTemplate(da, null);
  evictHotTemplatesFor(da.length);
  compiledTemplateCache.set(da, prog);
  compiledTemplateCacheBytes += da.length;
  return prog;
}
