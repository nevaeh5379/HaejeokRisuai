import { changeLanguage } from "../../../lang";
import { installCharacterSummaries } from "../sql/activeCharacter.svelte";
import {
  appSettings,
  installInitialSettings,
} from "../sql/settingsStorage.svelte";
import type {
  ISqlStorage,
  SqlCharacterListItem,
} from "@risuai/storage-core/sqlStorage";
import type { InitialData } from "../../bootstrap/loadInitialData";
import {
  normalizeSettingsDefaults,
  type SettingsInput,
} from "./databaseDefaults";

const CHARACTER_LIST_PAGE_SIZE = 200;

/**
 * Loads lightweight character list rows in bounded pages using
 * `storage.character.list` without fetching full character documents or chats.
 *
 * @param storage - Active SQL storage backend.
 * @returns Lightweight character list items.
 */
export async function loadCharacterSummaries(
  storage: ISqlStorage,
): Promise<SqlCharacterListItem[]> {
  const summaries: SqlCharacterListItem[] = [];
  let offset = 0;
  while (true) {
    const page = await storage.character.list({
      offset,
      limit: CHARACTER_LIST_PAGE_SIZE,
    });
    summaries.push(...page);
    if (page.length < CHARACTER_LIST_PAGE_SIZE) break;
    offset += page.length;
  }
  return summaries;
}

/**
 * Installs initial domain state into the frontend reactive stores using
 * {@link InitialData} composed from domain-scoped SQL reads.
 *
 * @param initial - Initial settings, revision state, and deferred key list.
 * @param storage - Active SQL storage backend.
 */
export async function installStartupData(
  initial: InitialData,
  storage: ISqlStorage,
): Promise<void> {
  normalizeSettingsDefaults(initial.settings as SettingsInput);

  const language = initial.settings.language;
  if (language) {
    void changeLanguage(language).then(() => {
      if (appSettings.language === language) {
        appSettings.language = language;
      }
    });
  }

  const characters =
    initial.characterCount > 0 ? await loadCharacterSummaries(storage) : [];
  installCharacterSummaries(characters);
  installInitialSettings(initial.settings, initial.deferredSettingKeys ?? []);
}
