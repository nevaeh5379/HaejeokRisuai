import type { JsonValue } from "../json";
import type { CompiledProgram, EachMeta, IrNode } from "./cbsIrTypes";
import { appendToHotCharBuf, getOrCompileBlock } from "./cbsVmCache";
import { parseEachArrayCached, renderEachTemplate } from "./cbsFastPath";

export type SlotOnlyCachedEntry = {
  singleProgram: CompiledProgram | null;
  singleFallback: string | null;
  multiEntries: readonly JsonValue[] | null;
};

/**
 * Minimal VM context fields required by `#each` execution helpers.
 * `#each` 실행 헬퍼가 요구하는 최소 VM 컨텍스트 필드.
 */
export type CbsEachVmHost = {
  compiledBlocks: Map<string, CompiledProgram | null>;
  slotOnlyArrayCache: Map<string, SlotOnlyCachedEntry>;
  slots: { [key: string]: string };
  numSlots: { [key: string]: number | undefined };
  fallbackParse: (text: string) => string;
};

/**
 * Static VM dispatch hooks passed into `#each` helpers to avoid circular
 * imports with `cbsVm.ts` and avoid per-context closure allocations.
 * `cbsVm.ts`와의 순환 임포트 및 컨텍스트당 클로저 할당을 피하기 위해
 * `#each` 헬퍼에 전달하는 정적 VM 디스패치 훅.
 */
export type CbsEachHooks<T extends CbsEachVmHost> = {
  evalOps: (ops: IrNode[], ctx: T) => string;
  evalOpsToBuf: (ops: IrNode[], ctx: T) => void;
  flushNumTempVars: (ctx: T) => void;
};

const LOOP_CHUNK_POOL: readonly string[][] = Array.from(
  { length: 16 },
  () => [],
);
let loopChunkDepth = 0;

/**
 * Joins accumulated chunks from a reusable loop buffer into a single string.
 * 재사용 루프 버퍼에 모인 청크를 단일 문자열로 합침.
 *
 * @param buf - Reusable chunk buffer. 재사용 청크 버퍼.
 * @returns Joined string. 합쳐진 문자열.
 */
function joinLoopBuffer(buf: string[]): string {
  const len = buf.length;
  if (len === 0) return "";
  if (len === 1) return buf[0];
  if (len === 2) return buf[0] + buf[1];
  return buf.join("");
}

/**
 * Runs one slot-only code string through the session's `compiledBlocks` cache
 * and the bounded 2-hit hot block cache.
 * 슬롯 전용 코드 문자열 하나를 세션의 `compiledBlocks` 캐시와 크기 제한 2회 히트
 * 핫 블록 캐시를 통해 실행함.
 *
 * @param code - Trimmed CBS code string. 공백 정리된 CBS 코드 문자열.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @param hooks - Static VM dispatch hooks. 정적 VM 디스패치 훅.
 * @returns Rendered output. 렌더링된 출력.
 */
function runCachedBlockCode<T extends CbsEachVmHost>(
  code: string,
  ctx: T,
  hooks: CbsEachHooks<T>,
): string {
  const prog = getOrCompileBlock(code, ctx.compiledBlocks);
  if (prog !== null) return hooks.evalOps(prog.ops, ctx);
  hooks.flushNumTempVars(ctx);
  return ctx.fallbackParse(code);
}

/**
 * Executes a `{{slot::x}}`-only `#each` array using `compiledBlocks`.
 * `compiledBlocks` 캐시를 사용해 `{{slot::x}}` 전용 `#each` 배열을 실행함.
 *
 * @param array - Parsed array entries. 파싱된 배열 항목.
 * @param keep - Whether `::keep` mode is active. `::keep` 모드 여부.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @param hooks - Static VM dispatch hooks. 정적 VM 디스패치 훅.
 * @returns Concatenated output. 이어 붙인 출력 문자열.
 */
export function execSlotOnlyArray<T extends CbsEachVmHost>(
  array: readonly JsonValue[],
  keep: boolean,
  ctx: T,
  hooks: CbsEachHooks<T>,
): string {
  let out = "";
  for (let i = 0; i < array.length; i++) {
    const entry = array[i];
    const raw = typeof entry === "string" ? entry : JSON.stringify(entry);
    const code = keep ? raw : raw.trim();
    if (code.length === 0) continue;
    const piece = runCachedBlockCode(code, ctx, hooks);
    if (piece.length > 0) out = out.length === 0 ? piece : out + piece;
  }
  return out;
}

/**
 * Executes a previously cached `SlotOnlyCachedEntry`.
 * 이전에 캐시된 `SlotOnlyCachedEntry`를 실행함.
 *
 * @param entry - Cached dispatch entry. 캐시된 디스패치 항목.
 * @param keep - Whether `::keep` mode is active. `::keep` 모드 여부.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @param hooks - Static VM dispatch hooks. 정적 VM 디스패치 훅.
 * @returns Rendered output. 렌더링된 출력.
 */
function runSlotOnlyCachedEntry<T extends CbsEachVmHost>(
  entry: SlotOnlyCachedEntry,
  keep: boolean,
  ctx: T,
  hooks: CbsEachHooks<T>,
): string {
  if (entry.singleProgram !== null) {
    return hooks.evalOps(entry.singleProgram.ops, ctx);
  }
  if (entry.singleFallback !== null) {
    hooks.flushNumTempVars(ctx);
    return ctx.fallbackParse(entry.singleFallback);
  }
  if (entry.multiEntries !== null) {
    return execSlotOnlyArray(entry.multiEntries, keep, ctx, hooks);
  }
  return "";
}

/**
 * Builds a `SlotOnlyCachedEntry` from a freshly parsed `#each` array.
 * 새로 파싱된 `#each` 배열에서 `SlotOnlyCachedEntry`를 생성함.
 *
 * @param array - Parsed array entries. 파싱된 배열 항목.
 * @param keep - Whether `::keep` mode is active. `::keep` 모드 여부.
 * @param sessionBlocks - Per-session compiled block cache. 세션별 컴파일 블록 캐시.
 * @returns Cache entry. 캐시 항목.
 */
function buildSlotOnlyCacheEntry(
  array: readonly JsonValue[],
  keep: boolean,
  sessionBlocks: Map<string, CompiledProgram | null>,
): SlotOnlyCachedEntry {
  if (array.length === 0) {
    return { singleProgram: null, singleFallback: null, multiEntries: null };
  }
  if (array.length > 1) {
    return { singleProgram: null, singleFallback: null, multiEntries: array };
  }
  const first = array[0];
  const raw = typeof first === "string" ? first : JSON.stringify(first);
  const code = keep ? raw : raw.trim();
  const prog = code.length > 0 ? getOrCompileBlock(code, sessionBlocks) : null;
  return {
    singleProgram: prog,
    singleFallback: prog === null && code.length > 0 ? code : null,
    multiEntries: null,
  };
}

/**
 * Resolves and caches a `{{slot::x}}`-only `#each` array text in one Map lookup.
 * `{{slot::x}}` 전용 `#each` 배열 문자열을 1회 Map 조회로 해결·캐싱함.
 *
 * @param arrText - Raw array text. 원본 배열 텍스트.
 * @param keep - Whether `::keep` mode is active. `::keep` 모드 여부.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @param hooks - Static VM dispatch hooks. 정적 VM 디스패치 훅.
 * @returns Concatenated output. 이어 붙인 출력 문자열.
 */
function execSlotOnlyByText<T extends CbsEachVmHost>(
  arrText: string,
  keep: boolean,
  ctx: T,
  hooks: CbsEachHooks<T>,
): string {
  const cached = ctx.slotOnlyArrayCache.get(arrText);
  if (cached !== undefined) {
    return runSlotOnlyCachedEntry(cached, keep, ctx, hooks);
  }

  const entry = buildSlotOnlyCacheEntry(
    parseEachArrayCached(arrText),
    keep,
    ctx.compiledBlocks,
  );
  ctx.slotOnlyArrayCache.set(arrText, entry);
  return runSlotOnlyCachedEntry(entry, keep, ctx, hooks);
}

/**
 * Executes a slotless `#each` loop by string concatenation when nesting
 * exceeds `LOOP_CHUNK_POOL.length`.
 * 중첩 깊이가 `LOOP_CHUNK_POOL.length`를 초과할 때 문자열 결합으로 슬롯 없는
 * `#each` 루프를 실행함.
 *
 * @param count - Iteration count. 반복 횟수.
 * @param ops - Compiled body ops. 컴파일된 본문 명령어.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @param hooks - Static VM dispatch hooks. 정적 VM 디스패치 훅.
 * @returns Concatenated output. 이어 붙인 출력 문자열.
 */
function execSlotlessEachOverflow<T extends CbsEachVmHost>(
  count: number,
  ops: IrNode[],
  ctx: T,
  hooks: CbsEachHooks<T>,
): string {
  let out = "";
  for (let i = 0; i < count; i++) {
    const piece = hooks.evalOps(ops, ctx);
    if (piece.length > 0) out = out.length === 0 ? piece : out + piece;
  }
  return out;
}

/**
 * Executes a compiled `#each` body that does not reference its slot variable.
 * 슬롯 변수를 참조하지 않는 컴파일된 `#each` 본문을 실행함.
 *
 * @param count - Number of iterations. 반복 횟수.
 * @param ops - Compiled body ops. 컴파일된 본문 명령어.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @param hooks - Static VM dispatch hooks. 정적 VM 디스패치 훅.
 * @returns Concatenated output. 이어 붙인 출력 문자열.
 */
function execSlotlessEachLoop<T extends CbsEachVmHost>(
  count: number,
  ops: IrNode[],
  ctx: T,
  hooks: CbsEachHooks<T>,
): string {
  const depth = loopChunkDepth;
  if (depth >= LOOP_CHUNK_POOL.length) {
    return execSlotlessEachOverflow(count, ops, ctx, hooks);
  }
  const buf = LOOP_CHUNK_POOL[depth];
  loopChunkDepth = depth + 1;
  try {
    for (let i = 0; i < count; i++) {
      const piece = hooks.evalOps(ops, ctx);
      if (piece.length > 0) buf.push(piece);
    }
    return joinLoopBuffer(buf);
  } finally {
    buf.length = 0;
    loopChunkDepth = depth;
  }
}

/**
 * Evaluates one iteration of a slotted `#each` body for a stringified value.
 * 문자열화된 항목 값 하나에 대해 슬롯 `#each` 본문 1회 반복을 평가함.
 *
 * @param val - Stringified array entry. 문자열화된 배열 항목.
 * @param meta - Compiled `#each` metadata (with non-null `compiledBody`). 컴파일된 `#each` 메타데이터.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @param hooks - Static VM dispatch hooks. 정적 VM 디스패치 훅.
 * @returns Rendered iteration output. 렌더링된 1회 반복 출력.
 */
function execSlottedEachItem<T extends CbsEachVmHost>(
  val: string,
  meta: EachMeta,
  ctx: T,
  hooks: CbsEachHooks<T>,
): string {
  if (val.includes("{") || meta.compiledBody === null) {
    hooks.flushNumTempVars(ctx);
    return ctx.fallbackParse(
      meta.rawBody.replaceAll(`{{slot::${meta.slotName}}}`, val),
    );
  }
  ctx.slots[meta.slotName] = val;
  ctx.numSlots[meta.slotName] = undefined;
  return hooks.evalOps(meta.compiledBody.ops, ctx);
}

/**
 * Executes a compiled `#each` body across `array`, binding `ctx.slots[slotName]`
 * directly when entries do not inject CBS braces.
 * 항목에 CBS 중괄호가 주입되지 않을 때 `ctx.slots[slotName]`을 직접 바인딩하여
 * 컴파일된 `#each` 본문을 `array` 전체에 실행함.
 *
 * @param array - Parsed array entries. 파싱된 배열 항목.
 * @param meta - Compiled `#each` metadata (with non-null `compiledBody`). 컴파일된 `#each` 메타데이터.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @param hooks - Static VM dispatch hooks. 정적 VM 디스패치 훅.
 * @returns Concatenated output. 이어 붙인 출력 문자열.
 */
export function execCompiledEachBody<T extends CbsEachVmHost>(
  array: readonly JsonValue[],
  meta: EachMeta,
  ctx: T,
  hooks: CbsEachHooks<T>,
): string {
  if (!meta.usesSlot && meta.compiledBody !== null) {
    return execSlotlessEachLoop(array.length, meta.compiledBody.ops, ctx, hooks);
  }
  const slotName = meta.slotName;
  const hasPrev = Object.prototype.hasOwnProperty.call(ctx.slots, slotName);
  const prevSlot = ctx.slots[slotName];
  const prevNumSlot = ctx.numSlots[slotName];
  let out = "";
  for (let i = 0; i < array.length; i++) {
    const entry = array[i];
    const val = typeof entry === "string" ? entry : JSON.stringify(entry);
    const piece = execSlottedEachItem(val, meta, ctx, hooks);
    if (piece.length > 0) out = out.length === 0 ? piece : out + piece;
  }
  if (hasPrev) {
    ctx.slots[slotName] = prevSlot;
    ctx.numSlots[slotName] = prevNumSlot;
  } else {
    delete ctx.slots[slotName];
    ctx.numSlots[slotName] = undefined;
  }
  return out;
}

/**
 * Expands and falls back to the general parser for uncompiled `#each` bodies.
 * 미컴파일 `#each` 본문을 전개한 뒤 일반 파서로 폴백 실행함.
 *
 * @param array - Parsed array entries. 파싱된 배열 항목.
 * @param meta - Compiled `#each` metadata. 컴파일된 `#each` 메타데이터.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @param hooks - Static VM dispatch hooks. 정적 VM 디스패치 훅.
 * @returns Rendered output. 렌더링된 출력.
 */
function execEachFallback<T extends CbsEachVmHost>(
  array: readonly JsonValue[],
  meta: EachMeta,
  ctx: T,
  hooks: CbsEachHooks<T>,
): string {
  const expanded = renderEachTemplate(
    meta.rawBody,
    `{{slot::${meta.slotName}}}`,
    array,
  );
  hooks.flushNumTempVars(ctx);
  return ctx.fallbackParse(meta.keep ? expanded : expanded.trim());
}

/**
 * Executes a compiled `OP_EACH` instruction and returns its concatenated string.
 * 컴파일된 `OP_EACH` 명령어를 실행해 이어 붙인 출력 문자열을 반환함.
 *
 * @param meta - Compiled `#each` metadata. 컴파일된 `#each` 메타데이터.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @param hooks - Static VM dispatch hooks. 정적 VM 디스패치 훅.
 * @returns Loop output text. 루프 출력 텍스트.
 */
export function execEachOp<T extends CbsEachVmHost>(
  meta: EachMeta,
  ctx: T,
  hooks: CbsEachHooks<T>,
): string {
  const arrText = hooks.evalOps(meta.arrayOps, ctx);
  if (meta.isSlotOnly) {
    return execSlotOnlyByText(arrText, meta.keep, ctx, hooks);
  }
  const array = parseEachArrayCached(arrText);
  if (array.length === 0) return "";
  if (meta.compiledBody !== null) {
    return execCompiledEachBody(array, meta, ctx, hooks);
  }
  return execEachFallback(array, meta, ctx, hooks);
}

/**
 * Executes a `{{slot::x}}`-only `#each` block directly into `hotCharBuf`.
 * `{{slot::x}}` 전용 `#each` 블록을 `hotCharBuf`로 직접 실행함.
 *
 * @param arrText - Raw array text. 원본 배열 텍스트.
 * @param keep - Whether `::keep` mode is active. `::keep` 모드 여부.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @param hooks - Static VM dispatch hooks. 정적 VM 디스패치 훅.
 */
function execSlotOnlyToBuf<T extends CbsEachVmHost>(
  arrText: string,
  keep: boolean,
  ctx: T,
  hooks: CbsEachHooks<T>,
): void {
  let entry = ctx.slotOnlyArrayCache.get(arrText);
  if (entry === undefined) {
    entry = buildSlotOnlyCacheEntry(
      parseEachArrayCached(arrText),
      keep,
      ctx.compiledBlocks,
    );
    ctx.slotOnlyArrayCache.set(arrText, entry);
  }
  if (entry.singleProgram !== null) {
    hooks.evalOpsToBuf(entry.singleProgram.ops, ctx);
    return;
  }
  appendToHotCharBuf(runSlotOnlyCachedEntry(entry, keep, ctx, hooks));
}

/**
 * Executes a compiled `OP_EACH` instruction directly into `hotCharBuf`.
 * 컴파일된 `OP_EACH` 명령어를 `hotCharBuf`로 직접 실행함.
 *
 * @param meta - Compiled `#each` metadata. 컴파일된 `#each` 메타데이터.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @param hooks - Static VM dispatch hooks. 정적 VM 디스패치 훅.
 */
export function execEachOpToBuf<T extends CbsEachVmHost>(
  meta: EachMeta,
  ctx: T,
  hooks: CbsEachHooks<T>,
): void {
  const arrText = hooks.evalOps(meta.arrayOps, ctx);
  if (meta.isSlotOnly) {
    execSlotOnlyToBuf(arrText, meta.keep, ctx, hooks);
    return;
  }
  const array = parseEachArrayCached(arrText);
  if (array.length === 0) return;
  if (meta.compiledBody !== null && !meta.usesSlot) {
    const bodyOps = meta.compiledBody.ops;
    for (let i = 0; i < array.length; i++) {
      hooks.evalOpsToBuf(bodyOps, ctx);
    }
    return;
  }
  const piece =
    meta.compiledBody !== null
      ? execCompiledEachBody(array, meta, ctx, hooks)
      : execEachFallback(array, meta, ctx, hooks);
  appendToHotCharBuf(piece);
}
