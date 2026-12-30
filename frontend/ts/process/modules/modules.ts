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
import { InFlightGroup } from "../../storage/sql/inFlight";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import {
  onStorageChanged,
  type StorageDomain,
} from "../../storage/sql/storageEvents.svelte";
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

const activeModulesInFlight = new InFlightGroup<string, RisuModule[]>();
const cachedActiveModules = new Map<string, RisuModule[]>();
const MAX_CACHED_ACTIVE_MODULES = 6;

const MODULE_INVALIDATION_DOMAINS = [
  "module",
  "character",
  "chat",
  "preset",
  "persona",
] as const;

const MODULE_DOMAIN_FIELD_DEPS: Partial<
  Record<StorageDomain, ReadonlySet<string>>
> = {
  character: new Set(["modules"]),
  chat: new Set(["modules", "bindedPersona"]),
  preset: new Set(["moduleIntergration"]),
  setting: new Set([
    "enabledModules",
    "moduleSandboxGroups",
    "activeBotPresetId",
    "activePersonaId",
    "selectedPersona",
    "personas",
  ]),
};

for (const domain of MODULE_INVALIDATION_DOMAINS) {
  const fieldDeps = MODULE_DOMAIN_FIELD_DEPS[domain];
  onStorageChanged(domain, (changedKey) => {
    if (changedKey && fieldDeps && !fieldDeps.has(changedKey)) return;
    activeModulesInFlight.clear();
    cachedActiveModules.clear();
  });
}

onStorageChanged("setting", (changedKey) => {
  if (changedKey && changedKey !== "enabledModules") return;
  activeModulesInFlight.clear();
  cachedActiveModules.clear();
});

/**
 * Stores a resolved active-module list under one or more lookup keys with a
 * small upper bound so callers passing explicit vs implicit room state share
 * the cache without evicting each other.
 * 명시적/암묵적 방 상태를 전달하는 호출자들이 서로 캐시를 밀어내지 않도록
 * 소형 상한 내에서 해석된 활성 모듈 목록을 저장함.
 */
function rememberActiveModules(keys: string[], modules: RisuModule[]): void {
  for (const k of keys) {
    cachedActiveModules.set(k, modules);
  }
  while (cachedActiveModules.size > MAX_CACHED_ACTIVE_MODULES) {
    const oldest = cachedActiveModules.keys().next().value;
    if (oldest === undefined) break;
    cachedActiveModules.delete(oldest);
  }
}

/**
 * Builds a deterministic singleflight key for a `getModules` call.
 * `getModules` 호출용 결정론적 단일 비행(singleflight) 키를 생성한다.
 *
 * @param character - Optional explicit character source. 선택적 명시 캐릭터 소스.
 * @param overrideIds - Optional explicit module IDs. 선택적 명시 모듈 ID 목록.
 * @param chat - Optional explicit chat source. 선택적 명시 채팅 소스.
 * @returns Singleflight deduplication key. 중복 제거용 키.
 */
function buildGetModulesKey(
  character?: ModuleCharacter,
  overrideIds?: string[],
  chat?: ModuleChat,
): string {
  if (overrideIds !== undefined) {
    return `override:${overrideIds.join("\0")}`;
  }
  const chaKey = activeSelection.chaId ?? "";
  const chatKey = activeSelection.chatId ?? "";
  const charModulesKey =
    character === undefined
      ? "<load>"
      : (character.modules ?? []).join("\0");
  const chatModulesKey =
    chat === undefined ? "<load>" : (chat.modules ?? []).join("\0");
  const personaKey =
    chat === undefined ? "<load>" : (chat.bindedPersona ?? "");
  return `${chaKey}|${chatKey}|${charModulesKey}|${chatModulesKey}|${personaKey}`;
}

/**
 * Resolves module records matching any of the provided IDs or namespaces,
 * querying only the lightweight `namespace` projection during indexing.
 * 제공된 ID 또는 네임스페이스와 일치하는 모듈 레코드를 조회하며, 색인 단계에서
 * 경량 `namespace` 투영만 읽는다.
 *
 * @param ids - Requested module IDs or namespaces. 요청된 모듈 ID 또는 네임스페이스 목록.
 * @returns Deduplicated matching module records. 중복 제거된 일치 모듈 목록.
 */
async function getModuleByIds(ids: string[]) {
  const nonEmptyIds = ids.filter((id) => id.length > 0);
  if (nonEmptyIds.length === 0) return [];
  const idSet = new Set(nonEmptyIds);
  const sql = await getSqlStorage();
  const total = await sql.module.count();
  if (total === 0) return [];
  const indexRows = await sql.module.list(
    { offset: 0, limit: total },
    "namespace",
  );
  const matchedIds = indexRows
    .filter(
      (row) => idSet.has(row.id) || (row.namespace && idSet.has(row.namespace)),
    )
    .map((row) => row.id);
  const modules = await loadModulesByIds(matchedIds, sql);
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
  const key = buildGetModulesKey(character, overrideIds, chat);
  if (overrideIds === undefined) {
    const cached = cachedActiveModules.get(key);
    if (cached !== undefined) return cached;
  }
  return activeModulesInFlight.run(key, async () => {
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
    const resolvedKey = buildGetModulesKey(
      resolvedCharacter,
      undefined,
      resolvedChat,
    );
    const resolvedCached = cachedActiveModules.get(resolvedKey);
    if (resolvedCached !== undefined) {
      if (chaId) rememberActiveModules([key], resolvedCached);
      return resolvedCached;
    }
    const modules = await getModulesForCharacter(resolvedCharacter, resolvedChat);
    if (chaId) rememberActiveModules([key, resolvedKey], modules);
    return modules;
  });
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

/**
 * Flattens regex scripts from already-loaded modules without issuing SQL queries.
 * SQL 조회 없이 이미 로드된 모듈에서 정규식 스크립트를 평탄화한다.
 *
 * @param modules - Preloaded module list. 사전 로드된 모듈 목록.
 * @returns Combined regex script list. 결합된 정규식 스크립트 목록.
 */
export function collectModuleRegexScripts(
  modules: readonly RisuModule[],
): customscript[] {
  const customscripts: customscript[] = [];
  for (const module of modules) {
    if (module.regex) customscripts.push(...module.regex);
  }
  return customscripts;
}

/**
 * Flattens asset tuples from already-loaded modules without issuing SQL queries.
 * SQL 조회 없이 이미 로드된 모듈에서 에셋 튜플을 평탄화한다.
 *
 * @param modules - Preloaded module list. 사전 로드된 모듈 목록.
 * @returns Combined asset tuple list. 결합된 에셋 튜플 목록.
 */
export function collectModuleAssets(
  modules: readonly RisuModule[],
): [string, string, string][] {
  const assets: [string, string, string][] = [];
  for (const module of modules) {
    if (module.assets) assets.push(...module.assets);
  }
  return assets;
}

export async function getModuleAssets(
  character?: ModuleCharacter,
  overrideIds?: string[],
  chat?: ModuleChat,
) {
  const modules = await getModules(character, overrideIds, chat);
  return collectModuleAssets(modules);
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

/**
 * Resolves trigger scripts from an already-loaded module list, returning early
 * with zero SQL queries when no module defines any triggers.
 * 이미 로드된 모듈 목록에서 트리거 스크립트를 해석하며, 트리거를 정의한
 * 모듈이 없으면 SQL 조회 없이 즉시 빈 배열을 반환한다.
 *
 * @param modules - Loaded module list. 로드된 모듈 목록.
 * @param overrideIds - Optional explicit module override list. 선택적 명시 모듈 ID 목록.
 * @param options - Optional emission options. 선택적 방출 옵션.
 * @returns Resolved trigger scripts. 해석된 트리거 스크립트 목록.
 */
export async function resolveModuleTriggersFromModules(
  modules: RisuModule[],
  overrideIds?: string[],
  options?: {
    /**
     * Emits a module that sits in several bundles once, in its first bundle,
     * with access to the modules of all of them. For edit listeners, which
     * must not transform the same text once per bundle.
     */
    onePerModule?: boolean;
  },
): Promise<triggerscript[]> {
  if (!modules.some((mod) => Boolean(mod.trigger && mod.trigger.length > 0))) {
    return [];
  }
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
  return resolveModuleTriggersFromModules(modules, overrideIds, options);
}

export async function getModuleRegexScripts(
  character?: ModuleCharacter,
  overrideIds?: string[],
  chat?: ModuleChat,
) {
  const modules = await getModules(character, overrideIds, chat);
  return collectModuleRegexScripts(modules);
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

/**
 * Builds updated character arrays with entries appended from `module` without
 * mutating the arrays read from storage cache.
 * 저장소 캐시에서 읽은 배열을 직접 변이하지 않고 `module`의 항목을 추가한
 * 새 캐릭터 배열 패치를 생성함.
 *
 * @param currentChar - Current character lore and script arrays. 현재 캐릭터의 로어 및 스크립트 배열.
 * @param module - Cloned module definition to append. 추가할 복제된 모듈 정의.
 * @returns New non-mutating arrays ready for `sql.character.update`. `sql.character.update`에 전달할 새 배열 패치.
 */
function buildModuleCharacterPatch(
  currentChar: {
    globalLore: loreBook[];
    customscript: customscript[];
    triggerscript: triggerscript[];
  },
  module: RisuModule,
): {
  globalLore: loreBook[];
  customscript: customscript[];
  triggerscript: triggerscript[];
} {
  const globalLore = module.lorebook
    ? [...currentChar.globalLore, ...module.lorebook]
    : [...currentChar.globalLore];
  const customscript = module.regex
    ? [...currentChar.customscript, ...module.regex]
    : [...currentChar.customscript];
  const triggerscript = [...currentChar.triggerscript];
  if (module.trigger) {
    for (const value of module.trigger) {
      const trigger = normalizeModuleTrigger(value);
      if (trigger) triggerscript.push(trigger);
    }
  }
  return { globalLore, customscript, triggerscript };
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

  const patch = buildModuleCharacterPatch(currentChar, module);
  await sql.character.update(chaId, patch);

  alertNormal(m.successApplyModule());
}

let lastModuleIds: string = "";
let lastModuleRoomKey: string = "";

/**
 * Collects combined background embedding text and icon-visibility flag across
 * active modules.
 * 활성 모듈 전반의 배경 임베딩 문자열과 아이콘 숨김 플래그를 집계한다.
 *
 * @param modules - Active modules. 활성 모듈 목록.
 * @returns Combined embedding markup and hide-icon flag. 결합된 임베딩과 아이콘 숨김 여부.
 */
function summarizeModulePresentation(modules: readonly RisuModule[]): {
  moduleHideIcon: boolean;
  backgroundEmbedding: string;
} {
  let moduleHideIcon = false;
  let backgroundEmbedding = "";
  for (const module of modules) {
    if (module.hideIcon) moduleHideIcon = true;
    if (module.backgroundEmbedding) {
      backgroundEmbedding += "\n" + module.backgroundEmbedding + "\n";
    }
  }
  return { moduleHideIcon, backgroundEmbedding };
}

/**
 * Reads optional character and chat module selections for `moduleUpdate`.
 * `moduleUpdate`용 선택적 캐릭터 및 채팅 모듈 선택 정보를 조회한다.
 *
 * @param sql - SQL storage instance. SQL 저장소 인스턴스.
 * @param chaId - Active character ID or null. 활성 캐릭터 ID 또는 null.
 * @param chatId - Active chat ID or null. 활성 채팅 ID 또는 null.
 * @returns Character and chat module selection fields. 캐릭터와 채팅의 모듈 선택 필드.
 */
async function loadModuleUpdateTargets(
  sql: ISqlStorage,
  chaId: string | null,
  chatId: string | null,
): Promise<{
  character?: Pick<CharacterFields, "modules" | "hideChatIcon">;
  chat?: ModuleChat;
}> {
  const [character, chat] = await Promise.all([
    chaId
      ? sql.character.read(chaId, "modules", "hideChatIcon").catch(() => undefined)
      : Promise.resolve(undefined),
    chatId
      ? sql.chat.read(chatId, "modules", "bindedPersona").catch(() => undefined)
      : Promise.resolve(undefined),
  ]);
  return { character, chat };
}

export async function moduleUpdate(
  _characterIndex?: number,
  options: {
    reloadMessages?: boolean;
  } = {},
) {
  const chaId = activeSelection.chaId;
  const chatId = activeSelection.chatId;
  const roomKey = `${chaId ?? ""}:${chatId ?? ""}`;
  const sameRoom = roomKey === lastModuleRoomKey;
  const sql = await getSqlStorage();
  const { character, chat } = await loadModuleUpdateTargets(sql, chaId, chatId);
  const modules = await getModules(character, undefined, chat);
  const ids = modules.map((mod) => mod.id).join("-");
  const { moduleHideIcon, backgroundEmbedding } =
    summarizeModulePresentation(modules);

  moduleBackgroundEmbedding.set(backgroundEmbedding);
  HideIconStore.set(character?.hideChatIcon || moduleHideIcon);

  lastModuleRoomKey = roomKey;
  if (lastModuleIds !== ids) {
    if (sameRoom && options.reloadMessages !== false) {
      displayController.reload();
    }
    lastModuleIds = ids;
  }
}

export function refreshModules() {
  cachedActiveModules.clear();
  activeModulesInFlight.clear();
}
