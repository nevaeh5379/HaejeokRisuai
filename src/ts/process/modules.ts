import { presetStore } from "src/ts/stores/domain/presetStore.svelte";
import { settingsStore } from "src/ts/stores/domain/settingsStore.svelte";
import { characterStore } from "src/ts/stores/domain/characterStore.svelte";
import { language } from "src/lang";
import {
  alertClear,
  alertConfirm,
  alertError,
  alertModuleSelect,
  alertNormal,
  alertStore,
  alertWait,
} from "../alert";
import type {
  Chat,
  character,
  customscript,
  groupChat,
  loreBook,
  triggerscript,
} from "../storage/database/schema";

import {
  AppendableBuffer,
  downloadFile,
  forageStorage,
  readImage,
  saveAsset,
  VirtualWriter,
} from "../globalApi.svelte";
import { checkPersonaBinded, selectSingleFile, sleep } from "../util";
import { v4 } from "uuid";
import { convertExternalLorebook } from "./lorebook.svelte";
import { compressImage } from "../media";
import { decodeRPack, encodeRPack } from "../rpack/rpack_js";
import {
  HideIconStore,
  moduleBackgroundEmbedding,
  ReloadGUIPointer,
} from "../stores.svelte";
import { get } from "svelte/store";
import {
  convertCharacterToModule,
  convertModuleToCharacter,
} from "../interchangeability";
import { exportCharacterCard, importCharacterProcess } from "../characterCards";
import { moduleStore } from "../stores/domain/moduleStore.svelte";
import { personaStore } from "../stores/domain/personaStore.svelte";

export interface MCPModule {
  url: string;
}

import type { ModuleRequestRule } from "./moduleRequestRules";

export interface RisuModule {
  name: string;
  description: string;
  lorebook?: loreBook[];
  regex?: customscript[];
  cjs?: string;
  trigger?: triggerscript[];
  id: string;
  lowLevelAccess?: boolean;
  hideIcon?: boolean;
  backgroundEmbedding?: string;
  assets?: [string, string, string][];
  namespace?: string;
  customModuleToggle?: string;
  mcp?: MCPModule;
  icon?: string;
  folderId?: string;
  subModel?: string;
  subModelRequestRules?: ModuleRequestRule[];
}

export interface ModuleFolder {
  id: string;
  name: string;
  color: string;
}

export interface ModuleSandboxMember {
  /** Stable runtime identity for this placement of a module definition. */
  instanceId: string;
  moduleId: string;
  enabled?: boolean;
  /**
   * Only provides lorebooks to the other members of this bundle; the module's
   * own triggers do not run here.
   */
  dependency?: boolean;
}

export interface ModuleSandboxGroup {
  id: string;
  name: string;
  members: ModuleSandboxMember[];
  /** Blank uses the active preset's global auxiliary model. */
  subModel?: string;
  /** Position of the bundle node on the editor canvas. */
  position?: { x: number; y: number };
}

export interface ResolvedModuleSandboxMember extends ModuleSandboxMember {
  module: RisuModule;
}

export interface ResolvedModuleSandbox {
  id: string;
  name: string;
  subModel?: string;
  members: ResolvedModuleSandboxMember[];
}

export async function exportModule(
  module: RisuModule,
  arg: {
    alertEnd?: boolean;
  } = {},
) {
  const alertEnd = arg.alertEnd ?? true;

  const char = convertModuleToCharacter(module);
  if (!char.image) {
    const res = await fetch("/none.webp");
    const data = new Uint8Array(await res.arrayBuffer());
    char.image = await saveAsset(data);
    char.extentions ??= {};
    char.extentions["moduleNoneImage"] = true;
  }
  await exportCharacterCard(char, "charx", {
    spec: "v3",
    filenameBase: `${module.name}.module`,
    showSuccessAlert: false,
  });
  if (alertEnd) {
    alertNormal(language.successExport);
  }
}

export async function exportModuleLegacy(
  module: RisuModule,
  arg: {
    alertEnd?: boolean;
    saveData?: boolean;
  } = {},
) {
  const alertEnd = arg.alertEnd ?? true;
  const saveData = arg.saveData ?? true;
  const apb = new AppendableBuffer();
  const writeLength = (len: number) => {
    const lenbuf = Buffer.alloc(4);
    lenbuf.writeUInt32LE(len, 0);
    apb.append(lenbuf);
  };
  const writeByte = (byte: number) => {
    //byte is 0-255
    const buf = Buffer.alloc(1);
    buf.writeUInt8(byte, 0);
    apb.append(buf);
  };

  const assets = module.assets ?? [];
  module = safeStructuredClone(module);
  module.assets ??= [];
  module.assets = module.assets.map((asset) => {
    return [asset[0], "", asset[2]] as [string, string, string];
  });

  const mainbuf = await encodeRPack(
    Buffer.from(
      JSON.stringify(
        {
          module: module,
          type: "risuModule",
        },
        null,
        2,
      ),
      "utf-8",
    ),
  );

  writeByte(111); //magic number
  writeByte(0); //version
  writeLength(mainbuf.length);
  apb.append(mainbuf);

  for (let i = 0; i < assets.length; i++) {
    const asset = assets[i];
    writeByte(1); //mark as asset
    alertStore.set({
      type: "wait",
      msg: `Loading... (Adding Assets ${i} / ${assets.length})`,
    });
    let rData = await readImage(asset[1]);
    if (!rData) {
      rData = new Uint8Array(0); //blank buffer
    }
    let encoded = await encodeRPack(Buffer.from(await compressImage(rData)));
    writeLength(encoded.length);
    apb.append(encoded);
  }

  writeByte(0); //end of file

  if (saveData) {
    await downloadFile(module.name + ".risum", apb.buffer);
  }
  if (alertEnd) {
    alertNormal(language.successExport);
  }

  return apb.buffer;
}

export async function readModule(buf: Buffer): Promise<RisuModule> {
  let pos = 0;

  const readLength = () => {
    const len = buf.readUInt32LE(pos);
    pos += 4;
    return len;
  };
  const readByte = () => {
    const byte = buf.readUInt8(pos);
    pos += 1;
    return byte;
  };
  const readData = (len: number) => {
    const data = buf.subarray(pos, pos + len);
    pos += len;
    return data;
  };

  if (readByte() !== 111) {
    console.error("Invalid magic number");
    alertError(language.errors.noData);
    return;
  }
  if (readByte() !== 0) {
    //Version check
    console.error("Invalid version");
    alertError(language.errors.noData);
    return;
  }

  const mainLen = readLength();
  const mainData = readData(mainLen);
  const main: {
    type: "risuModule";
    module: RisuModule;
  } = JSON.parse(Buffer.from(await decodeRPack(mainData)).toString());

  if (main.type !== "risuModule") {
    console.error("Invalid module type");
    alertError(language.errors.noData);
    return;
  }

  let module = main.module;

  const maxConcurrentAssetSaves = 10;
  const retryDelayMs = 5000;
  const maxRetries = 3;
  const totalAssets = module.assets?.length ?? 0;
  let completed = 0;

  type AssetTask = {
    index: number;
    data: Uint8Array;
  };

  const runAssetTasks = async (tasks: AssetTask[]) => {
    if (tasks.length === 0) {
      return [];
    }
    const inFlight = new Set<Promise<void>>();
    const failed: AssetTask[] = [];
    const runTask = (task: AssetTask) => {
      const promise = (async () => {
        try {
          const decoded = await decodeRPack(task.data);
          if (!module.assets?.[task.index]) {
            throw new Error(`Missing asset metadata for index ${task.index}`);
          }
          module.assets[task.index][1] = await saveAsset(decoded);
          completed += 1;
        } catch (error) {
          failed.push(task);
        } finally {
          alertWait(`Loading... (Adding Assets ${completed} / ${totalAssets})`);
        }
      })();
      inFlight.add(promise);
      promise.finally(() => inFlight.delete(promise));
    };

    for (const task of tasks) {
      while (inFlight.size >= maxConcurrentAssetSaves) {
        await Promise.race(inFlight);
      }
      runTask(task);
    }

    await Promise.all(inFlight);
    return failed;
  };

  const tasks: AssetTask[] = [];
  let i = 0;
  while (true) {
    const mark = readByte();
    if (mark === 0) {
      break;
    }
    if (mark !== 1) {
      alertError(language.errors.noData);
      return;
    }
    const len = readLength();
    const data = readData(len);
    tasks.push({
      index: i,
      data,
    });
    i++;
  }

  try {
    let failed = await runAssetTasks(tasks);
    let retryCount = 0;
    while (failed.length > 0 && retryCount < maxRetries) {
      await sleep(retryDelayMs);
      retryCount += 1;
      failed = await runAssetTasks(failed);
    }
    if (failed.length > 0) {
      throw new Error(`Failed to save ${failed.length} assets`);
    }
  } finally {
    alertClear();
  }

  module.id = v4();
  delete module.mcp;
  if (
    module.lowLevelAccess &&
    !(await alertConfirm(language.lowLevelAccessConfirm))
  ) {
    module.lowLevelAccess = false;
  }
  return module;
}

export async function importModule() {
  const f = await selectSingleFile(["json", "lorebook", "risum", "charx"]);
  if (!f) {
    return;
  }
  let fileData = f.data;
  if (f.name.endsWith(".charx")) {
    try {
      const buf = Buffer.from(fileData);
      const char = await importCharacterProcess({
        name: f.name,
        data: buf,
        returnCharacter: true,
      });
      if (!char || typeof char === "number") {
        alertError(language.errors.noData);
        return;
      }
      const module = convertCharacterToModule(char);
      await moduleStore.installModule(module);
    } catch (error) {
      console.error(error);
      alertError(language.errors.noData);
    }
    alertNormal(language.successImport);
    return;
  }
  if (f.name.endsWith(".risum")) {
    try {
      const buf = Buffer.from(fileData);
      const module = await readModule(buf);
      await moduleStore.installModule(module);
    } catch (error) {
      console.error(error);
      alertError(language.errors.noData);
    }
    return;
  }
  try {
    const importData = JSON.parse(Buffer.from(fileData).toString());
    if (importData.type === "risuModule") {
      if (!importData.name || !importData.id) {
        alertError(language.errors.noData);
        return;
      }
      importData.id = v4();
      delete importData.mcp;

      if (importData.lowLevelAccess) {
        const conf = await alertConfirm(language.lowLevelAccessConfirm);
        if (!conf) {
          return false;
        }
      }
      await moduleStore.installModule(importData);
      return;
    }
    // importData.type === 'risu' in conflict with HypaV3 preset exports
    // difference: record vs. array
    if (
      importData.type === "risu" &&
      importData.data &&
      Array.isArray(importData.data)
    ) {
      const lores: loreBook[] = importData.data;
      const importModule = {
        name: importData.name || "Imported Lorebook",
        description: importData.description || "Converted from risu lorebook",
        lorebook: lores,
        id: v4(),
      };
      await moduleStore.installModule(importModule);
      return;
    }
    if (importData.entries) {
      const lores: loreBook[] = convertExternalLorebook(importData.entries);
      const importModule = {
        name: importData.name || "Imported Lorebook",
        description:
          importData.description || "Converted from external lorebook",
        lorebook: lores,
        id: v4(),
      };
      await moduleStore.installModule(importModule);
      return;
    }
    if (importData.type === "regex" && importData.data) {
      const regexs: customscript[] = importData.data;
      const importModule = {
        name: importData.name || "Imported Regex",
        description: importData.description || "Converted from risu regex",
        regex: regexs,
        id: v4(),
      };
      await moduleStore.installModule(importModule);
      return;
    }
  } catch (error) {
    console.error(error);
  }

  alertNormal(language.errors.noData);
}

function getModuleById(id: string) {
  const module = moduleStore.getById(id);
  if (module) {
    return module;
  }

  if (id === "$embedded") {
    const persona = checkPersonaBinded();
    if (persona && persona.embeddedModule) {
      return persona.embeddedModule;
    }
  }
  return null;
}

function getModuleByIds(ids: string[]) {
  const idSet = new Set(ids);
  const modules = moduleStore.list.filter(
    (m) => idSet.has(m.id) || (m.namespace && idSet.has(m.namespace)),
  );
  return deduplicateModuleById(modules);
}

function deduplicateModuleById(modules: RisuModule[]) {
  let ids: string[] = [];
  let newModules: RisuModule[] = [];
  for (let i = 0; i < modules.length; i++) {
    if (ids.includes(modules[i].id)) {
      continue;
    }
    ids.push(modules[i].id);
    newModules.push(modules[i]);
  }
  return newModules;
}

function getModulesForCharacter(
  character: character | groupChat | undefined,
  chat?: Chat,
) {
  const db = settingsStore.state;
  const currentChat = chat ?? character?.chats?.[character.chatPage];
  const persona = currentChat?.bindedPersona
    ? personaStore.list.find((item) => item.id === currentChat.bindedPersona)
    : null;
  let ids = moduleStore.enabledModules ?? [];
  if (currentChat) {
    ids = ids.concat(currentChat.modules ?? []);
  }
  if (character && character.modules) {
    ids = ids.concat(character.modules);
  }
  if (persona && persona.embeddedModule) {
    ids = ids.concat([persona.embeddedModule?.id]);
  }
  if (presetStore.state.moduleIntergration) {
    const intList = presetStore.state.moduleIntergration
      .split(",")
      .map((s) => s.trim());
    ids = ids.concat(intList);
  }
  return getModuleByIds(ids);
}

export function getModules(
  character?: character | groupChat,
  overrideIds?: string[],
  chat?: Chat,
) {
  if (overrideIds !== undefined) return getModuleByIds(overrideIds);
  return getModulesForCharacter(
    character ?? characterStore.currentCharacter,
    chat,
  );
}

/**
 * Resolves first-class sandbox groups. Module definitions stay
 * shared; each member keeps a separate instance id for runtime isolation.
 */
export function getModuleSandboxes(): ResolvedModuleSandbox[] {
  const definitions = new Map(
    moduleStore.list.map((module) => [module.id, module] as const),
  );

  return moduleStore.sandboxGroups
    .map((group) => ({
      id: group.id,
      name: group.name,
      subModel: group.subModel,
      members: group.members.flatMap((member) => {
        if (member.enabled === false) return [];
        const module = definitions.get(member.moduleId);
        return module ? [{ ...member, module }] : [];
      }),
    }))
    .filter((group) => group.members.length > 0);
}

/**
 * What a script running inside a bundle may know about that bundle. Other
 * visible modules (the unbundled ones) are listed as dependency members,
 * since the bundle only reads their lorebooks.
 */
export function describeModuleSandbox(
  groupId: string | undefined,
  visibleModuleIds?: readonly string[],
) {
  const group = getModuleSandboxes().find((g) => g.id === groupId);
  if (!group) return null;
  const memberIds = new Set(group.members.map((member) => member.moduleId));
  const shared = (visibleModuleIds ?? []).flatMap((moduleId) => {
    if (memberIds.has(moduleId)) return [];
    const module = moduleStore.list.find((m) => m.id === moduleId);
    return module
      ? [
          {
            moduleId,
            name: module.name,
            namespace: module.namespace ?? null,
            dependency: true,
          },
        ]
      : [];
  });
  return {
    id: group.id,
    name: group.name,
    members: [
      ...group.members.map((member) => ({
        moduleId: member.moduleId,
        name: member.module.name,
        namespace: member.module.namespace ?? null,
        dependency: member.dependency === true,
      })),
      ...shared,
    ],
  };
}

export interface ModuleLorebookSource {
  lorebook: loreBook;
  sourceModuleId: string;
}

export function getModuleLorebooksWithSource(
  character?: character | groupChat,
  overrideIds?: string[],
  chat?: Chat,
): ModuleLorebookSource[] {
  const modules = getModules(character, overrideIds, chat);
  const lorebooks: ModuleLorebookSource[] = [];
  for (const module of modules) {
    if (!module?.lorebook) {
      continue;
    }
    for (const lorebook of module.lorebook) {
      lorebooks.push({ lorebook, sourceModuleId: module.id });
    }
  }
  return lorebooks;
}

export function getModuleLorebooks(
  character?: character | groupChat,
  overrideIds?: string[],
  chat?: Chat,
) {
  return getModuleLorebooksWithSource(character, overrideIds, chat).map(
    ({ lorebook }) => lorebook,
  );
}

export function getModuleAssets(
  character?: character | groupChat,
  overrideIds?: string[],
  chat?: Chat,
) {
  const modules = getModules(character, overrideIds, chat);
  let assets: [string, string, string][] = [];
  for (const module of modules) {
    if (!module) {
      continue;
    }
    if (module.assets) {
      assets = assets.concat(module.assets);
    }
  }
  return assets;
}

function normalizeModuleTrigger(value: unknown): triggerscript | null {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return { ...(value as triggerscript) };
}

export function getModuleTriggers(
  character?: character | groupChat,
  overrideIds?: string[],
  chat?: Chat,
  options?: {
    /**
     * Emits a module that sits in several bundles once, in its first bundle,
     * with access to the modules of all of them. For edit listeners, which
     * must not transform the same text once per bundle.
     */
    onePerModule?: boolean;
  },
) {
  const modules = getModules(character, overrideIds, chat);
  // A bundle runs a member only while that module is enabled for the chat.
  // Dependency members only lend their lorebooks to the bundle.
  const activeIds = new Set(modules.map((module) => module.id));
  const sandboxes =
    overrideIds === undefined
      ? getModuleSandboxes()
          .map((group) => ({
            ...group,
            members: group.members.filter((member) =>
              activeIds.has(member.moduleId),
            ),
          }))
          .filter((group) => group.members.length > 0)
      : [];
  const bundledIds = new Set(
    sandboxes.flatMap((group) =>
      group.members.filter((m) => !m.dependency).map((m) => m.moduleId),
    ),
  );
  // A bundled module also runs once in the shared environment, where it sees
  // only the modules that are not bundled, so it can still serve them.
  const sharedLoreIds = modules
    .filter((module) => !bundledIds.has(module.id) && module.lorebook?.length)
    .map((module) => module.id);
  let triggers: triggerscript[] = [];
  for (const module of modules) {
    if (!module?.trigger) {
      continue;
    }
    const bundled = bundledIds.has(module.id);
    if (bundled && (options?.onePerModule || sharedLoreIds.length === 0)) {
      continue;
    }
    const sandboxOwnerModuleIds = settingsStore.state.enableModuleSubModel
      ? modules
          .filter(
            (candidate) =>
              candidate.id !== module.id &&
              Boolean(candidate.subModel) &&
              candidate.subModelRequestRules?.some(
                (rule) => rule.enabled && rule.sourceModuleId === module.id,
              ),
          )
          .map((candidate) => candidate.id)
      : [];
    triggers = triggers.concat(
      module.trigger.flatMap((value) => {
        const trigger = normalizeModuleTrigger(value);
        if (!trigger) return [];
        trigger.sourceModuleId = module.id;
        trigger.lowLevelAccess = module.lowLevelAccess;
        if (settingsStore.state.enableModuleSubModel && module.subModel) {
          trigger.subModel = module.subModel;
        }
        if (sandboxOwnerModuleIds.length > 0) {
          trigger.sandboxOwnerModuleIds = sandboxOwnerModuleIds;
        }
        if (bundled) {
          trigger.sandboxModuleIds = [module.id, ...sharedLoreIds];
        }
        return [trigger];
      }),
    );
  }

  // First-class groups intentionally do not flatten into getModules(). A
  // definition can appear in multiple groups and must execute once per group.
  const emitted = new Map<string, triggerscript[]>();
  for (const group of sandboxes) {
    // Bundles also read the lorebooks of the unbundled modules.
    const sandboxModuleIds = [
      ...new Set([
        ...group.members.map((member) => member.moduleId),
        ...sharedLoreIds,
      ]),
    ];
    for (const member of group.members) {
      if (!member.module.trigger || member.dependency) continue;
      const previous = options?.onePerModule
        ? emitted.get(member.moduleId)
        : undefined;
      if (previous) {
        for (const trigger of previous) {
          trigger.sandboxModuleIds = [
            ...new Set([
              ...(trigger.sandboxModuleIds ?? []),
              ...sandboxModuleIds,
            ]),
          ];
        }
        continue;
      }
      const memberTriggers: triggerscript[] = member.module.trigger.flatMap(
        (value) => {
          const trigger = normalizeModuleTrigger(value);
          if (!trigger) return [];
          return [
            {
              ...trigger,
              sourceModuleId: member.module.id,
              lowLevelAccess: member.module.lowLevelAccess,
              subModel: group.subModel,
              sandboxGroupId: group.id,
              sandboxGroupName: group.name,
              sandboxInstanceId: member.instanceId,
              sandboxModuleIds,
            },
          ];
        },
      );
      emitted.set(member.moduleId, memberTriggers);
      triggers = triggers.concat(memberTriggers);
    }
  }
  return triggers;
}

export function getModuleRegexScripts(
  character?: character | groupChat,
  overrideIds?: string[],
  chat?: Chat,
) {
  const modules = getModules(character, overrideIds, chat);
  let customscripts: customscript[] = [];
  for (const module of modules) {
    if (!module) {
      continue;
    }
    if (module.regex) {
      customscripts = customscripts.concat(module.regex);
    }
  }
  return customscripts;
}

export function getModuleToggles(
  character?: character | groupChat,
  overrideIds?: string[],
) {
  const modules = getModules(character, overrideIds);
  let costomModuleToggles: string = "";
  for (const module of modules) {
    if (!module) {
      continue;
    }
    if (module.customModuleToggle) {
      costomModuleToggles += "\n" + module.customModuleToggle + "\n";
    }
  }
  return costomModuleToggles;
}

export function getModuleMcps(
  character?: character | groupChat,
  overrideIds?: string[],
) {
  const modules = getModules(character, overrideIds);

  return modules.map((v) => v.mcp?.url).filter((v) => v);
}

export async function applyModule() {
  const sel = await alertModuleSelect();
  if (!sel) {
    return;
  }

  const module = safeStructuredClone(getModuleById(sel));
  if (!module) {
    return;
  }

  const currentChar = characterStore.currentCharacter;
  if (!currentChar) {
    return;
  }
  if (currentChar.type === "group") {
    return;
  }

  currentChar.globalLore ??= [];
  currentChar.customscript ??= [];
  currentChar.triggerscript ??= [];

  if (module.lorebook) {
    for (const lore of module.lorebook) {
      currentChar.globalLore.push(lore);
    }
  }
  if (module.regex) {
    for (const regex of module.regex) {
      currentChar.customscript.push(regex);
    }
  }
  if (module.trigger) {
    for (const value of module.trigger) {
      const trigger = normalizeModuleTrigger(value);
      if (trigger) currentChar.triggerscript.push(trigger);
    }
  }

  characterStore.setCurrentCharacter(currentChar);

  alertNormal(language.successApplyModule);
}

let lastModuleIds: string = "";

export function moduleUpdate(
  characterIndex?: number,
  options: {
    reloadMessages?: boolean;
  } = {},
) {
  const character =
    characterIndex === undefined
      ? characterStore.currentCharacter
      : characterStore.characters[characterIndex];
  const m = getModulesForCharacter(character);

  const ids = m.map((m) => m.id).join("-");

  let moduleHideIcon = false;
  let backgroundEmbedding = "";
  m.forEach((module) => {
    if (!module) {
      return;
    }

    if (module.hideIcon) {
      moduleHideIcon = true;
    }
    if (module.backgroundEmbedding) {
      backgroundEmbedding += "\n" + module.backgroundEmbedding + "\n";
    }
  });

  moduleBackgroundEmbedding.set(backgroundEmbedding);
  HideIconStore.set(character?.hideChatIcon || moduleHideIcon);

  if (lastModuleIds !== ids) {
    if (options.reloadMessages !== false) {
      ReloadGUIPointer.set(get(ReloadGUIPointer) + 1);
    }
    lastModuleIds = ids;
  }
}

export function refreshModules() {
  // Module resolution is reactive and no longer uses a manual cache.
}
