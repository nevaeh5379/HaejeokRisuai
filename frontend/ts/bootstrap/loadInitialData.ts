import type { DatabaseSettings } from "@risuai/protocol/domain/database.ts";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import type { ISqlStorage, State } from "@risuai/storage-core/sqlStorage";
import {
  DEFERRED_STARTUP_SETTING_KEYS,
  SETTINGS_STORE_EXCLUDED_KEYS,
} from "../storage/sql/sqlDeferredSettings";

/** App initial state, without any character, chat, message or asset records. */
export interface InitialData extends State {
  settings: Partial<DatabaseSettings>;
  characterCount: number;
  deferredSettingKeys: string[];
}

const EXCLUDED_KEYS = new Set<string>(SETTINGS_STORE_EXCLUDED_KEYS);
const DEFERRED_KEYS = new Set<string>(DEFERRED_STARTUP_SETTING_KEYS);
const SETTINGS_BATCH_SIZE = 256;

/**
 * Writes one setting into the target partial record through a generic key.
 * 제네릭 키를 통해 대상 부분 레코드에 설정 하나를 기록합니다.
 *
 * @param target - Partial settings record to extend. 확장할 부분 설정 레코드입니다.
 * @param key - Setting key to write. 기록할 설정 키입니다.
 * @param value - Stored value. 저장된 값입니다.
 */
function assignSetting<K extends keyof SettingFields>(
  target: Partial<SettingFields>,
  key: K,
  value: SettingFields[K],
): void {
  target[key] = value;
}

/**
 * Filters persisted setting keys down to the startup batch, dropping
 * excluded and deferred keys and duplicates.
 * 저장된 설정 키를 시작 배치로 필터링하며 제외 키, 지연 키 및 중복을
 * 제거합니다.
 *
 * @param rawKeys - Keys reported by the storage. 저장소가 보고한 키입니다.
 * @returns Keys to hydrate at startup. 시작 시 하이드레이션할 키입니다.
 */
function selectInitialKeys(
  rawKeys: readonly (keyof SettingFields)[],
): Array<keyof SettingFields> {
  const initialKeys: Array<keyof SettingFields> = [];
  for (const key of new Set(rawKeys)) {
    if (EXCLUDED_KEYS.has(key)) continue;
    if (!DEFERRED_KEYS.has(key)) initialKeys.push(key);
  }
  return initialKeys;
}

/**
 * Reads the startup setting keys in bounded batches.
 * 시작 설정 키를 제한된 배치로 읽습니다.
 *
 * @param storage - Active SQL storage instance. 활성 SQL 저장소 인스턴스입니다.
 * @param initialKeys - Keys to hydrate. 하이드레이션할 키입니다.
 * @returns Found settings keyed by name. 이름별 키로 매핑된 찾은 설정입니다.
 */
async function loadSettingsBatch(
  storage: ISqlStorage,
  initialKeys: Array<keyof SettingFields>,
): Promise<Partial<SettingFields>> {
  const settings: Partial<SettingFields> = {};
  for (
    let offset = 0;
    offset < initialKeys.length;
    offset += SETTINGS_BATCH_SIZE
  ) {
    const batch = initialKeys.slice(offset, offset + SETTINGS_BATCH_SIZE);
    const values = await storage.setting.getMany(batch);
    for (const key of batch) {
      const value = values[key];
      if (value !== undefined) assignSetting(settings, key, value);
    }
  }
  return settings;
}

/**
 * Validates the reported character count and returns it.
 * 보고된 캐릭터 수를 검증하고 반환합니다.
 *
 * @param count - Reported character count. 보고된 캐릭터 수입니다.
 * @returns The validated count. 검증된 수입니다.
 */
function validateCharacterCount(count: number): number {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error("SQL storage returned an invalid character count");
  }
  return count;
}

/**
 * Composes one startup attempt; returns `null` when the storage revision
 * changed while the queries ran.
 * 한 번의 시작 시도를 조합하며, 조회 도중 저장소 리비전이 변경되면 `null`을
 * 반환합니다.
 *
 * @param storage - Active SQL storage instance. 활성 SQL 저장소 인스턴스입니다.
 * @param before - State snapshot read before the domain queries. 도메인 조회 전에 읽은 상태 스냅샷입니다.
 * @returns Loaded startup state or `null` on revision drift. 로드된 시작 상태 또는 리비전 드리프트 시 `null`입니다.
 */
async function loadStartupState(
  storage: ISqlStorage,
  before: State,
): Promise<InitialData | null> {
  const [rawKeys, count] = await Promise.all([
    storage.setting.keys(),
    storage.character.count(),
  ]);
  const initialKeys = selectInitialKeys(rawKeys);
  const settings = await loadSettingsBatch(storage, initialKeys);
  const characterCount = validateCharacterCount(count);

  const after = await storage.getState();
  if (
    before.revision !== after.revision ||
    before.initialized !== after.initialized
  ) {
    return null;
  }
  return {
    ...after,
    settings,
    characterCount,
    deferredSettingKeys: [...DEFERRED_KEYS],
  };
}

/**
 * Composes domain reads; never requests a character list or a database snapshot.
 * Retries boundedly if another writer changes the revision between queries.
 *
 * 도메인별 읽기를 조합하며 캐릭터 목록이나 데이터베이스 스냅샷은 요청하지 않습니다.
 * 조회 도중 다른 쓰기 주체가 리비전을 변경하면 제한된 횟수 내에서 재시도합니다.
 *
 * @param storage - Active SQL storage instance. 활성 SQL 저장소 인스턴스입니다.
 * @param initialState - Optional pre-fetched storage state to avoid an extra `getState()` RPC on the first attempt. 첫 시도에서 추가 `getState()` RPC를 피하기 위해 미리 조회한 저장소 상태입니다.
 * @returns Loaded startup state and non-deferred settings. 로드된 시작 상태와 지연되지 않은 설정입니다.
 */
export async function loadInitialData(
  storage: ISqlStorage,
  initialState?: State,
): Promise<InitialData> {
  if (!storage.isEnabled() && !(await storage.init())) {
    throw new Error("Failed to initialize SQL storage for initial loading");
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    const before =
      attempt === 0 && initialState ? initialState : await storage.getState();
    if (!before.initialized) {
      return {
        ...before,
        settings: {},
        characterCount: 0,
        deferredSettingKeys: [...DEFERRED_KEYS],
      };
    }

    const loaded = await loadStartupState(storage, before);
    if (loaded) return loaded;
  }
  throw new Error("SQL storage kept changing during initial loading");
}