import { alertAddCharacter } from "../alert";
import {
  MobileGUIStack,
  OpenRealmStore,
  selectedCharID,
} from "../stores.svelte";
import {
  characterListState,
  refreshCharacterList,
} from "../storage/sql/activeCharacter.svelte";
import { importCharacter } from "./cards/import";
import { createNewGroup } from "../process/group";
import { changeChar, createNewCharacter } from "./operations";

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
    selectedCharID.set(-1);
    OpenRealmStore.set(true);
    MobileGUIStack.set(0);
    return;
  }
  reseter();
  let newIndex = -1;
  switch (r) {
    case "createfromScratch":
      newIndex = await createNewCharacter();
      break;
    case "createGroup":
      newIndex = await createNewGroup();
      break;
    case "importCharacter":
      await importCharacter();
      await refreshCharacterList();
      newIndex = characterListState.items.length - 1;
      break;
    default:
      MobileGUIStack.set(1);
      return;
  }
  if (newIndex >= 0 && characterListState.items[newIndex]) {
    await changeChar(newIndex);
  }

  MobileGUIStack.set(1);
}
