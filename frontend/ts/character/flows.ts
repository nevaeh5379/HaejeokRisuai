import { alertAddCharacter } from "../gui/alert";
import {
  MobileGUIStack,
  OpenRealmStore,
  selectedCharID,
} from "../core/stores.svelte";
import { clearActiveSelection } from "../storage/sql/activeSelection.svelte";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { importCharacter } from "./cards/import";
import { createNewGroup } from "../process/chat/group";
import { changeChar, createNewCharacter } from "./operations";
import { getCharacterListItemByIndex } from "./lookup";

/**
 * Opens the add-character flow (create scratch, create group, import card, or Realm).
 */
export async function addCharacter(
  arg: {
    reseter?: () => void;
  } = {},
): Promise<void> {
  MobileGUIStack.set(100);
  const reseter = arg.reseter ?? (() => {});
  const r = await alertAddCharacter();
  if (r === "importFromRealm") {
    clearActiveSelection();
    selectedCharID.set(-1);
    OpenRealmStore.set(true);
    MobileGUIStack.set(0);
    return;
  }
  reseter();
  let newIndex: number;
  switch (r) {
    case "createfromScratch":
      newIndex = await createNewCharacter();
      break;
    case "createGroup":
      newIndex = await createNewGroup();
      break;
    case "importCharacter": {
      await importCharacter();
      const sql = await getSqlStorage();
      newIndex = (await sql.character.count()) - 1;
      break;
    }
    default:
      MobileGUIStack.set(1);
      return;
  }
  if (newIndex >= 0) {
    const item = await getCharacterListItemByIndex(newIndex);
    if (item) await changeChar(newIndex);
  }

  MobileGUIStack.set(1);
}
