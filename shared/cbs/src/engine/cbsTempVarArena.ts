const INITIAL_ARENA_CAPACITY = 256;
const ARENA_MAX_SLOTS = 8192;
const INT_KEY_TABLE_LIMIT = 2048;
const INT_KEY_MAX_TABLES = 64;
const STR_SUFFIX_MAX_ENTRIES = 2048;
const SMALL_INT_MIN = -1024;
const SMALL_INT_MAX = 4096;

const SMALL_INT_STRINGS: readonly string[] = Array.from(
  { length: SMALL_INT_MAX - SMALL_INT_MIN },
  (_, i) => (i + SMALL_INT_MIN).toString(),
);

/**
 * Converts a number to its CBS string form, reusing pre-allocated strings for
 * small integers (`-1024..4095`).
 * 숫자를 CBS 문자열로 변환하며, 작은 정수(`-1024..4095`)는 사전 할당된
 * 문자열을 재사용함.
 *
 * @param n - Numeric value. 숫자 값.
 * @returns String representation. 문자열 표현.
 */
export function numToCbsString(n: number): string {
  if (n >= SMALL_INT_MIN && n < SMALL_INT_MAX && (n | 0) === n) {
    return SMALL_INT_STRINGS[n - SMALL_INT_MIN];
  }
  return n.toString();
}

/**
 * Parses a CBS string value into a number (`NaN` and empty strings become `0`).
 * CBS 문자열 값을 숫자로 변환함(`NaN`과 빈 문자열은 `0`).
 *
 * @param raw - Variable string value. 변수 문자열 값.
 * @returns Numeric value. 숫자 값.
 */
export function parseCbsVarNum(raw: string | undefined): number {
  if (!raw) return 0;
  const n = Number(raw);
  if (!Number.isNaN(n)) return n;
  const f = Number.parseFloat(raw);
  return Number.isNaN(f) ? 0 : f;
}

/**
 * Generation-stamped reusable scratch arena for CBS temporary variables.
 * Stores numeric values in an unboxed `Float64Array` and resets all slots in
 * O(1) by incrementing `gen += 2` between top-level renders.
 * CBS 임시 변수를 위한 세대 스탬프 기반 재사용 스크래치 아레나.
 * 숫자 값을 언박싱된 `Float64Array`에 저장하고, 최상위 렌더마다 `gen += 2`로
 * O(1)에 모든 슬롯을 초기화함.
 */
export type CbsTempVarArena = {
  inUse: boolean;
  gen: number;
  nextId: number;
  keyToId: Map<string, number>;
  idToKey: string[];
  strVals: string[];
  numVals: Float64Array;
  slotGen: Uint32Array;
  intKeyTables: Map<string, Map<string, Int32Array>>;
  strSuffixTables: Map<string, Map<string, number>>;
  varIntTables: Map<string, Map<string, Map<number, number>>>;
};

/**
 * Allocates a fresh `CbsTempVarArena` with initial typed-array capacity.
 * 초기 타입 배열 용량을 가진 새 `CbsTempVarArena`를 생성함.
 *
 * @returns Fresh arena instance. 새 아레나 인스턴스.
 */
function createTempVarArena(): CbsTempVarArena {
  return {
    inUse: false,
    gen: 2,
    nextId: 0,
    keyToId: new Map(),
    idToKey: [],
    strVals: [],
    numVals: new Float64Array(INITIAL_ARENA_CAPACITY),
    slotGen: new Uint32Array(INITIAL_ARENA_CAPACITY),
    intKeyTables: new Map(),
    strSuffixTables: new Map(),
    varIntTables: new Map(),
  };
}

const sharedArena = createTempVarArena();

/**
 * Clears all interned keys and dynamic key tables when an arena exceeds
 * `ARENA_MAX_SLOTS` so retained memory stays strictly bounded on 4GB devices.
 * 아레나가 `ARENA_MAX_SLOTS`를 초과하면 모든 인터닝 키와 동적 키 테이블을
 * 비워 4GB 기기에서도 상주 메모리를 엄격히 제한함.
 *
 * @param arena - Arena to reset. 초기화할 아레나.
 */
function resetArenaStorage(arena: CbsTempVarArena): void {
  arena.nextId = 0;
  arena.gen = 2;
  arena.keyToId.clear();
  arena.idToKey.length = 0;
  arena.strVals.length = 0;
  arena.numVals = new Float64Array(INITIAL_ARENA_CAPACITY);
  arena.slotGen = new Uint32Array(INITIAL_ARENA_CAPACITY);
  arena.intKeyTables.clear();
  arena.strSuffixTables.clear();
  arena.varIntTables.clear();
}

/**
 * Borrows the shared generation-stamped arena for a top-level VM render, or
 * allocates an isolated arena when called re-entrantly.
 * 최상위 VM 렌더를 위해 공유 세대 아레나를 대여하며, 재진입 호출 시에는
 * 격리된 새 아레나를 생성함.
 *
 * @returns Ready-to-use `CbsTempVarArena`. 사용 준비된 `CbsTempVarArena`.
 */
export function borrowTempVarArena(): CbsTempVarArena {
  if (sharedArena.inUse) {
    const isolated = createTempVarArena();
    isolated.inUse = true;
    return isolated;
  }
  sharedArena.inUse = true;
  if (sharedArena.gen >= 0xfffffff0) {
    sharedArena.slotGen.fill(0);
    sharedArena.gen = 2;
  } else {
    sharedArena.gen += 2;
  }
  return sharedArena;
}

/**
 * Releases a borrowed arena, resetting it if it grew past `ARENA_MAX_SLOTS`.
 * 대여한 아레나를 반납하며, `ARENA_MAX_SLOTS`를 넘었으면 저장소를 초기화함.
 *
 * @param arena - Arena to release. 반납할 아레나.
 */
export function releaseTempVarArena(arena: CbsTempVarArena): void {
  arena.inUse = false;
  if (arena === sharedArena && arena.nextId >= ARENA_MAX_SLOTS) {
    resetArenaStorage(arena);
  }
}

/**
 * Doubles `numVals` and `slotGen` capacity when `nextId` reaches the end.
 * `nextId`가 끝에 도달하면 `numVals`와 `slotGen` 용량을 두 배로 확장함.
 *
 * @param arena - Active arena. 활성 아레나.
 */
function growArenaBuffers(arena: CbsTempVarArena): void {
  const nextCap = arena.numVals.length * 2;
  const nextNums = new Float64Array(nextCap);
  nextNums.set(arena.numVals);
  arena.numVals = nextNums;
  const nextGen = new Uint32Array(nextCap);
  nextGen.set(arena.slotGen);
  arena.slotGen = nextGen;
}

/**
 * Returns the slot ID for `key`, allocating a new slot on first sight.
 * `key`의 슬롯 ID를 반환하며 처음 본 키이면 새 슬롯을 할당함.
 *
 * @param arena - Active arena. 활성 아레나.
 * @param key - Variable name. 변수 이름.
 * @returns Integer slot ID. 정수 슬롯 ID.
 */
export function getOrAllocArenaId(arena: CbsTempVarArena, key: string): number {
  const hit = arena.keyToId.get(key);
  if (hit !== undefined) return hit;
  const id = arena.nextId++;
  if (id >= arena.numVals.length) growArenaBuffers(arena);
  arena.keyToId.set(key, id);
  arena.idToKey[id] = key;
  arena.strVals[id] = "";
  return id;
}

/**
 * Writes a string value to `id` in `arena`.
 * `arena`의 `id` 슬롯에 문자열 값을 기록함.
 *
 * @param arena - Active arena. 활성 아레나.
 * @param id - Slot ID. 슬롯 ID.
 * @param value - String value. 문자열 값.
 */
export function arenaSetStrById(
  arena: CbsTempVarArena,
  id: number,
  value: string,
): void {
  arena.strVals[id] = value;
  arena.slotGen[id] = arena.gen;
}

/**
 * Writes an unboxed numeric value to `id` in `arena`.
 * `arena`의 `id` 슬롯에 언박싱된 숫자 값을 기록함.
 *
 * @param arena - Active arena. 활성 아레나.
 * @param id - Slot ID. 슬롯 ID.
 * @param value - Numeric value. 숫자 값.
 */
export function arenaSetNumById(
  arena: CbsTempVarArena,
  id: number,
  value: number,
): void {
  arena.numVals[id] = value;
  arena.slotGen[id] = arena.gen | 1;
}

/**
 * Copies the current live value (numeric or string) from `srcId` to `dstId`
 * without stringifying numeric values.
 * 숫자 값을 문자열화하지 않고 `srcId`의 현재 값(숫자 또는 문자열)을 `dstId`로 복사함.
 *
 * @param arena - Active arena. 활성 아레나.
 * @param dstId - Destination slot ID. 대상 슬롯 ID.
 * @param srcId - Source slot ID. 원본 슬롯 ID.
 */
export function arenaCopySlot(
  arena: CbsTempVarArena,
  dstId: number,
  srcId: number,
): void {
  const sg = arena.slotGen[srcId];
  const g = arena.gen;
  if (sg === (g | 1)) {
    arena.numVals[dstId] = arena.numVals[srcId];
    arena.slotGen[dstId] = g | 1;
    return;
  }
  arena.strVals[dstId] = sg === g ? arena.strVals[srcId] : "";
  arena.slotGen[dstId] = g;
}

/**
 * Reads a slot as a string, converting numeric slots via `numToCbsString`.
 * 슬롯을 문자열로 읽으며 숫자 슬롯은 `numToCbsString`으로 변환함.
 *
 * @param arena - Active arena. 활성 아레나.
 * @param id - Slot ID. 슬롯 ID.
 * @returns String value or `""`. 문자열 값 또는 `""`.
 */
export function arenaGetStrById(arena: CbsTempVarArena, id: number): string {
  const sg = arena.slotGen[id];
  const g = arena.gen;
  if (sg === g) return arena.strVals[id];
  if (sg === (g | 1)) return numToCbsString(arena.numVals[id]);
  return "";
}

/**
 * Reads a named variable from `arena` as a string.
 * `arena`에서 이름 지정 변수를 문자열로 읽음.
 *
 * @param arena - Active arena. 활성 아레나.
 * @param key - Variable name. 변수 이름.
 * @returns String value or `""`. 문자열 값 또는 `""`.
 */
export function arenaGetStr(arena: CbsTempVarArena, key: string): string {
  const id = arena.keyToId.get(key);
  return id === undefined ? "" : arenaGetStrById(arena, id);
}

/**
 * Reads a slot ID directly as a number (`0` when unset).
 * 슬롯 ID를 직접 숫자로 읽음(미설정 시 `0`).
 *
 * @param arena - Active arena. 활성 아레나.
 * @param id - Slot ID. 슬롯 ID.
 * @returns Numeric value. 숫자 값.
 */
export function arenaGetNumById(arena: CbsTempVarArena, id: number): number {
  const sg = arena.slotGen[id];
  const g = arena.gen;
  if (sg === (g | 1)) return arena.numVals[id];
  return sg === g ? parseCbsVarNum(arena.strVals[id]) : 0;
}

/**
 * Reads a named variable from `arena` as a number (`0` when unset).
 * `arena`에서 이름 지정 변수를 숫자로 읽음(미설정 시 `0`).
 *
 * @param arena - Active arena. 활성 아레나.
 * @param key - Variable name. 변수 이름.
 * @returns Numeric value. 숫자 값.
 */
export function arenaGetNum(arena: CbsTempVarArena, key: string): number {
  const id = arena.keyToId.get(key);
  return id === undefined ? 0 : arenaGetNumById(arena, id);
}

/**
 * Compares two arena slots for CBS string equality without stringifying when
 * both hold numeric values (`numVals[a] === numVals[b]`).
 * 두 아레나 슬롯이 모두 숫자 값을 담고 있을 때 문자열화 없이 CBS 문자열 동등성
 * 비교를 수행함.
 *
 * @param arena - Active arena. 활성 아레나.
 * @param idA - First slot ID. 첫 번째 슬롯 ID.
 * @param idB - Second slot ID. 두 번째 슬롯 ID.
 * @returns `true` if equal. 같으면 `true`.
 */
export function arenaSlotsEqual(
  arena: CbsTempVarArena,
  idA: number,
  idB: number,
): boolean {
  if (idA === idB) return true;
  const g = arena.gen;
  const gNum = g | 1;
  const sgA = arena.slotGen[idA];
  const sgB = arena.slotGen[idB];
  if (sgA === gNum && sgB === gNum) {
    return arena.numVals[idA] === arena.numVals[idB];
  }
  if (sgA === g && sgB === g) {
    return arena.strVals[idA] === arena.strVals[idB];
  }
  return arenaGetStrById(arena, idA) === arenaGetStrById(arena, idB);
}

/**
 * Checks whether an arena slot `id` equals `target` without stringifying
 * numeric slots when `target` is empty or non-numeric.
 * `target`이 빈 문자열이거나 비숫자일 때 숫자 슬롯을 문자열화하지 않고
 * 아레나 슬롯 `id`가 `target`과 같은지 비교함.
 *
 * @param arena - Active arena. 활성 아레나.
 * @param id - Slot ID. 슬롯 ID.
 * @param target - Static string to compare against. 비교할 정적 문자열.
 * @returns `true` if equal. 같으면 `true`.
 */
export function arenaSlotEqualsStatic(
  arena: CbsTempVarArena,
  id: number,
  target: string,
): boolean {
  const sg = arena.slotGen[id];
  const g = arena.gen;
  if (sg === g) return arena.strVals[id] === target;
  if (sg !== (g | 1)) return target.length === 0;
  if (target.length === 0) return false;
  const c0 = target.charCodeAt(0);
  if ((c0 < 48 || c0 > 57) && c0 !== 45 && c0 !== 78 && c0 !== 73) {
    return false;
  }
  return numToCbsString(arena.numVals[id]) === target;
}

/**
 * Checks whether a named variable in `arena` equals `target` without
 * stringifying numeric slots when `target` is empty or non-numeric.
 * `target`이 빈 문자열이거나 비숫자일 때 숫자 슬롯을 문자열화하지 않고
 * `arena`의 이름 지정 변수가 `target`과 같은지 비교함.
 *
 * @param arena - Active arena. 활성 아레나.
 * @param key - Variable name. 변수 이름.
 * @param target - Static string to compare against. 비교할 정적 문자열.
 * @returns `true` if equal. 같으면 `true`.
 */
export function arenaVarEqualsStatic(
  arena: CbsTempVarArena,
  key: string,
  target: string,
): boolean {
  const id = arena.keyToId.get(key);
  if (id === undefined) return target.length === 0;
  return arenaSlotEqualsStatic(arena, id, target);
}

/**
 * Reads an integer in `[0, INT_KEY_TABLE_LIMIT)` from `varKey` in `arena`,
 * or returns `-1` when not a small non-negative integer.
 * `arena`의 `varKey`에서 `[0, INT_KEY_TABLE_LIMIT)` 범위의 정수를 읽으며,
 * 해당 범위의 정수가 아니면 `-1`을 반환함.
 *
 * @param arena - Active arena. 활성 아레나.
 * @param varKey - Variable name. 변수 이름.
 * @returns Non-negative integer `< INT_KEY_TABLE_LIMIT`, or `-1`. 정수 또는 `-1`.
 */
function readSmallIntVar(arena: CbsTempVarArena, varKey: string): number {
  const id = arena.keyToId.get(varKey);
  if (id === undefined) return -1;
  const sg = arena.slotGen[id];
  const g = arena.gen;
  let n: number;
  if (sg === (g | 1)) {
    n = arena.numVals[id];
  } else if (sg === g) {
    const raw = arena.strVals[id];
    if (raw.length === 0) return -1;
    n = Number(raw);
  } else {
    return -1;
  }
  return n >= 0 && n < INT_KEY_TABLE_LIMIT && (n | 0) === n ? n : -1;
}

/**
 * Resolves a `(prefix, varKey, suffix)` dynamic key directly to a slot ID via
 * an `Int32Array` lookup when `varKey` holds an integer in `0..2047`, avoiding
 * all string concatenation.
 * `varKey`가 `0..2047` 정수일 때 문자열 결합 없이 `Int32Array` 조회만으로
 * `(prefix, varKey, suffix)` 동적 키의 슬롯 ID를 직접 해결함.
 *
 * @param arena - Active arena. 활성 아레나.
 * @param prefix - Static prefix. 정적 접두사.
 * @param varKey - Tempvar holding integer index. 정수 인덱스를 담는 임시 변수.
 * @param suffix - Static suffix. 정적 접미사.
 * @returns Slot ID, or `-1` to fall back. 슬롯 ID 또는 `-1`.
 */
export function resolveIntKeySlot(
  arena: CbsTempVarArena,
  prefix: string,
  varKey: string,
  suffix: string,
): number {
  const n = readSmallIntVar(arena, varKey);
  if (n === -1) return -1;
  let bySuffix = arena.intKeyTables.get(prefix);
  if (bySuffix === undefined) {
    if (arena.intKeyTables.size >= INT_KEY_MAX_TABLES) return -1;
    bySuffix = new Map();
    arena.intKeyTables.set(prefix, bySuffix);
  }
  let table = bySuffix.get(suffix);
  if (table === undefined) {
    if (bySuffix.size >= INT_KEY_MAX_TABLES) return -1;
    table = new Int32Array(INT_KEY_TABLE_LIMIT);
    table.fill(-1);
    bySuffix.set(suffix, table);
  }
  let slotId = table[n];
  if (slotId === -1) {
    slotId = getOrAllocArenaId(
      arena,
      `${prefix}${SMALL_INT_STRINGS[n - SMALL_INT_MIN]}${suffix}`,
    );
    table[n] = slotId;
  }
  return slotId;
}

/**
 * Resolves a `(baseVar, sep, idxVar)` dynamic key (e.g. `{{tempvar:a}}_{{tempvar:i}}`)
 * directly to a slot ID without allocating `base + sep + idx` strings.
 * `(baseVar, sep, idxVar)` 동적 키(예: `{{tempvar:a}}_{{tempvar:i}}`)를
 * 문자열 결합 없이 직접 슬롯 ID로 해결함.
 *
 * @param arena - Active arena. 활성 아레나.
 * @param baseVar - Tempvar holding base string. 기본 문자열 임시 변수.
 * @param sep - Static separator (e.g. `"_"`). 정적 구분자(예: `"_"`).
 * @param idxVar - Tempvar holding integer index. 정수 인덱스 임시 변수.
 * @returns Slot ID, or `-1` to fall back. 슬롯 ID 또는 `-1`.
 */
export function resolveVarSepIntSlot(
  arena: CbsTempVarArena,
  baseVar: string,
  sep: string,
  idxVar: string,
): number {
  const idx = readSmallIntVar(arena, idxVar);
  if (idx === -1) return -1;
  const base = arenaGetStr(arena, baseVar);
  let byBase = arena.varIntTables.get(sep);
  if (byBase === undefined) {
    byBase = new Map();
    arena.varIntTables.set(sep, byBase);
  }
  let byIdx = byBase.get(base);
  if (byIdx === undefined) {
    if (byBase.size >= STR_SUFFIX_MAX_ENTRIES) return -1;
    byIdx = new Map();
    byBase.set(base, byIdx);
  }
  let slotId = byIdx.get(idx);
  if (slotId !== undefined) return slotId;
  slotId = getOrAllocArenaId(
    arena,
    `${base}${sep}${SMALL_INT_STRINGS[idx - SMALL_INT_MIN]}`,
  );
  byIdx.set(idx, slotId);
  return slotId;
}

/**
 * Resolves a `(varKey, suffix)` dynamic key directly to a slot ID via a
 * per-suffix `Map` without concatenating `baseStr + suffix`.
 * `baseStr + suffix` 문자열 결합 없이 접미사별 `Map` 조회로 `(varKey, suffix)`
 * 동적 키의 슬롯 ID를 직접 해결함.
 *
 * @param arena - Active arena. 활성 아레나.
 * @param varKey - Tempvar holding base string. 기본 문자열을 담는 임시 변수.
 * @param suffix - Static suffix. 정적 접미사.
 * @returns Slot ID, or `-1` to fall back. 슬롯 ID 또는 `-1`.
 */
export function resolveStrSuffixSlot(
  arena: CbsTempVarArena,
  varKey: string,
  suffix: string,
): number {
  const base = arenaGetStr(arena, varKey);
  let sufMap = arena.strSuffixTables.get(suffix);
  if (sufMap === undefined) {
    sufMap = new Map();
    arena.strSuffixTables.set(suffix, sufMap);
  }
  let slotId = sufMap.get(base);
  if (slotId !== undefined) return slotId;
  if (sufMap.size >= STR_SUFFIX_MAX_ENTRIES) return -1;
  slotId = getOrAllocArenaId(arena, base + suffix);
  sufMap.set(base, slotId);
  return slotId;
}

/**
 * Flushes all currently live slots of `arena` into `target` plain object
 * before escaping to external CBS matchers or fallback parsing.
 * 외부 CBS 매처나 폴백 파싱으로 넘어가기 전에 `arena`의 모든 활성 슬롯을
 * 일반 객체 `target`에 반영함.
 *
 * @param arena - Active arena. 활성 아레나.
 * @param target - Destination plain object. 대상 일반 객체.
 */
export function flushArenaToObject(
  arena: CbsTempVarArena,
  target: { [key: string]: string },
): void {
  const g = arena.gen;
  const gNum = g | 1;
  const count = arena.nextId;
  const gens = arena.slotGen;
  const keys = arena.idToKey;
  for (let i = 0; i < count; i++) {
    const sg = gens[i];
    if (sg === g) target[keys[i]] = arena.strVals[i];
    else if (sg === gNum) target[keys[i]] = numToCbsString(arena.numVals[i]);
  }
}

/**
 * Imports values from a plain object `source` back into `arena` after an
 * external CBS tag may have mutated `source`.
 * 외부 CBS 태그가 `source`를 수정했을 수 있을 때 `source`의 값을 `arena`로
 * 다시 동기화함.
 *
 * @param arena - Active arena. 활성 아레나.
 * @param source - Source plain object. 원본 일반 객체.
 */
export function syncObjectToArena(
  arena: CbsTempVarArena,
  source: { [key: string]: string },
): void {
  for (const key in source) {
    arenaSetStrById(arena, getOrAllocArenaId(arena, key), source[key]);
  }
}
