import {
  OP_GET_TEMPVAR,
  OP_GET_TEMPVAR_DYN,
  OP_TEXT,
  type IrNode,
} from "./cbsIrTypes";
import {
  arenaGetStr,
  arenaGetStrById,
  arenaSlotEqualsStatic,
  arenaSlotsEqual,
  getOrAllocArenaId,
  resolveIntKeySlot,
  resolveStrSuffixSlot,
  resolveVarSepIntSlot,
  type CbsTempVarArena,
} from "./cbsTempVarArena";

/**
 * Resolves a 2-op dynamic key expression (`prefix+var` or `var+suffix`) to an
 * arena slot ID, or `-1`.
 * 2-연산 동적 키 식(`접두사+변수` 또는 `변수+접미사`)을 아레나 슬롯 ID로
 * 해결하며 해당하지 않으면 `-1`을 반환함.
 *
 * @param arena - Active tempvar arena. 활성 임시 변수 아레나.
 * @param k0 - First key op. 첫 번째 키 명령어.
 * @param k1 - Second key op. 두 번째 키 명령어.
 * @returns Arena slot ID, or `-1`. 아레나 슬롯 ID 또는 `-1`.
 */
function resolveTwoOpDynKey(
  arena: CbsTempVarArena,
  k0: IrNode,
  k1: IrNode,
): number {
  if (k0.op === OP_TEXT && k1.op === OP_GET_TEMPVAR) {
    return resolveIntKeySlot(arena, k0.s1, k1.s1, "");
  }
  if (k0.op === OP_GET_TEMPVAR && k1.op === OP_TEXT) {
    return resolveStrSuffixSlot(arena, k0.s1, k1.s1);
  }
  return -1;
}

/**
 * Resolves a 3-op dynamic key expression (`var+sep+var` or `prefix+var+suffix`)
 * to an arena slot ID, or `-1`.
 * 3-연산 동적 키 식을 아레나 슬롯 ID로 해결하며 해당하지 않으면 `-1`을 반환함.
 *
 * @param arena - Active tempvar arena. 활성 임시 변수 아레나.
 * @param keyOps - 3-element key op list. 3원소 키 명령어 목록.
 * @returns Arena slot ID, or `-1`. 아레나 슬롯 ID 또는 `-1`.
 */
function resolveThreeOpDynKey(
  arena: CbsTempVarArena,
  keyOps: IrNode[],
): number {
  const k0 = keyOps[0];
  const k1 = keyOps[1];
  const k2 = keyOps[2];
  if (k1.op === OP_TEXT && k0.op === OP_GET_TEMPVAR && k2.op === OP_GET_TEMPVAR) {
    return resolveVarSepIntSlot(arena, k0.s1, k1.s1, k2.s1);
  }
  if (k0.op === OP_TEXT && k1.op === OP_GET_TEMPVAR && k2.op === OP_TEXT) {
    return resolveIntKeySlot(arena, k0.s1, k1.s1, k2.s1);
  }
  return -1;
}

/**
 * Resolves a dynamic tempvar key expression `keyOps` to an arena slot ID
 * without allocating concatenated strings for common patterns.
 * 흔한 패턴에서 결합 문자열을 할당하지 않고 동적 임시 변수 키 식 `keyOps`를
 * 아레나 슬롯 ID로 해결함.
 *
 * @param arena - Active tempvar arena. 활성 임시 변수 아레나.
 * @param keyOps - Compiled key expression ops. 컴파일된 키 수식 명령어.
 * @param evalFallback - Fallback string evaluator. 폴백 문자열 평가기.
 * @returns Arena slot ID. 아레나 슬롯 ID.
 */
export function resolveArenaDynKeyId(
  arena: CbsTempVarArena,
  keyOps: IrNode[],
  evalFallback: (ops: IrNode[]) => string,
): number {
  const len = keyOps.length;
  if (len === 1) {
    if (keyOps[0].op === OP_GET_TEMPVAR) {
      return getOrAllocArenaId(arena, arenaGetStr(arena, keyOps[0].s1));
    }
    if (keyOps[0].op === OP_GET_TEMPVAR_DYN) {
      const innerId = resolveArenaDynKeyId(arena, keyOps[0].a ?? [], evalFallback);
      return getOrAllocArenaId(arena, arenaGetStrById(arena, innerId));
    }
  } else if (len === 2) {
    const id = resolveTwoOpDynKey(arena, keyOps[0], keyOps[1]);
    if (id !== -1) return id;
  } else if (len === 3) {
    const id = resolveThreeOpDynKey(arena, keyOps);
    if (id !== -1) return id;
  }
  return getOrAllocArenaId(arena, evalFallback(keyOps));
}

/**
 * Returns the static string value of `ops` when it is empty (`""`) or a single
 * `OP_TEXT`, or `null` otherwise.
 * `ops`가 비어 있거나 단일 `OP_TEXT`이면 그 정적 문자열을 반환하고, 아니면 `null`을 반환함.
 *
 * @param ops - Operand op list. 피연산자 명령어 목록.
 * @returns Static string, or `null`. 정적 문자열 또는 `null`.
 */
function asStaticOperand(ops: IrNode[]): string | null {
  if (ops.length === 0) return "";
  if (ops.length === 1 && ops[0].op === OP_TEXT) return ops[0].s1;
  return null;
}

/**
 * Resolves a single-op tempvar operand (`OP_GET_TEMPVAR` or `OP_GET_TEMPVAR_DYN`)
 * to its arena slot ID (`-2` if unset static key, `-1` if not a single var).
 * 단일 임시 변수 피연산자를 아레나 슬롯 ID로 해결함.
 *
 * @param arena - Active arena. 활성 아레나.
 * @param ops - Operand op list. 피연산자 명령어 목록.
 * @param evalFallback - Fallback string evaluator. 폴백 문자열 평가기.
 * @returns Arena slot ID, `-2` (unset), or `-1` (unsupported).
 */
function tryResolveSingleVarSlot(
  arena: CbsTempVarArena,
  ops: IrNode[],
  evalFallback: (ops: IrNode[]) => string,
): number {
  if (ops.length !== 1) return -1;
  if (ops[0].op === OP_GET_TEMPVAR) {
    return arena.keyToId.get(ops[0].s1) ?? -2;
  }
  if (ops[0].op === OP_GET_TEMPVAR_DYN) {
    return resolveArenaDynKeyId(arena, ops[0].a ?? [], evalFallback);
  }
  return -1;
}

/**
 * Compares two resolved arena slot IDs (`-2` means unset/empty).
 * 해결된 두 아레나 슬롯 ID(`-2`는 미설정/빈 문자열)를 비교함.
 *
 * @param arena - Active tempvar arena. 활성 임시 변수 아레나.
 * @param idA - First slot ID. 첫 번째 슬롯 ID.
 * @param idB - Second slot ID. 두 번째 슬롯 ID.
 * @returns `true` if equal. 같으면 `true`.
 */
function compareResolvedArenaSlots(
  arena: CbsTempVarArena,
  idA: number,
  idB: number,
): boolean {
  if (idA === -2 && idB === -2) return true;
  if (idA === -2) return arenaSlotEqualsStatic(arena, idB, "");
  if (idB === -2) return arenaSlotEqualsStatic(arena, idA, "");
  return arenaSlotsEqual(arena, idA, idB);
}

/**
 * Attempts a zero-allocation arena equality check between `a` and `b`,
 * returning `boolean` if handled or `null` to fall back to `evalOps`.
 * `a`와 `b`에 대해 할당 없는 아레나 동등성 비교를 시도하며, 처리되면 `boolean`,
 * 폴백이 필요하면 `null`을 반환함.
 *
 * @param arena - Active tempvar arena. 활성 임시 변수 아레나.
 * @param a - Left operand ops. 좌변 명령어 목록.
 * @param b - Right operand ops. 우변 명령어 목록.
 * @param evalFallback - Fallback string evaluator. 폴백 문자열 평가기.
 * @returns Boolean result, or `null`. 불리언 결과 또는 `null`.
 */
export function tryEvalArenaEquality(
  arena: CbsTempVarArena,
  a: IrNode[],
  b: IrNode[],
  evalFallback: (ops: IrNode[]) => string,
): boolean | null {
  const idA = tryResolveSingleVarSlot(arena, a, evalFallback);
  if (idA !== -1) {
    const staticB = asStaticOperand(b);
    if (staticB !== null) {
      return idA === -2
        ? staticB.length === 0
        : arenaSlotEqualsStatic(arena, idA, staticB);
    }
    const idB = tryResolveSingleVarSlot(arena, b, evalFallback);
    return idB === -1 ? null : compareResolvedArenaSlots(arena, idA, idB);
  }
  const staticA = asStaticOperand(a);
  if (staticA === null) return null;
  const idB = tryResolveSingleVarSlot(arena, b, evalFallback);
  if (idB === -1) return null;
  return idB === -2
    ? staticA.length === 0
    : arenaSlotEqualsStatic(arena, idB, staticA);
}

/**
 * Trims leading and trailing blank lines from a multi-line `#when` branch output.
 * 여러 줄 `#when` 분기 출력에서 앞뒤 빈 줄을 제거함.
 *
 * @param text - Rendered branch output. 렌더링된 분기 출력.
 * @returns Trimmed text. 앞뒤 빈 줄이 제거된 텍스트.
 */
export function trimBranchBlankLines(text: string): string {
  if (!text.includes("\n")) return text;
  const lines = text.split("\n");
  let start = 0;
  while (start < lines.length && lines[start].trim() === "") start++;
  let end = lines.length - 1;
  while (end >= start && lines[end].trim() === "") end--;
  return start > end ? "" : lines.slice(start, end + 1).join("\n");
}

/**
 * Checks whether a generic tag body `dat` is known not to read or mutate
 * session `tempVar`, allowing `execGenericTag` to skip flushing the arena.
 * 일반 태그 본문 `dat`가 세션 `tempVar`를 읽거나 쓰지 않음이 확실한지 확인해
 * `execGenericTag`가 아레나 플러시를 건너뛸 수 있게 함.
 *
 * @param dat - Evaluated tag body. 평가된 태그 본문.
 * @returns `true` if `tempVar`-independent. `tempVar`와 무관하면 `true`.
 */
export function isTempVarIndependentTag(dat: string): boolean {
  const c0 = dat.charCodeAt(0);
  if (c0 === 103 /* 'g' */) {
    return dat.startsWith("getvar:") || dat.startsWith("getglobalvar:");
  }
  if (c0 === 115 /* 's' */) {
    return dat.startsWith("setvar:") || dat.startsWith("setdefaultvar:");
  }
  if (c0 === 116 /* 't' */) return dat.startsWith("trim:");
  if (c0 === 109 /* 'm' */) return dat.startsWith("max:") || dat.startsWith("min:");
  if (c0 === 99 /* 'c' */) return dat === "chatindex";
  if (c0 === 108 /* 'l' */) return dat === "lastusermessage";
  return false;
}
