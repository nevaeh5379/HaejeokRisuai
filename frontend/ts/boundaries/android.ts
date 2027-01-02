import { z } from "zod";

type NativePromise = (
  plugin: string,
  method: string,
  options?: unknown,
) => Promise<unknown>;

export interface DiagnosticBridge {
  nativePromise?: NativePromise;
  /** Structural anchor so Capacitor's public global type stays assignable. */
  getPlatform?: () => string;
}

const REQUEST_STRING_THRESHOLD = 128 * 1024;
const SCAN_LIMIT = 100_000;
const MAX_DEPTH = 32;
const calls = new Set([
  "NativeSqlite.executeBatch",
  "NativeSqlite.queryStreamOpen",
  "NativeSqlite.queryBatch",
  "NativeSqlite.query",
  "NativeSqlite.restoreAppend",
  "StreamedFetch.streamedFetch",
  "CapacitorHttp.request",
  "CapacitorHttp.get",
  "CapacitorHttp.post",
  "CapacitorHttp.put",
  "CapacitorHttp.patch",
  "CapacitorHttp.delete",
  "Filesystem.writeFile",
  "Filesystem.appendFile",
  "StreamFileWriter.write",
  "StreamFileWriter.writeText",
  "StreamFileWriter.writeAssets",
  "NativeIntegration.updateRecentChatWidget",
  "NativeIntegration.updateShortcuts",
  "NativeImage.prepareThumbnails",
  "NativeChat.complete",
  "NativeChat.showNotification",
]);

/**
 * Reads an own enumerable property without walking prototypes.
 * 프로토타입을 탐색하지 않고 자체 열거 가능 속성을 읽음.
 *
 * @param target - Candidate object. 후보 객체.
 * @param key - Own property name to read. 읽을 자체 속성 이름.
 * @returns Property value, or `undefined` when absent. 속성 값, 없으면 `undefined`.
 */
function readOwnValue(target: unknown, key: string): unknown {
  if (!target || typeof target !== "object" || !Object.hasOwn(target, key)) {
    return undefined;
  }
  for (const [entryKey, entryValue] of Object.entries(target)) {
    if (entryKey === key) return entryValue;
  }
  return undefined;
}

interface SizeState {
  chars: number;
  max: number;
  array: number;
  visited: number;
  limited: boolean;
}

/**
 * Records a string's length into the running request-size state.
 * 실행 중인 요청 크기 상태에 문자열 길이를 기록함.
 *
 * @param state - Mutable size accumulator. 가변 크기 누적기.
 * @param value - String value to measure. 측정할 문자열 값.
 */
function visitString(state: SizeState, value: string): void {
  state.chars += value.length;
  state.max = Math.max(state.max, value.length);
}

/**
 * Walks an arbitrary bridge option value to measure string and array sizes.
 * 문자열 및 배열 크기를 측정하기 위해 임의의 브리지 옵션 값을 순회함.
 *
 * @param state - Mutable size accumulator. 가변 크기 누적기.
 * @param value - Value currently being inspected. 현재 검사 중인 값.
 * @param depth - Current recursion depth. 현재 재귀 깊이.
 * @param ancestors - Cycle-detection set of active ancestors. 순환 감지용 활성 조상 집합.
 */
function visitValue(
  state: SizeState,
  value: unknown,
  depth: number,
  ancestors: WeakSet<object>,
): void {
  if (++state.visited > SCAN_LIMIT || depth > MAX_DEPTH) {
    state.limited = true;
    return;
  }
  if (typeof value === "string") {
    visitString(state, value);
    return;
  }
  if (!value || typeof value !== "object") return;
  if (ancestors.has(value)) return;
  ancestors.add(value);
  if (Array.isArray(value)) visitArrayEntries(state, value, depth, ancestors);
  else visitObjectEntries(state, value, depth, ancestors);
  ancestors.delete(value);
}

/**
 * Walks array elements while respecting the global scan limit.
 * 전역 스캔 한도를 준수하며 배열 요소를 순회함.
 *
 * @param state - Mutable size accumulator. 가변 크기 누적기.
 * @param value - Candidate array value. 배열 후보 값.
 * @param depth - Current recursion depth. 현재 재귀 깊이.
 * @param ancestors - Cycle-detection set of active ancestors. 순환 감지용 활성 조상 집합.
 */
function visitArrayEntries(
  state: SizeState,
  value: unknown,
  depth: number,
  ancestors: WeakSet<object>,
): void {
  if (!Array.isArray(value)) return;
  state.array = Math.max(state.array, value.length);
  for (let index = 0; index < value.length && !state.limited; index++) {
    visitValue(state, value[index], depth + 1, ancestors);
  }
}

/**
 * Walks own enumerable entries of an object while respecting the global scan limit.
 * 전역 스캔 한도를 준수하며 객체의 자체 열거 가능 항목을 순회함.
 *
 * @param state - Mutable size accumulator. 가변 크기 누적기.
 * @param value - Object to inspect. 검사할 객체.
 * @param depth - Current recursion depth. 현재 재귀 깊이.
 * @param ancestors - Cycle-detection set of active ancestors. 순환 감지용 활성 조상 집합.
 */
function visitObjectEntries(
  state: SizeState,
  value: object,
  depth: number,
  ancestors: WeakSet<object>,
): void {
  for (const [, entry] of Object.entries(value)) {
    if (state.limited) break;
    visitValue(state, entry, depth + 1, ancestors);
  }
}

/**
 * Counts string and array sizes only: no serialization, content, object keys or SQL in reports.
 * 직렬화, 콘텐츠, 객체 키, SQL 없이 문자열과 배열 크기만 계산함.
 *
 * @param options - Bridge request options payload. 브리지 요청 옵션 페이로드.
 * @returns Size summary for diagnostics. 진단용 크기 요약.
 */
function requestSize(options: unknown) {
  const state: SizeState = {
    chars: 0,
    max: 0,
    array: 0,
    visited: 0,
    limited: false,
  };
  const ancestors = new WeakSet<object>();
  visitValue(state, options, 0, ancestors);
  return {
    chars: state.chars,
    max: state.max,
    array: state.array,
    limited: state.limited,
  };
}

const installed = new WeakSet<DiagnosticBridge>();

const TABLE_REGEX = /(?:INSERT INTO|UPDATE|DELETE FROM)\s+([a-z_]+)/i;
const DOMAIN_TABLE_PREFIXES = [
  "module_",
  "character_",
  "chat_",
  "message_",
  "setting_",
  "cold_",
] as const;

/**
 * Maps a SQL table name onto a fixed diagnostic domain label.
 * SQL 테이블 이름을 고정 진단 도메인 라벨에 매핑함.
 *
 * @param table - Extracted SQL table name. 추출된 SQL 테이블 이름.
 * @returns Fixed domain label. 고정 도메인 라벨.
 */
function domainForTable(table: string): string {
  let domain = "other";
  for (const prefix of DOMAIN_TABLE_PREFIXES) {
    if (table.startsWith(prefix)) domain = prefix.slice(0, -1);
  }
  if (table === "system_settings") domain = "setting";
  if (table === "bot_presets") domain = "preset";
  if (table === "plugin_custom_storage") domain = "plugin-storage";
  if (table === "plugin_records" || table === "plugin_scripts") {
    domain = "plugin";
  }
  return domain;
}

/**
 * Sums the character length of string bind parameters up to the scan limit.
 * 스캔 한도까지 문자열 바인드 매개변수의 문자 길이를 합산함.
 *
 * @param bind - Candidate bind parameter array. 바인드 매개변수 배열 후보.
 * @param sqlLength - Base SQL statement length. 기본 SQL 문 길이.
 * @returns Total character count. 총 문자 수.
 */
function bindStringChars(bind: unknown, sqlLength: number): number {
  let chars = sqlLength;
  if (!Array.isArray(bind)) return chars;
  const limit = Math.min(bind.length, SCAN_LIMIT);
  for (let index = 0; index < limit; index++) {
    const value: unknown = bind[index];
    if (typeof value === "string") chars += value.length;
  }
  return chars;
}

/**
 * Sizes one statement's SQL plus bind values; `null` when not a SQL statement.
 * 단일 문장의 SQL과 바인드 값 크기를 계산하며 SQL 문이 아니면 `null`을 반환함.
 *
 * @param statement - Candidate SQL statement object. SQL 문 객체 후보.
 * @returns Total character count or `null`. 총 문자 수 또는 `null`.
 */
function statementChars(statement: unknown): number | null {
  const sql = readOwnValue(statement, "sql");
  const bind = readOwnValue(statement, "bind");
  if (typeof sql !== "string" || !Array.isArray(bind)) return null;
  return bindStringChars(bind, sql.length);
}

/**
 * Identifies the largest generated SQL statement using fixed domain labels only.
 * 고정 도메인 라벨만 사용해 가장 큰 생성된 SQL 문을 식별함.
 *
 * @param options - Bridge request options payload. 브리지 요청 옵션 페이로드.
 * @returns Fixed domain label. 고정 도메인 라벨.
 */
function writeDomain(options: unknown): string {
  if (!options || typeof options !== "object") return "other";
  const statements = readOwnValue(options, "statements");
  if (!Array.isArray(statements)) return "other";
  let largest = 0;
  let domain = "other";
  for (const statement of statements.slice(0, 48)) {
    const chars = statementChars(statement);
    if (chars === null || chars <= largest) continue;
    largest = chars;
    const sql = readOwnValue(statement, "sql");
    const table = typeof sql === "string" ? TABLE_REGEX.exec(sql)?.[1] : null;
    domain = table ? domainForTable(table) : "other";
  }
  return domain;
}

/**
 * Builds the checkpoint stage string for an oversized request, if any.
 * 과도하게 큰 요청에 대한 체크포인트 단계 문자열을 생성함.
 *
 * @param plugin - Target Capacitor plugin name. 대상 Capacitor 플러그인 이름.
 * @param method - Target plugin method name. 대상 플러그인 메서드 이름.
 * @param options - Request options payload. 요청 옵션 페이로드.
 * @param nextRequest - Monotonic request ID generator. 단조 증가 요청 ID 생성기.
 * @returns Checkpoint stage text, or `undefined` when below threshold. 체크포인트 단계 텍스트, 임계값 미만이면 `undefined`.
 */
function buildStage(
  plugin: string,
  method: string,
  options: unknown,
  nextRequest: () => number,
): string | undefined {
  let stage: string | undefined;
  try {
    const size = requestSize(options);
    // Restore's existing bounded chunks are expected; don't fill the journal
    // with thousands of checkpoints during a backup import.
    const restoreChunk = plugin === "NativeSqlite" && method === "restoreAppend";
    if (
      size.limited ||
      size.chars >=
        (restoreChunk ? 256 * 1024 + 128 : REQUEST_STRING_THRESHOLD)
    ) {
      const call = `${plugin}.${method}`;
      const name = calls.has(call) ? call : "other";
      stage = `bridge:req=${nextRequest()} ${name} strChars=${size.chars} maxStr=${size.max} maxArray=${size.array} limited=${Number(size.limited)}`;
      if (call === "NativeSqlite.executeBatch") {
        stage += ` domain=${writeDomain(options)}`;
      }
    }
  } catch {
    // Diagnostics must not change how the original bridge handles options.
  }
  return stage;
}

/**
 * Capacitor's registered Promise methods dispatch through this shared function.
 * Persists a tiny checkpoint BEFORE a large request reaches MessageHandler's
 * JSON parser, where an OOM occurs before any plugin method can record it.
 * Capacitor에 등록된 Promise 메서드가 이 공용 함수를 통해 디스패치됨.
 * 큰 요청이 MessageHandler의 JSON 파서에 도달하기 전에 작은 체크포인트를 기록함.
 *
 * @param bridge - Diagnostic bridge target to instrument. 계측할 진단 브리지 대상.
 */
export function installAndroidBridgeDiagnostics(bridge: DiagnosticBridge) {
  if (!bridge.nativePromise || installed.has(bridge)) return;
  installed.add(bridge);
  const original = bridge.nativePromise;
  let request = 0;
  bridge.nativePromise = (plugin, method, options) => {
    if (plugin === "CrashGuard") {
      return original.call(bridge, plugin, method, options);
    }

    const stage = buildStage(plugin, method, options, () => ++request);
    if (!stage) return original.call(bridge, plugin, method, options);
    return (async () => {
      try {
        await original.call(bridge, "CrashGuard", "checkpoint", { stage });
      } catch {
        // Older shells without diagnostics still execute the request.
      }
      return original.call(bridge, plugin, method, options);
    })();
  };
}

const androidUpdateResponseSchema = z.strictObject({
  available: z.boolean(),
});

/**
 * Reads an Android native updater check response into a validated availability object.
 * Android 네이티브 업데이터 확인 응답을 검증된 가용성 객체로 읽음.
 *
 * @param plugin - Native updater plugin handle exposing `check`. `check`를 노출하는 네이티브 업데이터 플러그인 핸들.
 * @param tag - Release tag to check. 확인할 릴리스 태그.
 * @returns Validated update availability result. 검증된 업데이트 가용성 결과.
 */
export async function checkAndroidUpdateAvailability(
  plugin: { check(options: { tag: string }): Promise<object> },
  tag: string,
): Promise<{ available: boolean }> {
  return androidUpdateResponseSchema.parse(await plugin.check({ tag }));
}

/**
 * Collects valid image path keys from arbitrary thumbnail key candidates.
 * 임의의 썸네일 키 후보에서 유효한 이미지 경로 키만 수집함.
 *
 * @param keys - Destination set of image keys. 이미지 키를 담을 대상 집합.
 * @param pattern - Image extension matching pattern. 이미지 확장자 일치 패턴.
 * @param value - Candidate key value. 키 후보 값.
 */
export function addImageThumbnailKey(
  keys: Set<string>,
  pattern: RegExp,
  value: string | undefined,
): void {
  if (typeof value === "string" && pattern.test(value)) {
    keys.add(value);
  }
}
