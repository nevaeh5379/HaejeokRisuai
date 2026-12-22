import { downloadFile } from "../../core/globalApi.svelte";
import { alertNormal } from "../../gui/alert";
import * as m from "src/paraglide/messages";
import { createBackupDatabaseSnapshot } from "../../drive/backup/local";

export async function exportAsDataset() {
  const db = await createBackupDatabaseSnapshot();

  const dataset = [];
  for (const char of db.characters) {
    if (char.type === "group") continue;

    for (const chat of char.chats) {
      dataset.push({
        name: char.name,
        description: char.desc,
        chats: chat.message,
        lorebook: char.globalLore,
      });
    }
  }

  await downloadFile(
    "dataset.json",
    Buffer.from(JSON.stringify(dataset, null, 4), "utf-8"),
  );

  alertNormal(m.successExport());
}
