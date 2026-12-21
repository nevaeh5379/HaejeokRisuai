import type {
  DatabaseSettings,
  ModuleStoreData,
  PersonaStoreData,
  PresetStoreData,
} from "./database.ts";

/**
 * Root setting fields persisted through `ISqlStorage.setting`.
 * Combines regular settings with persona, module, and preset root keys plus `activePersonaId`.
 * `ISqlStorage.setting`으로 저장되는 루트 설정 필드.
 * 일반 설정에 페르소나·모듈·프리셋 루트 키와 `activePersonaId`를 합친 형태.
 */
export type SettingFields = Omit<DatabaseSettings, "plugins"> &
  PersonaStoreData &
  ModuleStoreData &
  PresetStoreData & {
    /** Internal pointer to the active persona. 활성 페르소나를 가리키는 내부 포인터. */
    activePersonaId: string;
  };
