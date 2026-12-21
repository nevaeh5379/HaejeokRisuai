import { changeLanguage } from "../../../lang";
import type {
  ISqlStorage,
  SqlCharacterListItem,
} from "@risuai/storage-core/sqlStorage";
import type { InitialData } from "../../bootstrap/loadInitialData";
import { normalizeSettingsDefaults } from "./databaseDefaults";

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
  let page = await storage.character.list({
    offset,
    limit: CHARACTER_LIST_PAGE_SIZE,
  });
  summaries.push(...page);
  while (page.length >= CHARACTER_LIST_PAGE_SIZE) {
    offset += page.length;
    page = await storage.character.list({
      offset,
      limit: CHARACTER_LIST_PAGE_SIZE,
    });
    summaries.push(...page);
  }
  return summaries;
}

/**
 * Normalizes and applies startup data without hydrating global domain caches.
 *
 * @param initial - Initial settings, revision state, and deferred key list.
 * @param _storage - Active SQL storage backend (kept for caller compatibility).
 */
export async function installStartupData(
  initial: InitialData,
  _storage: ISqlStorage,
): Promise<void> {
  void _storage;
  normalizeSettingsDefaults(initial.settings);

  const language = initial.settings.language;
  if (language) {
    await changeLanguage(language);
  }
}
