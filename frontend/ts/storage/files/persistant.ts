import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { alertNormal } from "../../gui/alert";
import { language } from "src/lang";
import { isTauri, isNodeServer, isFirefox } from "src/ts/core/platform";

async function requestPersistantStorageMain(): Promise<boolean> {
  if (navigator.storage && typeof navigator.storage.persist === "function") {
    if (await navigator.storage.persisted()) return true;

    //if is chromium
    const isChromium = "chrome" in window;
    if (isChromium) {
      //chromium requires notification to persist
      alertNormal(
        "For chromium based browsers, you need to allow notifications to persist data",
      );
      const status = await Notification.requestPermission();

      if (status === "granted") return navigator.storage.persist();
    }

    if (isFirefox) {
      //firefox can just ask for persist
      return navigator.storage.persist();
    }

    return false;
  }
  return false;
}

/**
 * Returns whether requesting persistent browser storage is recommended.
 */
export async function persistantStorageRecommended(): Promise<boolean> {
  if (
    navigator.storage &&
    typeof navigator.storage.persist === "function" &&
    !isTauri &&
    !isNodeServer
  ) {
    if (await navigator.storage.persisted()) return false;

    const sql = await getSqlStorage();
    const characterCount = await sql.character.count();
    if (characterCount > 5) return true;
  }
  return false;
}

/**
 * Requests persistent browser storage and notifies the user of the outcome.
 */
export async function requestPersistantStorage(): Promise<boolean> {
  const status = await requestPersistantStorageMain();
  if (status) alertNormal(language.persistentStorageSuccess);
  else alertNormal(language.persistentStorageFail);

  return status;
}
