import { z } from "zod";
import * as m from "src/paraglide/messages";
import { alertModuleSelect, alertNormal } from "../../gui/alert";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type {
  customscript,
  groupChat,
  loreBook,
  triggerscript,
} from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { checkPersonaBinded } from "../../util/util";
import {
  HideIconStore,
  moduleBackgroundEmbedding,
} from "../../core/stores.svelte";
import { displayController } from "../../chatRender";
import { activeSelection } from "../../storage/sql/activeSelection.svelte";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { safeStructuredClone } from "../../util/polyfill";
import type {
  RisuModule,
  ResolvedModuleSandbox,
} from "../../../../shared/protocol/domain/modules.ts";
import { parseTriggerScriptValue, readJsonStringArray } from "./moduleParsing";
import {
  listModuleCatalog,
  loadModuleById,
  loadModulesByIds,
  loadPersonaById,
} from "./moduleStorage";

export {
  exportModule,
  exportModuleLegacy,
  readModule,
  importModule,
} from "./moduleFile";

type ModuleCharacter =
  | Pick<CharacterFields, "modules">
  | character
  | groupChat;
type ModuleChat = Pick<ChatFields, "modules" | "bindedPersona">;

async function getModuleById(id: string) {
  const module = await loadModuleById(id);
  if (module) return module;

  if (id === "$embedded") {
    const persona = await checkPersonaBinded();
    if (persona && persona.embeddedModule) return persona.embeddedModule;
  }
  return null;
}

async function getModuleByIds(ids: string[]) {
  const idSet = new Set(ids);
  const catalog = await listModuleCatalog();
  const matchedIds = catalog
    .filter(
      (m) => idSet.has(m.id) || (m.namespace && idSet.has(m.namespace)),
    )
    .map((m) => m.id);
  const modules = await loadModulesByIds(matchedIds);
  return deduplicateModuleById(modules);
}

function deduplicateModuleById(modules: RisuModule[]) {
  const ids: string[] = [];
  const newModules: RisuModule[] = [];
  for (let i = 0; i < modules.length; i++) {
    if (ids.includes(modules[i].id)) continue;

    ids.push(modules[i].id);
    newModules.push(modules[i]);
  }
  return newModules;
}

const moduleChatFieldsSchema = z.object({
  modules: z.unknown().optional(),
  bindedPersona: z.string().optional().catch(undefined),
});

function resolveCurrentChat(
  character: ModuleCharacter | undefined,
  chat: ModuleChat | undefined,
): ModuleChat | undefined {
  if (chat) return chat;
  if (!character || !("chats" in character)) return undefined;
  const rawChat: unknown = character.chats.at(character.chatPage);
  if (!rawChat) return undefined;
  const parsed = moduleChatFieldsSchema.safeParse(rawChat);
  if (!parsed.success) return { modules: undefined, bindedPersona: undefined };
  return {
    modules: readJsonStringArray(parsed.data.modules),
    bindedPersona: parsed.data.bindedPersona,
  };
}

async function readPresetIntegration(
  sql: ISqlStorage,
): Promise<string | null> {
  const active = await sql.preset.active.get();
  if (active) {
    return (await active.get("moduleIntergration")).moduleIntergration;
  }
  const first = await sql.preset.list({ offset: 0, limit: 1 });
  const firstPreset = first.at(0);
  if (!firstPreset) return null;
  return (
    await sql.preset.read(firstPreset.id, "moduleIntergration")
  ).moduleIntergration;
}

type ModuleIdSources = {
  enabledModules: string[] | undefined;
  currentChat: ModuleChat | undefined;
  character: ModuleCharacter | undefined;
  persona: { embeddedModule?: RisuModule } | null;
  presetIntegration: string | null;
};

function collectModuleIds(sources: ModuleIdSources): string[] {
  const {
    enabledModules,
    currentChat,
    character,
    persona,
    presetIntegration,
  } = sources;
  let ids = enabledModules ?? [];
  if (currentChat) ids = ids.concat(currentChat.modules ?? []);
  if (character && character.modules) ids = ids.concat(character.modules);
  if (persona && persona.embeddedModule) {
    ids = ids.concat([persona.embeddedModule.id]);
  }
  if (presetIntegration) {
    ids = ids.concat(presetIntegration.split(",").map((s) => s.trim()));
  }
  return ids;
}

async function getModulesForCharacter(
  character: ModuleCharacter | undefined,
  chat?: ModuleChat,
) {
  const sql = await getSqlStorage();
  const currentChat = resolveCurrentChat(character, chat);
  const persona = currentChat?.bindedPersona
    ? await loadPersonaById(currentChat.bindedPersona, sql)
    : null;
  const [enabledModules, presetIntegration] = await Promise.all([
    sql.setting.get("enabledModules"),
    readPresetIntegration(sql),
  ]);
  const ids = collectModuleIds({
    enabledModules,
    currentChat,
    character,
    persona,
    presetIntegration,
  });
  return getModuleByIds(ids);
}

export async function getModules(
  character?: ModuleCharacter,
  overrideIds?: string[],
  chat?: ModuleChat,
) {
  if (overrideIds !== undefined) return getModuleByIds(overrideIds);

  const chaId = activeSelection.chaId;
  const chatId = activeSelection.chatId;
  const sql = await getSqlStorage();
  let resolvedCharacter = character;
  if (resolvedCharacter === undefined && chaId) {
    resolvedCharacter = await sql.character.read(chaId, "modules");
  }
  let resolvedChat = chat;
  if (resolvedChat === undefined && chatId) {
    resolvedChat = await sql.chat.read(
      chatId,
      "modules",
      "bindedPersona",
    );
  }
  return getModulesForCharacter(resolvedCharacter, resolvedChat);
}

/**
 * Resolves first-class sandbox groups. Module definitions stay
 * shared; each member keeps a separate instance id for runtime isolation.
 */
export async function getModuleSandboxes(): Promise<ResolvedModuleSandbox[]> {
  const sql = await getSqlStorage();
  const groups = (await sql.setting.get("moduleSandboxGroups")) ?? [];
  if (groups.length === 0) return [];

  const moduleIds = [
    ...new Set(
      groups.flatMap((group) => group.members.map((member) => member.moduleId)),
    ),
  ];
  const modules = await loadModulesByIds(moduleIds, sql);
  const definitions = new Map(modules.map((module) => [module.id, module]));

  return groups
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
export async function describeModuleSandbox(
  groupId: string | undefined,
  visibleModuleIds?: readonly string[],
) {
  const group = (await getModuleSandboxes()).find((g) => g.id === groupId);
  if (!group) return null;
  const memberIds = new Set(group.members.map((member) => member.moduleId));
  const catalog =
    visibleModuleIds && visibleModuleIds.length > 0
      ? await listModuleCatalog()
      : [];
  const catalogById = new Map(catalog.map((module) => [module.id, module]));
  const shared = (visibleModuleIds ?? []).flatMap((moduleId) => {
    if (memberIds.has(moduleId)) return [];
    const module = catalogById.get(moduleId);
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

export async function getModuleLorebooksWithSource(
  character?: ModuleCharacter,
  overrideIds?: string[],
  chat?: ModuleChat,
): Promise<ModuleLorebookSource[]> {
  const modules = await getModules(character, overrideIds, chat);
  const lorebooks: ModuleLorebookSource[] = [];
  for (const module of modules) {
    if (!module.lorebook) continue;

    for (const lorebook of module.lorebook) {
      lorebooks.push({ lorebook, sourceModuleId: module.id });
    }
  }
  return lorebooks;
}

export async function getModuleLorebooks(
  character?: ModuleCharacter,
  overrideIds?: string[],
  chat?: ModuleChat,
) {
  return (await getModuleLorebooksWithSource(character, overrideIds, chat)).map(
    ({ lorebook }) => lorebook,
  );
}

export async function getModuleAssets(
  character?: ModuleCharacter,
  overrideIds?: string[],
  chat?: ModuleChat,
) {
  const modules = await getModules(character, overrideIds, chat);
  let assets: [string, string, string][] = [];
  for (const module of modules) {
    if (module.assets) assets = assets.concat(module.assets);
  }
  return assets;
}

function normalizeModuleTrigger(value: unknown): triggerscript | null {
  return parseTriggerScriptValue(value);
}

async function resolveSandboxes(
  modules: RisuModule[],
  overrideIds: string[] | undefined,
): Promise<ResolvedModuleSandbox[]> {
  if (overrideIds !== undefined) return [];
  const activeIds = new Set(modules.map((module) => module.id));
  return (await getModuleSandboxes())
    .map((group) => ({
      ...group,
      members: group.members.filter((member) =>
        activeIds.has(member.moduleId),
      ),
    }))
    .filter((group) => group.members.length > 0);
}

function getBundledModuleIds(
  sandboxes: ResolvedModuleSandbox[],
): Set<string> {
  return new Set(
    sandboxes.flatMap((group) =>
      group.members.filter((m) => !m.dependency).map((m) => m.moduleId),
    ),
  );
}

function getSharedLoreModuleIds(
  modules: RisuModule[],
  bundledIds: Set<string>,
): string[] {
  return modules
    .filter((module) => !bundledIds.has(module.id) && module.lorebook?.length)
    .map((module) => module.id);
}

function getSandboxOwnerModuleIds(
  modules: RisuModule[],
  moduleId: string,
): string[] {
  return modules
    .filter(
      (candidate) =>
        candidate.id !== moduleId &&
        Boolean(candidate.subModel) &&
        candidate.subModelRequestRules?.some(
          (rule) => rule.enabled && rule.sourceModuleId === moduleId,
        ),
    )
    .map((candidate) => candidate.id);
}

type SharedTriggerContext = {
  enableModuleSubModel: boolean;
  bundled: boolean;
  sharedLoreIds: string[];
  sandboxOwnerModuleIds: string[];
};

function buildSharedTriggers(
  module: RisuModule,
  context: SharedTriggerContext,
): triggerscript[] {
  if (!module.trigger) return [];
  return module.trigger.flatMap((value) => {
    const trigger = normalizeModuleTrigger(value);
    if (!trigger) return [];
    trigger.sourceModuleId = module.id;
    trigger.lowLevelAccess = module.lowLevelAccess;
    if (context.enableModuleSubModel && module.subModel) {
      trigger.subModel = module.subModel;
    }
    if (context.sandboxOwnerModuleIds.length > 0) {
      trigger.sandboxOwnerModuleIds = context.sandboxOwnerModuleIds;
    }
    if (context.bundled) {
      trigger.sandboxModuleIds = [module.id, ...context.sharedLoreIds];
    }
    return [trigger];
  });
}

type SharedEnvironmentContext = {
  modules: RisuModule[];
  options: { onePerModule?: boolean } | undefined;
  bundledIds: Set<string>;
  sharedLoreIds: string[];
  enableModuleSubModel: boolean;
};

function collectSharedEnvironmentTriggers(
  context: SharedEnvironmentContext,
): triggerscript[] {
  const {
    modules,
    options,
    bundledIds,
    sharedLoreIds,
    enableModuleSubModel,
  } = context;
  let triggers: triggerscript[] = [];
  for (const module of modules) {
    if (!module.trigger) continue;
    const bundled = bundledIds.has(module.id);
    if (bundled && (options?.onePerModule || sharedLoreIds.length === 0)) {
      continue;
    }
    const sandboxOwnerModuleIds = enableModuleSubModel
      ? getSandboxOwnerModuleIds(modules, module.id)
      : [];
    triggers = triggers.concat(
      buildSharedTriggers(module, {
        enableModuleSubModel,
        bundled,
        sharedLoreIds,
        sandboxOwnerModuleIds,
      }),
    );
  }
  return triggers;
}

function mergeSandboxModuleIds(
  triggers: triggerscript[],
  sandboxModuleIds: string[],
): void {
  for (const trigger of triggers) {
    trigger.sandboxModuleIds = [
      ...new Set([...(trigger.sandboxModuleIds ?? []), ...sandboxModuleIds]),
    ];
  }
}

function buildSandboxMemberTriggers(
  member: ResolvedModuleSandbox["members"][number],
  group: ResolvedModuleSandbox,
  sandboxModuleIds: string[],
): triggerscript[] {
  if (!member.module.trigger) return [];
  return member.module.trigger.flatMap((value) => {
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
  });
}

function collectSandboxTriggers(
  sandboxes: ResolvedModuleSandbox[],
  sharedLoreIds: string[],
  onePerModule: boolean | undefined,
): triggerscript[] {
  let triggers: triggerscript[] = [];
  const emitted = new Map<string, triggerscript[]>();
  for (const group of sandboxes) {
    const sandboxModuleIds = [
      ...new Set([
        ...group.members.map((member) => member.moduleId),
        ...sharedLoreIds,
      ]),
    ];
    for (const member of group.members) {
      if (!member.module.trigger || member.dependency) continue;
      const previous = onePerModule
        ? emitted.get(member.moduleId)
        : undefined;
      if (previous) {
        mergeSandboxModuleIds(previous, sandboxModuleIds);
        continue;
      }
      const memberTriggers = buildSandboxMemberTriggers(
        member,
        group,
        sandboxModuleIds,
      );
      emitted.set(member.moduleId, memberTriggers);
      triggers = triggers.concat(memberTriggers);
    }
  }
  return triggers;
}

export async function getModuleTriggers(
  character?: ModuleCharacter,
  overrideIds?: string[],
  chat?: ModuleChat,
  options?: {
    /**
     * Emits a module that sits in several bundles once, in its first bundle,
     * with access to the modules of all of them. For edit listeners, which
     * must not transform the same text once per bundle.
     */
    onePerModule?: boolean;
  },
): Promise<triggerscript[]> {
  const modules = await getModules(character, overrideIds, chat);
  const enableModuleSubModel =
    (await (await getSqlStorage()).setting.get("enableModuleSubModel")) ?? false;
  // A bundle runs a member only while that module is enabled for the chat.
  // Dependency members only lend their lorebooks to the bundle.
  const sandboxes = await resolveSandboxes(modules, overrideIds);
  const bundledIds = getBundledModuleIds(sandboxes);
  // A bundled module also runs once in the shared environment, where it sees
  // only the modules that are not bundled, so it can still serve them.
  const sharedLoreIds = getSharedLoreModuleIds(modules, bundledIds);

  const sharedTriggers = collectSharedEnvironmentTriggers({
    modules,
    options,
    bundledIds,
    sharedLoreIds,
    enableModuleSubModel,
  });
  // First-class groups intentionally do not flatten into getModules(). A
  // definition can appear in multiple groups and must execute once per group.
  const sandboxTriggers = collectSandboxTriggers(
    sandboxes,
    sharedLoreIds,
    options?.onePerModule,
  );
  return [...sharedTriggers, ...sandboxTriggers];
}

export async function getModuleRegexScripts(
  character?: ModuleCharacter,
  overrideIds?: string[],
  chat?: ModuleChat,
) {
  const modules = await getModules(character, overrideIds, chat);
  let customscripts: customscript[] = [];
  for (const module of modules) {
    if (module.regex) customscripts = customscripts.concat(module.regex);
  }
  return customscripts;
}

export async function getModuleToggles(
  character?: ModuleCharacter,
  overrideIds?: string[],
) {
  const modules = await getModules(character, overrideIds);
  let costomModuleToggles: string = "";
  for (const module of modules) {
    if (module.customModuleToggle) {
      costomModuleToggles += "\n" + module.customModuleToggle + "\n";
    }
  }
  return costomModuleToggles;
}

export async function getModuleMcps(
  character?: ModuleCharacter,
  overrideIds?: string[],
) {
  const modules = await getModules(character, overrideIds);
  const urls: string[] = [];
  for (const module of modules) {
    const url = module.mcp?.url;
    if (typeof url === "string" && url) urls.push(url);
  }
  return urls;
}

function appendModuleToCharacter(
  currentChar: {
    globalLore: loreBook[];
    customscript: customscript[];
    triggerscript: triggerscript[];
  },
  module: RisuModule,
): void {
  if (module.lorebook) {
    for (const lore of module.lorebook) currentChar.globalLore.push(lore);
  }
  if (module.regex) {
    for (const regex of module.regex) currentChar.customscript.push(regex);
  }
  if (module.trigger) {
    for (const value of module.trigger) {
      const trigger = normalizeModuleTrigger(value);
      if (trigger) currentChar.triggerscript.push(trigger);
    }
  }
}

export async function applyModule() {
  const sel = await alertModuleSelect();
  if (!sel) return;

  const resolved = await getModuleById(sel);
  if (!resolved) return;
  const module = safeStructuredClone(resolved);

  const chaId = activeSelection.chaId;
  if (!chaId) return;
  const sql = await getSqlStorage();
  const currentChar = await sql.character.read(
    chaId,
    "globalLore",
    "customscript",
    "triggerscript",
  );

  appendModuleToCharacter(currentChar, module);

  await sql.character.update(chaId, {
    globalLore: currentChar.globalLore,
    customscript: currentChar.customscript,
    triggerscript: currentChar.triggerscript,
  });

  alertNormal(m.successApplyModule());
}

let lastModuleIds: string = "";

export async function moduleUpdate(
  _characterIndex?: number,
  options: {
    reloadMessages?: boolean;
  } = {},
) {
  const chaId = activeSelection.chaId;
  const chatId = activeSelection.chatId;
  const sql = await getSqlStorage();
  let character:
    | Pick<CharacterFields, "modules" | "hideChatIcon">
    | undefined;
  if (chaId) {
    try {
      character = await sql.character.read(chaId, "modules", "hideChatIcon");
    } catch {
      character = undefined;
    }
  }
  let chat: ModuleChat | undefined;
  if (chatId) {
    try {
      chat = await sql.chat.read(chatId, "modules", "bindedPersona");
    } catch {
      chat = undefined;
    }
  }
  const m = await getModulesForCharacter(character, chat);

  const ids = m.map((m) => m.id).join("-");

  let moduleHideIcon = false;
  let backgroundEmbedding = "";
  m.forEach((module) => {
    if (module.hideIcon) moduleHideIcon = true;

    if (module.backgroundEmbedding) {
      backgroundEmbedding += "\n" + module.backgroundEmbedding + "\n";
    }
  });

  moduleBackgroundEmbedding.set(backgroundEmbedding);
  HideIconStore.set(character?.hideChatIcon || moduleHideIcon);

  if (lastModuleIds !== ids) {
    if (options.reloadMessages !== false) {
      displayController.reload();
    }

    lastModuleIds = ids;
  }
}

export function refreshModules() {
  // Module resolution is reactive and no longer uses a manual cache.
}
