import { BaseDirectory, readDir, readFile } from "@tauri-apps/plugin-fs";
import { z } from "zod";
import { isTauri } from "../../platform";
import { alertNormal, alertSelect } from "../../../gui/alert";
import { decodeRisuSave } from "../../../storage/backup/risuSave";
import { installStartupData } from "../../../storage/database/databaseLifecycle";
import { forageStorage } from "../storage";
import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";
import type { Database } from "@risuai/protocol/domain/legacy/database.ts";

const decodedDatabaseSchema = z.custom<Database>(
  (value) =>
    typeof value === "object" && value !== null && !Array.isArray(value),
);

/**
 * Retrieves the database backups.
 *
 * @returns {Promise<number[]>} - A promise that resolves to an array of backup timestamps.
 */
export async function getDbBackups() {
  // SQL-only: return revision IDs from the SQL backend.
  // Legacy database.bin backups are no longer created or managed.
  try {
    const { getSqlStorage } = await import(
      "../../../storage/sql/sqlStorageFactory"
    );
    const storage = await getSqlStorage();
    if (!storage.isEnabled()) return [];

    const revisions = await storage.revision.list(20);
    return revisions.map((r) => r.id);
  } catch {
    return [];
  }
}

export async function loadInternalBackup() {
  const keys = isTauri
    ? (await readDir("database", { baseDir: BaseDirectory.AppData })).map(
        (v) => {
          return v.name;
        },
      )
    : await forageStorage.keys();
  const internalBackups: string[] = [];
  for (const key of keys) {
    if (key.includes("dbbackup-")) internalBackups.push(key);
  }

  const selectOptions = [
    "Cancel",
    ...internalBackups.map((a) => {
      return new Date(
        parseInt(a.replace("database/dbbackup-", "").replace("dbbackup-", "")) *
          100,
      ).toLocaleString();
    }),
  ];

  const alertResult = parseInt(await alertSelect(selectOptions)) - 1;

  if (alertResult === -1) return;

  const selectedBackup = internalBackups[alertResult];

  const data = isTauri
    ? await readFile("database/" + selectedBackup, {
        baseDir: BaseDirectory.AppData,
      })
    : await forageStorage.getItem(selectedBackup);

  const decodedRaw: unknown = await decodeRisuSave(
    new Uint8Array(Buffer.from(data)),
  );
  const decoded = decodedDatabaseSchema.safeParse(decodedRaw);
  if (!decoded.success) {
    throw new Error("Decoded backup is not a database object");
  }
  const database = decoded.data;
  const { getSqlStorage } = await import(
    "../../../storage/sql/sqlStorageFactory"
  );
  const storage = await getSqlStorage();
  const { restoreUpstreamPluginStorage } = await import(
    "@risuai/backup-core/upstreamPluginStorage"
  );
  const { getColdStorageItem } = await import(
    "../../../process/coldstorage/coldstorage.svelte"
  );
  database.pluginCustomStorage = await restoreUpstreamPluginStorage(
    parseJsonObject(database.pluginCustomStorage) ?? undefined,
    getColdStorageItem,
  );
  await storage.replace(database);
  const { loadInitialData } = await import(
    "../../../bootstrap/loadInitialData"
  );
  const startup = await loadInitialData(storage);

  await installStartupData(startup, storage);
  alertNormal("Loaded backup");
}
