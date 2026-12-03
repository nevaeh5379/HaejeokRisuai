import type { DatabaseSettings } from "@risuai/protocol/domain/database.ts";
import type {
  PresetSettingKey,
  PresetSettings,
} from "@risuai/protocol/domain/presetSchema.ts";
import type { PluginStorageValue } from "@risuai/protocol/domain/pluginTypes.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { getSqlStorage, hasSqlStorage } from "./sqlStorageFactory";
import {
  PRESET_STORE_SETTING_KEYS,
  SETTINGS_STORE_EXCLUDED_KEYS,
} from "./sqlDeferredSettings";
import { safeStructuredClone } from "../../polyfill";
import { flushAuthorNoteEditors } from "../../authorNoteEditor";
import {
  flushPendingCharacterWrites,
  hasPendingCharacterWrites,
} from "./characterStorage.svelte";

export type PresetState = PresetSettings;
export type SettingsState = Omit<
  DatabaseSettings,
  PresetSettingKey | "personas" | "selectedPersona"
>;
export type SettingsKey = keyof SettingsState;

const EXCLUDED_KEYS = new Set<string>([
  ...SETTINGS_STORE_EXCLUDED_KEYS,
  ...PRESET_STORE_SETTING_KEYS,
]);

/**
 * Reactive root application settings hydrated from {@link ISqlStorage.setting}.
 * All mutations persist directly through `storage.setting.set` / `delete`.
 */
export const appSettings: SettingsState = $state({} as SettingsState);

let bootstrapModuleIntegration: string | undefined;
let unloadedDeferredKeys = new Set<string>();
let loadedDeferredKeys = new Set<string>();
let pluginCustomStorageKeySet = new Set<string>();

let baselineSnapshots = new Map<string, string>();
let suppressAutoSave = false;
let autoSaveCleanup: (() => void) | null = null;
const pendingKeyTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pendingWrites = new Set<Promise<unknown>>();

function serialize(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return String(value);
  }
}

function trackWrite<T>(p: Promise<T>): Promise<T> {
  pendingWrites.add(p);
  void p.finally(() => pendingWrites.delete(p));
  return p;
}

function persistSettingKeyNow(key: string): void {
  if (!hasSqlStorage() || EXCLUDED_KEYS.has(key)) return;
  const val = safeStructuredClone(
    $state.snapshot((appSettings as Record<string, unknown>)[key]),
  );
  void trackWrite(
    getSqlStorage().then((sql) =>
      val === undefined
        ? sql.setting.delete(key)
        : sql.setting.set(key, val),
    ),
  );
}

function scheduleSettingKeySave(key: string): void {
  if (EXCLUDED_KEYS.has(key)) return;
  const existing = pendingKeyTimers.get(key);
  if (existing) clearTimeout(existing);
  pendingKeyTimers.set(
    key,
    setTimeout(() => {
      pendingKeyTimers.delete(key);
      persistSettingKeyNow(key);
    }, 150),
  );
}

function startSettingsAutoSave(): void {
  if (autoSaveCleanup) return;
  autoSaveCleanup = $effect.root(() => {
    $effect(() => {
      const record = appSettings as Record<string, unknown>;
      for (const key of Object.keys(record)) {
        if (EXCLUDED_KEYS.has(key)) continue;
        const val = $state.snapshot(record[key]);
        const serialized = serialize(val);
        if (!suppressAutoSave && baselineSnapshots.get(key) !== serialized) {
          baselineSnapshots.set(key, serialized);
          scheduleSettingKeySave(key);
        }
      }
    });
  });
}

/**
 * Installs initial startup settings loaded via {@link loadInitialData}.
 *
 * @param initial - Initial settings map.
 * @param deferredKeys - Deferred setting keys not yet loaded at startup.
 */
export function installInitialSettings(
  initial: Partial<DatabaseSettings>,
  deferredKeys: readonly string[] = [],
): void {
  bootstrapModuleIntegration = (
    initial as Record<string, unknown>
  ).moduleIntergration as string | undefined;
  unloadedDeferredKeys = new Set(deferredKeys);
  loadedDeferredKeys = new Set();

  suppressAutoSave = true;
  try {
    const record = appSettings as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      delete record[key];
    }
    baselineSnapshots = new Map();
    for (const [key, value] of Object.entries(initial)) {
      if (EXCLUDED_KEYS.has(key)) continue;
      record[key] = safeStructuredClone(value);
      baselineSnapshots.set(key, serialize(value));
    }
  } finally {
    suppressAutoSave = false;
  }
  startSettingsAutoSave();
}

/**
 * Returns the legacy `moduleIntergration` value captured during bootstrap for
 * one-time preset migration.
 */
export function getBootstrapModuleIntegration(): string | undefined {
  return bootstrapModuleIntegration;
}

/**
 * Releases temporary bootstrap-only state after preset initialization.
 */
export function releaseBootstrapSettingsState(): void {
  bootstrapModuleIntegration = undefined;
}

/**
 * Sets a root setting key and persists it directly through {@link ISqlStorage.setting.set}.
 *
 * @param key - Setting key.
 * @param value - Setting value.
 */
export async function setSetting<K extends SettingsKey>(
  key: K,
  value: SettingsState[K],
): Promise<void> {
  const k = key as string;
  suppressAutoSave = true;
  try {
    (appSettings as Record<string, unknown>)[k] = value;
    baselineSnapshots.set(k, serialize($state.snapshot(value)));
  } finally {
    suppressAutoSave = false;
  }
  const timer = pendingKeyTimers.get(k);
  if (timer) {
    clearTimeout(timer);
    pendingKeyTimers.delete(k);
  }
  if (!hasSqlStorage() || EXCLUDED_KEYS.has(k)) return;
  const sql = await getSqlStorage();
  const cloned = safeStructuredClone($state.snapshot(value));
  await trackWrite(
    cloned === undefined ? sql.setting.delete(k) : sql.setting.set(k, cloned),
  );
}

/**
 * Applies a setting key update received from SQL storage without scheduling a
 * redundant write back.
 */
export function applyRemoteSettingKey(
  key: string,
  value: unknown,
  exists: boolean,
): void {
  if (EXCLUDED_KEYS.has(key)) return;
  suppressAutoSave = true;
  try {
    const record = appSettings as Record<string, unknown>;
    if (exists) {
      record[key] = safeStructuredClone(value);
      baselineSnapshots.set(key, serialize(value));
    } else {
      delete record[key];
      baselineSnapshots.delete(key);
    }
  } finally {
    suppressAutoSave = false;
  }
}

/**
 * Returns whether a deferred setting key has already been loaded from SQL.
 */
export function isDeferredSettingLoaded(key: string): boolean {
  return !unloadedDeferredKeys.has(key) || loadedDeferredKeys.has(key);
}

/**
 * Lazy-loads a deferred setting key directly from {@link ISqlStorage.setting.get}.
 *
 * @param key - Deferred setting key to hydrate.
 * @param storage - Optional SQL storage instance.
 */
export async function ensureDeferredSettingLoaded(
  key: string,
  storage?: ISqlStorage,
): Promise<void> {
  if (loadedDeferredKeys.has(key)) return;
  const sql = storage ?? (hasSqlStorage() ? await getSqlStorage() : null);
  if (!sql) return;
  const value = await sql.setting.get(key);
  unloadedDeferredKeys.delete(key);
  loadedDeferredKeys.add(key);
  applyRemoteSettingKey(key, value, value !== undefined);
}

/**
 * Refreshes already-loaded deferred setting keys directly from {@link ISqlStorage.setting.getMany}.
 *
 * @param keys - Keys reported as changed.
 */
export async function refreshLoadedDeferredSettings(
  keys: Iterable<string>,
): Promise<void> {
  if (!hasSqlStorage()) return;
  const toRefresh = [...keys].filter((k) => loadedDeferredKeys.has(k));
  if (toRefresh.length === 0) return;
  const sql = await getSqlStorage();
  const values = await sql.setting.getMany(toRefresh);
  for (const key of toRefresh) {
    applyRemoteSettingKey(key, values.get(key), values.has(key));
  }
}

/**
 * Returns a detached plain snapshot of currently loaded settings.
 */
export function getSettingsRecord(): Partial<SettingsState> {
  return safeStructuredClone($state.snapshot(appSettings));
}

/**
 * Returns whether any direct setting write is pending or in flight.
 */
export function hasPendingSettingWrites(): boolean {
  return pendingKeyTimers.size > 0 || pendingWrites.size > 0;
}

/**
 * Flushes all pending debounced setting writes directly to {@link ISqlStorage.setting}.
 */
export async function flushPendingSettingWrites(): Promise<void> {
  for (const [key, timer] of pendingKeyTimers.entries()) {
    clearTimeout(timer);
    pendingKeyTimers.delete(key);
    persistSettingKeyNow(key);
  }
  if (pendingWrites.size > 0) {
    await Promise.allSettled([...pendingWrites]);
  }
}

/**
 * Flushes all pending debounced writes across author-note editors, characters/chats,
 * and settings before backup or storage sync.
 */
export async function flushAllPendingSqlWrites(): Promise<void> {
  await flushAuthorNoteEditors();
  await Promise.all([
    flushPendingCharacterWrites(),
    flushPendingSettingWrites(),
  ]);
  if (hasPendingCharacterWrites() || hasPendingSettingWrites()) {
    throw new Error(
      "Cannot snapshot storage while database writes are pending",
    );
  }
}

// ── Direct ISqlStorage.pluginCustomStorage helpers ──────────────────────────

/**
 * Hydrates the lightweight key index for `pluginCustomStorage` at startup
 * without loading any values into memory.
 */
export function hydratePluginCustomStorageKeyList(keys: readonly string[]): void {
  pluginCustomStorageKeySet = new Set(keys);
}

/**
 * Returns the known `pluginCustomStorage` key names.
 */
export function getPluginCustomStorageKeys(): string[] {
  return [...pluginCustomStorageKeySet];
}

/**
 * Returns whether a key exists in `pluginCustomStorage`.
 */
export function hasPluginCustomStorageKey(key: string): boolean {
  return pluginCustomStorageKeySet.has(key);
}

/**
 * Reads a `pluginCustomStorage` value directly from {@link ISqlStorage.pluginCustomStorage.get}.
 */
export async function loadPluginCustomStorageKey(
  key: string,
): Promise<PluginStorageValue> {
  const sql = await getSqlStorage();
  return sql.pluginCustomStorage.get(key);
}

/**
 * Writes a `pluginCustomStorage` value directly through {@link ISqlStorage.pluginCustomStorage.set}.
 */
export async function setPluginCustomStorageKey(
  key: string,
  value: PluginStorageValue,
): Promise<void> {
  pluginCustomStorageKeySet.add(key);
  const sql = await getSqlStorage();
  await trackWrite(sql.pluginCustomStorage.set(key, value));
}

/**
 * Deletes a `pluginCustomStorage` key directly through {@link ISqlStorage.pluginCustomStorage.delete}.
 */
export async function removePluginCustomStorageKey(key: string): Promise<void> {
  pluginCustomStorageKeySet.delete(key);
  const sql = await getSqlStorage();
  await trackWrite(sql.pluginCustomStorage.delete(key));
}

/**
 * Clears all `pluginCustomStorage` entries directly through {@link ISqlStorage.pluginCustomStorage.clear}.
 */
export async function clearPluginCustomStorage(): Promise<void> {
  pluginCustomStorageKeySet.clear();
  const sql = await getSqlStorage();
  await trackWrite(sql.pluginCustomStorage.clear());
}

/**
 * Applies a remote `pluginCustomStorage` key notification.
 */
export function applyRemotePluginCustomStorageKey(
  key: string,
  _value: PluginStorageValue,
): void {
  pluginCustomStorageKeySet.add(key);
}

/**
 * Applies a remote `pluginCustomStorage` delete notification.
 */
export function applyRemotePluginCustomStorageDelete(key: string): void {
  pluginCustomStorageKeySet.delete(key);
}

/**
 * Applies a remote `pluginCustomStorage` clear notification.
 */
export function applyRemotePluginCustomStorageClear(): void {
  pluginCustomStorageKeySet.clear();
}
