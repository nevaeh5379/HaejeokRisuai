import type { IPluginStorage, ISqlStorage } from "./sqlStorage.ts";

/**
 * Wraps `ISqlStorage["authorNote"]` as a plain own-property object so object
 * spread (`{ ...storage.authorNote }`) preserves every method and sub-object.
 * 객체 스프레드(`{ ...storage.authorNote }`) 시 모든 메서드와 하위 객체가 유지되도록
 * `ISqlStorage["authorNote"]`을 자체 속성 일반 객체로 감싼다.
 *
 * @param domain - Author note domain instance. 작가 노트 도메인 인스턴스.
 * @returns Spread-safe author note domain object. 스프레드 안전 작가 노트 도메인 객체.
 */
export function bindAuthorNoteDomain(
  domain: ISqlStorage["authorNote"],
): ISqlStorage["authorNote"] {
  return {
    ref: (id) => domain.ref(id),
    load: (id) => domain.load(id),
    read: (id) => domain.read(id),
    update: (id, patch) => domain.update(id, patch),
    createMany: (rows) => domain.createMany(rows),
    create: (name, content) => domain.create(name, content),
    delete: (id) => domain.delete(id),
    count: () => domain.count(),
    list: (options, ...keys) => domain.list(options, ...keys),
    scriptWrite: {
      get: () => domain.scriptWrite.get(),
      set: (enabled) => domain.scriptWrite.set(enabled),
    },
  };
}

/**
 * Wraps `ISqlStorage["branch"]` as a plain own-property object so object
 * spread (`{ ...storage.branch }`) preserves every method.
 * 객체 스프레드(`{ ...storage.branch }`) 시 모든 메서드가 유지되도록
 * `ISqlStorage["branch"]`을 자체 속성 일반 객체로 감싼다.
 *
 * @param domain - Branch domain instance. 브랜치 도메인 인스턴스.
 * @returns Spread-safe branch domain object. 스프레드 안전 브랜치 도메인 객체.
 */
export function bindBranchDomain(
  domain: ISqlStorage["branch"],
): ISqlStorage["branch"] {
  return {
    list: (chatId) => domain.list(chatId),
    graph: (chatId) => domain.graph(chatId),
    graphPage: (chatId, offset, limit) => domain.graphPage(chatId, offset, limit),
    messages: (chatId, branchId, options) =>
      domain.messages(chatId, branchId, options),
    replaceGraphs: (input) => domain.replaceGraphs(input),
    upsertLinks: (links) => domain.upsertLinks(links),
    create: (input) => domain.create(input),
    activate: (chatId, branchId) => domain.activate(chatId, branchId),
  };
}

/**
 * Wraps `IPluginStorage` as a plain own-property object so object spread
 * (`{ ...storage.plugin }`) preserves every method and `script` sub-object.
 * 객체 스프레드(`{ ...storage.plugin }`) 시 모든 메서드와 `script` 하위 객체가
 * 유지되도록 `IPluginStorage`를 자체 속성 일반 객체로 감싼다.
 *
 * @param domain - Plugin domain instance. 플러그인 도메인 인스턴스.
 * @returns Spread-safe plugin domain object. 스프레드 안전 플러그인 도메인 객체.
 */
export function bindPluginDomain(domain: IPluginStorage): IPluginStorage {
  return {
    script: {
      load: (pluginId) => domain.script.load(pluginId),
      upsert: (script) => domain.script.upsert(script),
      upsertMany: (scripts) => domain.script.upsertMany(scripts),
    },
    load: (pluginId) => domain.load(pluginId),
    loadAll: (options) => domain.loadAll(options),
    loadAllWithScripts: (options) => domain.loadAllWithScripts(options),
    upsert: (plugin) => domain.upsert(plugin),
    upsertMany: (plugins) => domain.upsertMany(plugins),
    delete: (pluginId) => domain.delete(pluginId),
    deleteMany: (pluginIds) => domain.deleteMany(pluginIds),
    patchArguments: (id, patch) => domain.patchArguments(id, patch),
    setEnabled: (pluginId, enabled) => domain.setEnabled(pluginId, enabled),
    reorder: (pluginIds) => domain.reorder(pluginIds),
  };
}

/**
 * Wraps `ISqlStorage["lorebook"]` as a plain own-property object so object
 * spread (`{ ...storage.lorebook }`) preserves every method.
 * 객체 스프레드(`{ ...storage.lorebook }`) 시 모든 메서드가 유지되도록
 * `ISqlStorage["lorebook"]`을 자체 속성 일반 객체로 감싼다.
 *
 * @param domain - Lorebook domain instance. 로어북 도메인 인스턴스.
 * @returns Spread-safe lorebook domain object. 스프레드 안전 로어북 도메인 객체.
 */
export function bindLorebookDomain(
  domain: ISqlStorage["lorebook"],
): ISqlStorage["lorebook"] {
  return {
    count: () => domain.count(),
    list: (options) => domain.list(options),
    read: (position) => domain.read(position),
    update: (position, patch) => domain.update(position, patch),
    create: (name) => domain.create(name),
    delete: (position) => domain.delete(position),
    move: (position, to) => domain.move(position, to),
  };
}

/**
 * Wraps `ISqlStorage["script"]` as a plain own-property object so object
 * spread (`{ ...storage.script }`) preserves every method.
 * 객체 스프레드(`{ ...storage.script }`) 시 모든 메서드가 유지되도록
 * `ISqlStorage["script"]`을 자체 속성 일반 객체로 감싼다.
 *
 * @param domain - Script domain instance. 스크립트 도메인 인스턴스.
 * @returns Spread-safe script domain object. 스프레드 안전 스크립트 도메인 객체.
 */
export function bindScriptDomain(
  domain: ISqlStorage["script"],
): ISqlStorage["script"] {
  return {
    count: () => domain.count(),
    list: (options) => domain.list(options),
    read: (position) => domain.read(position),
    update: (position, patch) => domain.update(position, patch),
    create: (value, position) => domain.create(value, position),
    delete: (position) => domain.delete(position),
    move: (position, to) => domain.move(position, to),
  };
}

/**
 * Wraps `ISqlStorage["prompt"]` as a plain own-property object so object
 * spread (`{ ...storage.prompt }`) preserves every method.
 * 객체 스프레드(`{ ...storage.prompt }`) 시 모든 메서드가 유지되도록
 * `ISqlStorage["prompt"]`을 자체 속성 일반 객체로 감싼다.
 *
 * @param domain - Prompt domain instance. 프롬프트 도메인 인스턴스.
 * @returns Spread-safe prompt domain object. 스프레드 안전 프롬프트 도메인 객체.
 */
export function bindPromptDomain(
  domain: ISqlStorage["prompt"],
): ISqlStorage["prompt"] {
  return {
    read: () => domain.read(),
    update: (patch) => domain.update(patch),
  };
}

/**
 * Wraps `ISqlStorage["pluginCustomStorage"]` as a plain own-property object so
 * object spread (`{ ...storage.pluginCustomStorage }`) preserves every method.
 * 객체 스프레드(`{ ...storage.pluginCustomStorage }`) 시 모든 메서드가 유지되도록
 * `ISqlStorage["pluginCustomStorage"]`을 자체 속성 일반 객체로 감싼다.
 *
 * @param domain - Plugin custom storage domain instance. 플러그인 사용자 저장소 도메인 인스턴스.
 * @returns Spread-safe plugin custom storage domain object. 스프레드 안전 플러그인 사용자 저장소 도메인 객체.
 */
export function bindPluginCustomStorageDomain(
  domain: ISqlStorage["pluginCustomStorage"],
): ISqlStorage["pluginCustomStorage"] {
  return {
    count: () => domain.count(),
    keys: (options) => domain.keys(options),
    get: (key) => domain.get(key),
    setMany: (entries) => domain.setMany(entries),
    set: (key, value) => domain.set(key, value),
    delete: (key) => domain.delete(key),
    clear: () => domain.clear(),
  };
}
