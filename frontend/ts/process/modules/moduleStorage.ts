import type { RisuModule } from "../../../../shared/protocol/domain/modules.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import { batchStorageNotifications } from "../../storage/sql/storageEvents.svelte";

const MODULE_CATALOG_KEYS = [
  "name",
  "description",
  "namespace",
  "folderId",
  "hideIcon",
  "icon",
  "mcp",
  "subModel",
  "lowLevelAccess",
  "subModelRequestRules",
] as const;

export async function listModuleCatalog(storage?: ISqlStorage) {
  const sql = storage ?? (await getSqlStorage());
  const total = await sql.module.count();
  if (total === 0) return [];
  const rows = await sql.module.list(
    { offset: 0, limit: total },
    ...MODULE_CATALOG_KEYS,
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    namespace: row.namespace,
    folderId: row.folderId,
    hideIcon: row.hideIcon,
    icon: row.icon,
    mcp: row.mcp,
    subModel: row.subModel,
    lowLevelAccess: row.lowLevelAccess,
    subModelRequestRules: row.subModelRequestRules,
  }));
}

export async function loadModuleById(
  id: string,
  storage?: ISqlStorage,
): Promise<RisuModule | null> {
  const sql = storage ?? (await getSqlStorage());
  try {
    const { position, ...module } = await sql.module.read(id);
    void position;
    return module;
  } catch {
    return null;
  }
}

export async function loadModulesByIds(
  ids: readonly string[],
  storage?: ISqlStorage,
): Promise<RisuModule[]> {
  const uniqueIds = [...new Set(ids.filter(Boolean))];
  if (uniqueIds.length === 0) return [];
  const sql = storage ?? (await getSqlStorage());
  const rows = await sql.module.readMany(uniqueIds);
  return rows.map(({ position, ...module }) => {
    void position;
    return module;
  });
}

export async function installModule(
  module: RisuModule,
  storage?: ISqlStorage,
): Promise<string> {
  const sql = storage ?? (await getSqlStorage());
  return batchStorageNotifications(async () => {
    const created = await sql.module.create(module.name || "Untitled Module");
    const { id: ignoredId, ...patch } = module;
    void ignoredId;
    await created.update(patch);
    const currentOrder = (await sql.setting.get("moduleOrder")) ?? [];
    if (!currentOrder.includes(created.id)) {
      await sql.setting.set("moduleOrder", [...currentOrder, created.id]);
    }
    return created.id;
  });
}

export async function loadPersonaById(id: string, storage?: ISqlStorage) {
  const sql = storage ?? (await getSqlStorage());
  try {
    return await sql.persona.read(id);
  } catch {
    return null;
  }
}
