import localforage from "localforage";
import { hasher } from "src/ts/util/hash";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { PluginMetadata } from "@risuai/protocol/domain/pluginTypes.ts";
import {
  createPluginScriptHashGetter,
  getPluginPermissionKey,
  PluginPermissionSessionCache,
  type PluginPermission,
} from "./pluginPermissionCache";

export type PluginPermissionState = "ask" | "allow" | "deny";

export const pluginPermissionList: readonly PluginPermission[] = [
  "fetchLogs",
  "db",
  "mainDom",
  "replacer",
  "provider",
  "sendChat",
  "inlay",
];

export const permissionSessionCache = new PluginPermissionSessionCache();
export const permissionForage = localforage.createInstance({
  name: "plugin_permissions",
  storeName: "plugin_permissions",
});

export function getPermissionLastGrantTimeKey(
  pluginName: string,
  permission: PluginPermission,
): string {
  return `${pluginName}_${permission}_lastGrantTime`;
}

export async function getPluginScriptHash(
  plugin: PluginMetadata,
): Promise<string> {
  const sql = await getSqlStorage();
  const row = await sql.plugin.read(plugin.id, "script");
  return createPluginScriptHashGetter(row.script ?? "", hasher)();
}

export async function getStoredPluginPermissions(
  scriptHash: string,
): Promise<Record<PluginPermission, PluginPermissionState>> {
  const result: Record<PluginPermission, PluginPermissionState> = {
    fetchLogs: "ask",
    db: "ask",
    mainDom: "ask",
    replacer: "ask",
    provider: "ask",
    sendChat: "ask",
    inlay: "ask",
  };
  await Promise.all(
    pluginPermissionList.map(async (permission) => {
      const stored = await permissionForage.getItem<boolean>(
        getPluginPermissionKey(scriptHash, permission),
      );
      result[permission] =
        stored === true ? "allow" : stored === false ? "deny" : "ask";
    }),
  );
  return result;
}

export async function setStoredPluginPermission(
  pluginName: string,
  scriptHash: string,
  permission: PluginPermission,
  state: PluginPermissionState,
): Promise<void> {
  const key = getPluginPermissionKey(scriptHash, permission);
  const lastGrantTimeKey = getPermissionLastGrantTimeKey(
    pluginName,
    permission,
  );
  if (state === "ask") {
    await permissionForage.removeItem(key);
    await permissionForage.removeItem(lastGrantTimeKey);
    permissionSessionCache.delete(scriptHash, permission);
    return;
  }
  const granted = state === "allow";
  await permissionForage.setItem(key, granted);
  if (granted) {
    await permissionForage.setItem(lastGrantTimeKey, Date.now());
  } else {
    await permissionForage.removeItem(lastGrantTimeKey);
  }
  permissionSessionCache.set(scriptHash, permission, granted);
}
