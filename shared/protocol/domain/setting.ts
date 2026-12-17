import type {
  DatabaseSettings,
  ModuleStoreData,
  PersonaStoreData,
  PresetStoreData,
} from "./database.ts";

/**
 * Root setting fields persisted through `ISqlStorage.setting`.
 * `ISqlStorage.setting`으로 저장되는 루트 설정 필드입니다.
 *
 * Combines the regular settings document with the root keys owned by the
 * persona, module and preset domains, plus the active persona pointer used by
 * the persona storage implementation.
 * 일반 설정 문서에 페르소나·모듈·프리셋 도메인이 소유하는 루트 키와 페르소나
 * 저장소 구현이 사용하는 활성 페르소나 포인터를 합칩니다.
 */
export type SettingFields = Omit<DatabaseSettings, "plugins"> &
  PersonaStoreData &
  ModuleStoreData &
  PresetStoreData & {
    /** Internal pointer to the active persona. 활성 페르소나를 가리키는 내부 포인터입니다. */
    activePersonaId: string;
  };
