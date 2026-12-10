import { appSettings } from "../storage/sql/settingsStorage.svelte";
import { characterListState } from "../storage/sql/activeCharacter.svelte";

/**
 * Checks and updates the character order in the database.
 * Ensures that all characters are properly ordered and removes any invalid entries.
 */
export function checkCharOrder() {
  appSettings.characterOrder = appSettings.characterOrder ?? [];
  const ordered = new Set<string>();
  for (let i = 0; i < appSettings.characterOrder.length; i++) {
    const folder = appSettings.characterOrder[i];
    if (typeof folder !== "string" && folder) {
      for (const f of folder.data) ordered.add(f);
    }

    if (typeof folder === "string") ordered.add(folder);
  }

  const charIdList = new Set<string>();

  for (let i = 0; i < characterListState.items.length; i++) {
    const char = characterListState.items[i];
    const charId = char.chaId;
    charIdList.add(charId);

    if (!ordered.has(charId)) {
      if (charId !== "§temp" && charId !== "§playground") {
        appSettings.characterOrder.push(charId);
      }
    }
  }

  for (let i = 0; i < appSettings.characterOrder.length; i++) {
    const data = appSettings.characterOrder[i];
    if (typeof data !== "string") {
      if (!data) {
        appSettings.characterOrder.splice(i, 1);
        i--;
        continue;
      }
      if (data.data.length === 0) {
        appSettings.characterOrder.splice(i, 1);
        i--;
        continue;
      }
      for (let i2 = 0; i2 < data.data.length; i2++) {
        const data2 = data.data[i2];
        if (!charIdList.has(data2)) {
          data.data.splice(i2, 1);
          i2--;
        }
      }
      appSettings.characterOrder[i] = data;
    } else if (!charIdList.has(data)) {
      appSettings.characterOrder.splice(i, 1);
      i--;
    }
  }
}
