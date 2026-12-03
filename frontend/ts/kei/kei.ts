import { appSettings } from "src/ts/storage/sql/settingsStorage.svelte";
import { hubURL } from "../characterCards";

export function keiServerURL() {
  const db = appSettings;
  if (db.keiServerURL) return db.keiServerURL;
  return hubURL + "/kei";
}
