import { SvelteMap, SvelteSet } from "svelte/reactivity";
export { pluginHooks as pluginV2 } from "./apiV3/hooks";
export type {
  EditFunction,
  PluginV2ProviderArgument,
  PluginV2ProviderOptions,
} from "./apiV3/hooks";
import { writable } from "svelte/store";
import { v4 } from "uuid";
import * as m from "src/paraglide/messages";
import { alertConfirm, alertError } from "../gui/alert";
import { selectSingleFile } from "../util/util";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import { hotReloading } from "../core/stores.svelte";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { PluginCrashGuard } from "./pluginCrashGuard";
import type { PluginMetadata } from "@risuai/protocol/domain/pluginTypes.ts";
import { isSafeModeEnabled } from "../core/safeMode";

export const customProviderStore = writable<string[]>([]);

export async function createBlankPlugin() {
  await importPlugin(
    `
//@name New Plugin
//@display-name New Plugin Display Name
//@api 3.0
//@arg example_arg string

Risuai.log("Hello from New Plugin!");
`.trim(),
  );
}

const compareVersions = (v1: string, v2: string): 0 | 1 | -1 => {
  const v1parts = v1.split(".").map(Number);
  const v2parts = v2.split(".").map(Number);
  const len = Math.max(v1parts.length, v2parts.length);
  for (let i = 0; i < len; i++) {
    const part1 = v1parts[i] || 0;
    const part2 = v2parts[i] || 0;
    if (part1 > part2) return 1;
    if (part1 < part2) return -1;
  }
  return 0;
};

const updateCache = new SvelteMap<
  string,
  { version: string; updateURL: string } | undefined
>();

/**
 * Reports whether a candidate version is newer than the current one.
 * 후보 버전이 현재 버전보다 새것인지 보고합니다.
 *
 * @param candidate - Candidate version string. 후보 버전 문자열입니다.
 * @param current - Current version string, if known. 현재 버전 문자열이 있으면 그 문자열입니다.
 * @returns `true` when the candidate is newer. 후보가 더 새것이면 `true`입니다.
 */
function isNewerPluginVersion(candidate: string, current: string | undefined): boolean {
  return compareVersions(candidate, current || "0.0.0") === 1;
}

/**
 * Fetches the latest version declared by a plugin update URL, if any.
 * 플러그인 업데이트 URL에서 선언된 최신 버전을 가져옵니다.
 *
 * @param updateURL - Update URL to fetch. 가져올 업데이트 URL입니다.
 * @returns Latest version string, or `null`. 최신 버전 문자열이거나 `null`입니다.
 */
async function fetchLatestPluginVersion(updateURL: string): Promise<string | null> {
  const response = await fetch(updateURL, {
    method: "GET",
    headers: { Range: "bytes=0-512" },
  });
  if (response.status < 200 || response.status >= 300) return null;
  const text = await response.text();
  const match = text.match(/\/\/@version\s+([^\s]+)/);
  return match?.[1]?.trim() ?? null;
}

export const checkPluginUpdate = async (plugin: PluginMetadata) => {
  try {
    if (!plugin.updateURL) return;
    if (updateCache.has(plugin.name)) {
      const cached = updateCache.get(plugin.name);
      if (cached && isNewerPluginVersion(cached.version, plugin.versionOfPlugin)) {
        return cached;
      }
    }
    const latestVersion = await fetchLatestPluginVersion(plugin.updateURL);
    if (latestVersion && isNewerPluginVersion(latestVersion, plugin.versionOfPlugin)) {
      const result = { version: latestVersion, updateURL: plugin.updateURL };
      updateCache.set(plugin.name, result);
      return result;
    }
  } catch (error) {
    console.warn("Failed to check plugin update:", error);
  }
};

export async function updatePlugin(plugin: PluginMetadata) {
  try {
    if (!plugin.updateURL) return false;

    const response = await fetch(plugin.updateURL);
    if (response.status >= 200 && response.status < 300) {
      const jsFile = await response.text();
      await importPlugin(jsFile, {
        isUpdate: true,
        originalPluginName: plugin.name,
      });
      return true;
    }
  } catch (error) {
    console.error("Failed to update plugin:", error);
  }
  return false;
}

export interface ImportPluginOptions {
  isUpdate?: boolean;
  originalPluginName?: string;
  isHotReload?: boolean;
  isTypescript?: boolean;
}

type PluginApiVersion = "2.0" | "2.1" | "3.0";

interface PluginHeaderDraft {
  name: string;
  displayName: string | undefined;
  arguments: { [key: string]: "int" | "string" | string[] };
  realArg: { [key: string]: number | string };
  argMeta: { [key: string]: { [key: string]: string } };
  customLink: PluginMetadata["customLink"];
  updateURL: string;
  versionOfPlugin: string;
  apiVersion: PluginApiVersion;
  allowedIPC: string[];
}

function findFirstPluginName(lines: string[]): string {
  for (const line of lines) {
    if (line.startsWith("//@name")) return line.slice(7).trim();
  }
  return "";
}

function handleNameDirective(
  draft: PluginHeaderDraft,
  line: string,
): string | null {
  const provided = line.slice(7);
  if (provided === "") {
    return "plugin name must be longer than 0, did you put it correctly?";
  }
  draft.name = provided.trim();
  return null;
}

function handleApiDirective(
  draft: PluginHeaderDraft,
  line: string,
): string | null {
  for (const version of line.slice(6).trim().split(" ")) {
    if (version === "2.0" || version === "2.1" || version === "3.0") {
      draft.apiVersion = version;
      break;
    }
    console.warn(`Plugin API version "${version}" is not supported.`);
  }
  return null;
}

function handleDisplayNameDirective(
  draft: PluginHeaderDraft,
  line: string,
): string | null {
  const provided = line.slice("//@display-name".length + 1);
  if (provided === "") {
    return "plugin display name must be longer than 0, did you put it correctly?";
  }
  draft.displayName = provided.trim();
  return null;
}

function handleLinkDirective(
  draft: PluginHeaderDraft,
  line: string,
): string | null {
  const parts = line.split(" ");
  const link = parts[1];
  if (!link) {
    return "plugin link is empty, did you put it correctly?";
  }
  if (!link.startsWith("https")) {
    return "plugin link must start with https, did you check it?";
  }
  const hoverText = parts.slice(2).join(" ").trim();
  draft.customLink.push({
    link,
    hoverText: hoverText === "" ? undefined : hoverText,
  });
  return null;
}

function applyArgMeta(
  draft: PluginHeaderDraft,
  key: string,
  parts: string[],
): void {
  const meta: { [key: string]: string } = {};
  //Compatibility layer for unofficial meta
  const metaStr = parts
    .slice(3)
    .join(" ")
    .replace(
      /{{(.+?)(::?(.+?))?}}/g,
      (a, g1: string, g2, g3: string) => {
        console.log(g1, g3);
        meta[g1] = g3 || "1";
        return "";
      },
    )
    .trim();
  if (metaStr) meta.description = metaStr;
  draft.argMeta[key] = meta;
}

function handleArgDirective(
  draft: PluginHeaderDraft,
  line: string,
): string | null {
  const parts = line.trim().split(" ");
  if (parts.length < 3) {
    return "plugin argument is incorrect, did you put space in argument name?";
  }
  const key = parts[1];
  const type = parts[2];
  if (type !== "int" && type !== "string") {
    return `plugin argument type is "${type}", which is an unknown type.`;
  }
  if (type === "int") {
    draft.arguments[key] = "int";
    draft.realArg[key] = 0;
  } else {
    draft.arguments[key] = "string";
    draft.realArg[key] = "";
  }
  if (parts.length > 3) applyArgMeta(draft, key, parts);
  return null;
}

function handleUpdateUrlDirective(
  draft: PluginHeaderDraft,
  line: string,
): string | null {
  draft.updateURL = line.split(" ")[1];
  try {
    const url = new URL(draft.updateURL);
    if (url.protocol !== "https:") {
      return "plugin update URL must start with https, did you put it correctly?";
    }
  } catch {
    return "plugin update URL is not a valid URL, did you put it correctly?";
  }
  return null;
}

function handleVersionDirective(
  draft: PluginHeaderDraft,
  line: string,
  jsFile: string,
): string | null {
  draft.versionOfPlugin = line.split(" ").slice(1).join(" ").trim();
  const versionLocation = jsFile.indexOf("//@version");
  const numberOfBytesBefore = new TextEncoder().encode(
    jsFile.slice(0, versionLocation) + line,
  ).length;
  if (numberOfBytesBefore > 500) {
    return "plugin version declaration must be within the first 512 Bytes of the file for proper parsing. move //@version line to the top of the file.";
  }
  return null;
}

function handleAllowedIpcDirective(
  draft: PluginHeaderDraft,
  line: string,
): string | null {
  const parts = line.trim().split(" ");
  if (parts.length < 2) {
    return "plugin allowed IPC declaration is incorrect, did you put space after //@allowed-ipc?";
  }
  draft.allowedIPC.push(...parts.slice(1));
  return null;
}

function applyHeaderDirective(
  draft: PluginHeaderDraft,
  line: string,
  jsFile: string,
): string | null {
  if (line.startsWith("//@name")) return handleNameDirective(draft, line);
  if (line.startsWith("//@api")) return handleApiDirective(draft, line);
  if (line.startsWith("//@display-name")) {
    return handleDisplayNameDirective(draft, line);
  }
  if (line.startsWith("//@link")) return handleLinkDirective(draft, line);
  if (line.startsWith("//@risu-arg") || line.startsWith("//@arg")) {
    return handleArgDirective(draft, line);
  }
  if (line.startsWith("//@update-url")) {
    return handleUpdateUrlDirective(draft, line);
  }
  if (line.startsWith("//@version")) {
    return handleVersionDirective(draft, line, jsFile);
  }
  if (line.startsWith("//@allowed-ipc")) {
    return handleAllowedIpcDirective(draft, line);
  }
  return null;
}

function parsePluginHeader(jsFile: string): {
  header: PluginHeaderDraft;
  error: string | null;
} {
  const lines = jsFile.split("\n");
  const header: PluginHeaderDraft = {
    name: findFirstPluginName(lines),
    displayName: undefined,
    arguments: {},
    realArg: {},
    argMeta: {},
    customLink: [],
    updateURL: "",
    versionOfPlugin: "",
    apiVersion: "2.0",
    allowedIPC: [],
  };
  for (const line of lines) {
    const error = applyHeaderDirective(header, line, jsFile);
    if (error !== null) return { header, error };
  }
  return { header, error: null };
}

function validateParsedHeader(header: PluginHeaderDraft): string | null {
  if (header.name.length === 0) {
    return "plugin name not found, did you put it correctly?";
  }
  if (header.updateURL && header.versionOfPlugin.length === 0) {
    return "plugin version not found, did you put it correctly? It is required when update URL is provided.";
  }
  if (
    header.versionOfPlugin &&
    compareVersions(header.versionOfPlugin, "0.0.1") === -1
  ) {
    return "plugin version must be at least 0.0.1";
  }
  return null;
}

function reportPluginError(
  isHotReload: boolean,
  pluginName: string,
  message: string,
): void {
  if (isHotReload) {
    console.error(`Hot-reload plugin "${pluginName}" error: ${message}`);
  } else {
    void alertError(message);
  }
}

type ResolvedPluginApiVersion =
  | { ok: true; internalVersion: "3.0" }
  | { ok: false; error: string };

function resolvePluginApiVersion(
  apiVersion: PluginApiVersion,
): ResolvedPluginApiVersion {
  if (apiVersion === "2.1") {
    return {
      ok: false,
      error:
        "Your plugin specifies API version 2.1, which is outdated and no longer supported. Please update your plugin to use at least API version 3.0.",
    };
  }
  if (apiVersion === "2.0") {
    return {
      ok: false,
      error:
        "Your code does not include //@api or specifies API version 2.0, which is outdated. Please update your plugin to use at least API version 3.0.",
    };
  }
  return { ok: true, internalVersion: "3.0" };
}

interface LoadedPluginSource {
  jsFile: string;
  isTypescript: boolean;
}

async function loadPluginSource(
  code: string | null,
  isTypescript: boolean,
): Promise<LoadedPluginSource | null> {
  if (code) return { jsFile: code, isTypescript };
  const file = await selectSingleFile(["js", "ts"]);
  if (!file) return null;
  //support utf-8 with BOM or without BOM
  return {
    jsFile: Buffer.from(file.data)
      .toString("utf-8")
      .replace(/^\uFEFF/gm, ""),
    isTypescript: isTypescript || file.name.endsWith(".ts"),
  };
}

async function transpilePluginSource(
  isTypescript: boolean,
  jsFile: string,
  reportError: (message: string) => void,
): Promise<string> {
  if (!isTypescript) return jsFile;
  try {
    const { pluginCodeTranspiler } = await import("./apiV3/transpiler");
    return await pluginCodeTranspiler(jsFile);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    reportError("Failed to transpile TypeScript code: " + message);
    return jsFile;
  }
}

function buildPluginMetadata(
  header: PluginHeaderDraft,
  internalVersion: "3.0",
): Omit<PluginMetadata, "id" | "position"> {
  return {
    name: header.name,
    realArg: header.realArg,
    arguments: header.arguments,
    displayName: header.displayName,
    version: internalVersion,
    customLink: header.customLink,
    argMeta: header.argMeta,
    versionOfPlugin: header.versionOfPlugin,
    updateURL: header.updateURL,
    allowedIPC: header.allowedIPC,
    enabled: true,
  };
}

function mergePluginArguments(
  metadata: Omit<PluginMetadata, "id" | "position">,
  oldPlugin: PluginMetadata | undefined,
): Record<string, string | number> {
  const merged: Record<string, string | number> = {
    ...metadata.realArg,
  };
  if (oldPlugin) {
    for (const key of Object.keys(metadata.arguments)) {
      if (key in oldPlugin.realArg) {
        merged[key] = oldPlugin.realArg[key];
      }
    }
  }
  return merged;
}

async function confirmDuplicatePlugin(
  isUpdate: boolean,
  oldPlugin: PluginMetadata | undefined,
): Promise<boolean> {
  if (isUpdate || !oldPlugin) return true;
  return alertConfirm(m.duplicatePluginFoundUpdateIt());
}

interface PersistImportedPluginOptions {
  metadata: Omit<PluginMetadata, "id" | "position">;
  jsFile: string;
  isUpdate: boolean;
  isHotReload: boolean;
  originalPluginName: string;
  apiVersion: PluginApiVersion;
}

interface UpsertImportedPluginOptions {
  storage: Awaited<ReturnType<typeof getSqlStorage>>;
  existingPlugins: PluginMetadata[];
  oldPlugin: PluginMetadata | undefined;
  metadata: Omit<PluginMetadata, "id" | "position">;
  jsFile: string;
}

async function upsertImportedPlugin(
  options: UpsertImportedPluginOptions,
): Promise<void> {
  const { storage, existingPlugins, oldPlugin, metadata, jsFile } = options;
  const id = oldPlugin?.id ?? v4();
  const position = oldPlugin?.position ?? existingPlugins.length;
  await storage.plugin.upsert({
    ...metadata,
    id,
    position,
    realArg: mergePluginArguments(metadata, oldPlugin),
    enabled: oldPlugin?.enabled ?? metadata.enabled ?? true,
  });
  await storage.plugin.script.upsert({ pluginId: id, script: jsFile });
}

async function persistImportedPlugin(
  options: PersistImportedPluginOptions,
): Promise<void> {
  const { metadata, jsFile, isUpdate, isHotReload, originalPluginName } =
    options;
  const storage = await getSqlStorage();
  const existingPlugins = await storage.plugin.loadAll();
  const oldPlugin = existingPlugins.find((p) => p.name === metadata.name);
  if (originalPluginName && originalPluginName !== metadata.name) {
    reportPluginError(
      isHotReload,
      metadata.name,
      `When updating plugin "${originalPluginName}", the plugin name cannot be changed to "${metadata.name}". Please keep the original name to update.`,
    );
    return;
  }
  if (!(await confirmDuplicatePlugin(isUpdate, oldPlugin))) return;
  if (oldPlugin || !isUpdate || isHotReload) {
    await upsertImportedPlugin({
      storage,
      existingPlugins,
      oldPlugin,
      metadata,
      jsFile,
    });
  }
  if (isHotReload && !hotReloading.includes(metadata.name)) {
    hotReloading.push(metadata.name);
  }
  console.log(
    `Imported plugin: ${metadata.name} (API v${options.apiVersion})`,
  );
  await loadPlugins();
}

interface ResolvedImportPluginOptions {
  isUpdate: boolean;
  originalPluginName: string;
  isHotReload: boolean;
  isTypescript: boolean;
}

function resolveImportPluginOptions(
  argu: ImportPluginOptions,
): ResolvedImportPluginOptions {
  return {
    isUpdate: argu.isUpdate ?? false,
    originalPluginName: argu.originalPluginName ?? "",
    isHotReload: argu.isHotReload ?? false,
    isTypescript: argu.isTypescript ?? false,
  };
}

export async function importPlugin(
  code: string | null = null,
  argu: ImportPluginOptions = {},
) {
  try {
    const options = resolveImportPluginOptions(argu);
    const loaded = await loadPluginSource(code, options.isTypescript);
    if (!loaded) return;
    const { header, error: parseError } = parsePluginHeader(loaded.jsFile);
    if (parseError) {
      reportPluginError(options.isHotReload, header.name, parseError);
      return;
    }
    const validationError = validateParsedHeader(header);
    if (validationError) {
      reportPluginError(options.isHotReload, header.name, validationError);
      return;
    }
    const jsFile = await transpilePluginSource(
      loaded.isTypescript,
      loaded.jsFile,
      (message) =>
        reportPluginError(options.isHotReload, header.name, message),
    );
    const resolved = resolvePluginApiVersion(header.apiVersion);
    if (!resolved.ok) {
      reportPluginError(options.isHotReload, header.name, resolved.error);
      return;
    }
    await persistImportedPlugin({
      metadata: buildPluginMetadata(header, resolved.internalVersion),
      jsFile,
      isUpdate: options.isUpdate,
      isHotReload: options.isHotReload,
      originalPluginName: options.originalPluginName,
      apiVersion: header.apiVersion,
    });
  } catch (error) {
    console.error(error);
    await alertError(m.errors_noData());
  }
}

let runtimePlugins: PluginMetadata[] = [];

export function getRuntimePlugin(name: string): PluginMetadata | undefined {
  return runtimePlugins.find((plugin) => plugin.name === name);
}

export async function togglePluginEnabled(
  pluginIdOrIndex: string | number,
): Promise<void> {
  const storage = await getSqlStorage();
  const plugin =
    typeof pluginIdOrIndex === "string"
      ? await storage.plugin.load(pluginIdOrIndex)
      : (await storage.plugin.loadAll())[pluginIdOrIndex];
  if (!plugin) return;

  await storage.plugin.setEnabled(plugin.id, !plugin.enabled);
  await loadPlugins();
}

export async function loadPlugins() {
  if (await isSafeModeEnabled()) return;
  console.log("Loading plugins...");
  // CrashGuard: plugins the native side blamed for a renderer death
  // mid-load are skipped until they are permanently disabled below.
  const crashGuard = PluginCrashGuard.getInstance();
  const blocked = (await crashGuard?.getBlocked()) ?? [];
  const blockedSet = new SvelteSet(blocked);
  const storage = await getSqlStorage();
  const enabled = await storage.plugin.loadAll({ enabledOnly: true });
  const enabledPlugins = safeStructuredClone(
    enabled.filter((plugin) => !blockedSet.has(plugin.name)),
  );

  // Keep the blocklist entries that matched an enabled plugin so they can
  // be persisted (enabled=false) once boot stabilizes.
  const blockedPresent = enabled.filter((plugin) =>
    blockedSet.has(plugin.name),
  );
  runtimePlugins = enabledPlugins;
  const pluginV3 = enabledPlugins.filter((plugin) => plugin.version === "3.0");

  if (pluginV3.length > 0) {
    const { loadV3Plugins } = await import("./apiV3/v3.svelte");
    await loadV3Plugins(pluginV3);
  }

  if (blockedPresent.length > 0) await applyBlockedPlugins(blockedPresent);
}

/**
 * CrashGuard follow-up: once boot stabilized far enough to load the
 * remaining plugins, permanently disable the culprits in the DB (same
 * path as the settings toggle), tell the native side to drop its
 * blocklist entries, and surface what happened to the user.
 */
async function applyBlockedPlugins(blockedPresent: PluginMetadata[]) {
  const names = blockedPresent.map((p) => p.name);
  console.warn(
    `CrashGuard: permanently disabling plugin(s) blamed for a renderer crash: ${names.join(", ")}`,
  );
  const crashGuard = PluginCrashGuard.getInstance();
  const storage = await getSqlStorage();
  for (const plugin of blockedPresent) {
    try {
      await storage.plugin.setEnabled(plugin.id, false);
      await crashGuard?.clearBlocked(plugin.name);
    } catch (error) {
      console.error(
        `CrashGuard: failed to persist disabled state for ${plugin.name}`,
        error,
      );
    }
  }

  const { alertToast } = await import("../gui/alert");
  alertToast(m.pluginsAutoDisabled().replace("{0}", names.join(", ")));
}

/**
 * @deprecated HaejeokRisuai not supported V2 Plugin. do not use it.
 */
export function loadV2Plugin(plugins: PluginMetadata[]): void {
  void plugins;
}

export function translatorPlugin(
  text: string,
  from: string,
  to: string,
): boolean {
  void text;
  void from;
  void to;
  return false;
}

export function pluginProcess(
  arg:
    | {
        prompt_chat: OpenAIChat[];
        temperature: number;
        max_tokens: number;
        presence_penalty: number;
        frequency_penalty: number;
        bias: [string, number][];
      }
    | Record<string, never>,
) {
  void arg;
  return {
    success: false,
    content: m.pluginProviderNotFound(),
  };
}

type InstallablePlugin = Omit<PluginMetadata, "id" | "position"> & {
  script: string;
};

async function confirmPluginInstall(plugin: InstallablePlugin): Promise<boolean> {
  if (plugin.version !== "3.0") {
    console.warn(
      `Plugin "${plugin.name}" has version "${plugin.version}", which is not supported for installation via plugin. Only API version 3.0 plugins can be installed via plugin. Skipping installation of this plugin.`,
    );
    return false;
  }
  return alertConfirm(
    m.confirmInstallPluginViaPlugin().replace("{plugin}", plugin.name),
  );
}

export async function handlePluginInstallViaPlugin(
  plugins: InstallablePlugin[],
) {
  const storage = await getSqlStorage();
  const existingPlugins = await storage.plugin.loadAll();
  const trimmedPlugins: InstallablePlugin[] = [];
  for (const plugin of plugins) {
    const storedPlugin = existingPlugins.find((p) => p.name === plugin.name);
    const storedScript = storedPlugin
      ? await storage.plugin.script.load(storedPlugin.id)
      : null;
    if (storedPlugin && storedScript?.script === plugin.script) {
      console.warn(
        `Plugin "${plugin.name}" already exists, skipping installation via plugin.`,
      );
      continue;
    }
    if (await confirmPluginInstall(plugin)) trimmedPlugins.push(plugin);
  }

  return trimmedPlugins;
}
