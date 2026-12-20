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
    const settings: Partial<SettingFields> = {};
    const deferredSettingKeys = [...DEFERRED_KEYS];
    let characterCount = 0;

    if (!before.initialized) {
      return { ...before, settings, characterCount, deferredSettingKeys };
    }

    const [rawKeys, count] = await Promise.all([
      storage.setting.keys(),
      storage.character.count(),
    ]);
    const keys = [...new Set(rawKeys)];
    const initialKeys: Array<keyof SettingFields> = [];
    for (const key of keys) {
      if (EXCLUDED_KEYS.has(key)) continue;
      if (!DEFERRED_KEYS.has(key)) initialKeys.push(key);
    }
    for (
      let offset = 0;
      offset < initialKeys.length;
      offset += SETTINGS_BATCH_SIZE
    ) {
      const batch = initialKeys.slice(offset, offset + SETTINGS_BATCH_SIZE);
      const values = await storage.setting.getMany(batch);
      for (const key of batch) {
        if (values[key] !== undefined) {
          Object.assign(settings, { [key]: values[key] });
        }
      }
    }
    characterCount = count;
    if (!Number.isSafeInteger(characterCount) || characterCount < 0) {
      throw new Error("SQL storage returned an invalid character count");
    }

    const after = await storage.getState();
    if (
      before.revision === after.revision &&
      before.initialized === after.initialized
    ) {
      return { ...after, settings, characterCount, deferredSettingKeys };
    }
  }
  throw new Error("SQL storage kept changing during initial loading");
}
