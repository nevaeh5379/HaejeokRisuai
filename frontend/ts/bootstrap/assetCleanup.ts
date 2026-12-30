import { z } from "zod";
import {
  exists,
  mkdir,
  readDir,
  readFile,
  remove,
  writeFile,
  BaseDirectory,
} from "@tauri-apps/plugin-fs";
import {
  forageStorage,
  getBasename,
  getUncleanables,
} from "../core/globalApi.svelte";
import { isNodeServer, isTauri } from "../core/platform";
import {
  getRemoteSaveCleanupAction,
  getRemoteSavePayloadName,
} from "../storage/backup/remoteSaveCleanup";
import { getSqlRuntime } from "../storage/sql/sqlRuntime";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";

/**
 * Minimal file operations the startup asset sweep needs. Lets the cleanup
 * algorithm be written once and run against both the Tauri app-data
 * directory and the browser forage storage.
 */
interface StartupFs {
  /** Full keys of all entries below `dir` (e.g. "assets/foo.bin"). */
  list(dir: string): Promise<string[]>;
  exists(path: string): Promise<boolean>;
  read(path: string): Promise<Uint8Array | null>;
  write(path: string, data: Uint8Array): Promise<void>;
  remove(path: string): Promise<void>;
}

function createTauriStartupFs(): StartupFs {
  const base = { baseDir: BaseDirectory.AppData };
  return {
    async list(dir) {
      // "remotes" is created on first run so the sweep below sees it.
      // The same guard keeps a missing "assets" dir from throwing.
      if (!(await exists(dir, base))) await mkdir(dir, base);

      const entries = await readDir(dir, base);
      return entries.map((entry) => `${dir}/${entry.name}`);
    },
    async exists(path) {
      return exists(path, base);
    },
    async read(path) {
      return readFile(path, base);
    },
    async write(path, data) {
      await writeFile(path, data, base);
    },
    async remove(path) {
      await remove(path, base);
    },
  };
}

function createForageStartupFs(): StartupFs {
  return {
    async list(dir) {
      const prefix = `${dir}/`;
      return (await forageStorage.keys()).filter((key) =>
        key.startsWith(prefix),
      );
    },
    async exists(path) {
      return (await forageStorage.keys()).includes(path);
    },
    async read(path) {
      const value: unknown = await forageStorage.getItem(path);
      return value instanceof Uint8Array ? value : null;
    },
    async write(path, data) {
      await forageStorage.setItem(path, data);
    },
    async remove(path) {
      await forageStorage.removeItem(path);
    },
  };
}

/**
 * Deletes every entry under `dir` whose basename is not in `uncleanable`.
 * `uncleanable` is keyed by basename, and `getBasename` normalizes both
 * bare names (Tauri) and full keys (forage), so one loop serves both.
 */
async function sweepUncleanableAssets(
  fs: StartupFs,
  dir: string,
  uncleanable: Set<string>,
): Promise<void> {
  const keys = await fs.list(dir);
  for (const key of keys) {
    try {
      const basename = getBasename(key);
      if (!uncleanable.has(basename)) await fs.remove(key);
    } catch {
      console.log("error", key);
    }
  }
}

const remoteSaveMetaFileSchema = z.strictObject({
  lastUsed: z.number().finite(),
});

interface RemoteSaveMeta {
  hasMeta: boolean;
  lastUsed: number | undefined;
}

/**
 * Reads the `.meta` bookkeeping file of a remote save payload. A corrupt
 * meta content still counts as "seen" so the grace clock keeps running.
 * 원격 세이브 페이로드의 `.meta` 기록 파일을 읽음. 손상된 메타 내용도
 * "확인됨"으로 간주해 유예 시계가 계속 진행되도록 함.
 */
async function readRemoteSaveMeta(
  fs: StartupFs,
  metaPath: string,
): Promise<RemoteSaveMeta> {
  let meta: Uint8Array | null;
  try {
    meta = await fs.read(metaPath);
  } catch {
    return { hasMeta: false, lastUsed: undefined };
  }
  if (!meta) return { hasMeta: false, lastUsed: undefined };
  try {
    const parsed = remoteSaveMetaFileSchema.safeParse(
      JSON.parse(new TextDecoder().decode(meta)),
    );
    return {
      hasMeta: true,
      lastUsed: parsed.success ? parsed.data.lastUsed : undefined,
    };
  } catch {
    return { hasMeta: true, lastUsed: undefined };
  }
}

/**
 * Applies the cleanup policy to a single stale remote save payload.
 * 오래된 단일 원격 세이브 페이로드에 정리 정책을 적용함.
 */
async function cleanupRemoteSave(
  fs: StartupFs,
  key: string,
  activeCharacterIds: Set<string>,
): Promise<void> {
  const fileName = getBasename(key);
  const payloadName = getRemoteSavePayloadName(fileName);
  if (!payloadName || activeCharacterIds.has(payloadName)) return;

  const metaPath = `${key}.meta`;
  const meta = await readRemoteSaveMeta(fs, metaPath);
  const cleanupAction = getRemoteSaveCleanupAction({
    fileName,
    activeCharacterIds,
    hasMeta: meta.hasMeta,
    metaLastUsed: meta.lastUsed,
  });
  if (cleanupAction === "create-meta") {
    await fs.write(
      metaPath,
      new TextEncoder().encode(JSON.stringify({ lastUsed: Date.now() })),
    );
  } else if (cleanupAction === "delete") {
    await fs.remove(key);
    await fs.remove(metaPath);
  }
}

/**
 * Removes remote save payloads that are no longer referenced by any
 * character. Stale entries get a `.meta` bookkeeping file on first sight
 * and are only deleted once they stayed unused beyond the cleanup grace
 * period. The policy (including the grace duration) lives in
 * `remoteSaveCleanup.ts` so it stays defined in exactly one place.
 */
async function cleanupRemoteSaves(
  fs: StartupFs,
  activeCharacterIds: Set<string>,
): Promise<void> {
  const keys = await fs.list("remotes");
  for (const key of keys) {
    try {
      await cleanupRemoteSave(fs, key, activeCharacterIds);
    } catch {
      console.log("error", key);
    }
  }
}

/**
 * Purges chunks of data that are not needed.
 */
export async function cleanChunks(): Promise<void> {
  // SQL startup intentionally keeps character details lazy. A destructive
  // asset sweep cannot prove that images referenced by unhydrated fields
  // (emotionImages/additionalAssets/VITS/etc.) are unused, so never delete
  // local assets from a partial SQL snapshot.
  if (isNodeServer || getSqlRuntime().isSql) return;

  const sql = await getSqlStorage();
  const settings = await sql.setting.getMany([
    "coldstorage",
    "customBackground",
    "characterOrder",
  ]);
  if (settings.coldstorage) return;

  // Character documents live exclusively in SQL storage. Without an active
  // SQL runtime there is no authoritative character list, so a destructive
  // sweep cannot identify protected assets and is skipped entirely.
  const characterCount = await sql.character.count();
  if (characterCount === 0) return;
  const characters = await sql.character.list({
    offset: 0,
    limit: characterCount,
  });
  const personaCount = await sql.persona.count();
  const personas =
    personaCount > 0
      ? await sql.persona.list(
          { offset: 0, limit: personaCount },
          "name",
          "icon",
          "personaPrompt",
          "embeddedModule",
        )
      : [];

  const uncleanable = new Set(
    await getUncleanables(
      {
        customBackground: settings.customBackground,
        characterOrder: settings.characterOrder,
        personas,
      },
      "basename",
    ),
  );
  for (const character of characters) {
    if (character.image) uncleanable.add(getBasename(character.image));
  }

  const fs: StartupFs = isTauri
    ? createTauriStartupFs()
    : createForageStartupFs();
  await sweepUncleanableAssets(fs, "assets", uncleanable);
  await cleanupRemoteSaves(
    fs,
    new Set(characters.map((v) => v.chaId)),
  );
}
