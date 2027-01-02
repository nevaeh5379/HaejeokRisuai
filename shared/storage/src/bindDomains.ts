import type { ISqlStorage } from "./sqlStorage.ts";

/**
 * Wraps `ISqlStorage["setting"]` as a plain own-property object so object
 * spread (`{ ...storage.setting }`) preserves every method.
 * 객체 스프레드(`{ ...storage.setting }`) 시 모든 메서드가 유지되도록
 * `ISqlStorage["setting"]`을 자체 속성 일반 객체로 감싼다.
 *
 * @param domain - Setting domain instance. 설정 도메인 인스턴스.
 * @returns Spread-safe setting domain object. 스프레드 안전 설정 도메인 객체.
 */
export function bindSettingDomain(
  domain: ISqlStorage["setting"],
): ISqlStorage["setting"] {
  return {
    get: (key) => domain.get(key),
    set: (key, value) => domain.set(key, value),
    setMany: (patch) => domain.setMany(patch),
    delete: (key) => domain.delete(key),
    keys: () => domain.keys(),
    getMany: (keys) => domain.getMany(keys),
  };
}

/**
 * Shared contract for ordered entity domains with an active selection pointer.
 * 활성 선택 포인터를 가진 정렬 엔티티 도메인의 공통 계약.
 */
interface ActiveOrderedDomain<TEntity, TPatch> {
  ref(id: string): TEntity;
  load(id: string): Promise<TEntity>;
  update(id: string, patch: TPatch): Promise<void>;
  create(name: string, initial?: TPatch): Promise<TEntity>;
  delete(id: string): Promise<void>;
  count(): Promise<number>;
  move(id: string, position: number): Promise<void>;
  active: {
    get(): Promise<TEntity | null>;
    set(id: string): Promise<void>;
  };
}

/**
 * Wraps the shared methods of an active-ordered entity domain as own properties.
 * 활성 선택 포인터를 가진 정렬 엔티티 도메인의 공통 메서드를 자체 속성으로 감싼다.
 *
 * @param domain - Ordered entity domain instance. 정렬 엔티티 도메인 인스턴스.
 * @returns Spread-safe shared domain methods. 스프레드 안전 공통 도메인 메서드 객체.
 */
function bindActiveOrderedDomain<TEntity, TPatch>(
  domain: ActiveOrderedDomain<TEntity, TPatch>,
): ActiveOrderedDomain<TEntity, TPatch> {
  return {
    ref: (id) => domain.ref(id),
    load: (id) => domain.load(id),
    update: (id, patch) => domain.update(id, patch),
    create: (name, initial) => domain.create(name, initial),
    delete: (id) => domain.delete(id),
    count: () => domain.count(),
    move: (id, position) => domain.move(id, position),
    active: {
      get: () => domain.active.get(),
      set: (id) => domain.active.set(id),
    },
  };
}

/**
 * Wraps `ISqlStorage["preset"]` as a plain own-property object so object
 * spread (`{ ...storage.preset }`) preserves every method.
 * 객체 스프레드(`{ ...storage.preset }`) 시 모든 메서드가 유지되도록
 * `ISqlStorage["preset"]`을 자체 속성 일반 객체로 감싼다.
 *
 * @param domain - Preset domain instance. 프리셋 도메인 인스턴스.
 * @returns Spread-safe preset domain object. 스프레드 안전 프리셋 도메인 객체.
 */
export function bindPresetDomain(
  domain: ISqlStorage["preset"],
): ISqlStorage["preset"] {
  return {
    createMany: (...args) => domain.createMany(...args),
    ...bindActiveOrderedDomain(domain),
    read: (id, ...keys) => domain.read(id, ...keys),
    list: (options, ...keys) => domain.list(options, ...keys),
  };
}

/**
 * Wraps `ISqlStorage["character"]` as a plain own-property object so object
 * spread (`{ ...storage.character }`) preserves every method.
 * 객체 스프레드(`{ ...storage.character }`) 시 모든 메서드가 유지되도록
 * `ISqlStorage["character"]`을 자체 속성 일반 객체로 감싼다.
 *
 * @param domain - Character domain instance. 캐릭터 도메인 인스턴스.
 * @returns Spread-safe character domain object. 스프레드 안전 캐릭터 도메인 객체.
 */
export function bindCharacterDomain(
  domain: ISqlStorage["character"],
): ISqlStorage["character"] {
  return {
    createMany: (...args) => domain.createMany(...args),
    count: () => domain.count(),
    list: (options) => domain.list(options),
    searchByTag: (tag, limit) => domain.searchByTag(tag, limit),
    searchByName: (name, limit) => domain.searchByName(name, limit),
    ref: (id) => domain.ref(id),
    load: (id) => domain.load(id),
    create: (name, chaId) => domain.create(name, chaId),
    read: (id, ...keys) => domain.read(id, ...keys),
    readMany: (ids, keys) => domain.readMany(ids, keys),
    update: (id, patch) => domain.update(id, patch),
    delete: (id) => domain.delete(id),
    position: {
      max: () => domain.position.max(),
    },
  };
}

/**
 * Wraps `ISqlStorage["group"]` as a plain own-property object so object
 * spread (`{ ...storage.group }`) preserves every method.
 * 객체 스프레드(`{ ...storage.group }`) 시 모든 메서드가 유지되도록
 * `ISqlStorage["group"]`을 자체 속성 일반 객체로 감싼다.
 *
 * @param domain - Group domain instance. 그룹 도메인 인스턴스.
 * @returns Spread-safe group domain object. 스프레드 안전 그룹 도메인 객체.
 */
export function bindGroupDomain(
  domain: ISqlStorage["group"],
): ISqlStorage["group"] {
  return {
    createMany: (...args) => domain.createMany(...args),
    ref: (id) => domain.ref(id),
    load: (id) => domain.load(id),
    create: (name, chaId) => domain.create(name, chaId),
    read: (id, ...keys) => domain.read(id, ...keys),
    readMany: (ids, keys) => domain.readMany(ids, keys),
    update: (id, patch) => domain.update(id, patch),
    delete: (id) => domain.delete(id),
  };
}

/**
 * Wraps `ISqlStorage["chat"]` as a plain own-property object so object
 * spread (`{ ...storage.chat }`) preserves every method.
 * 객체 스프레드(`{ ...storage.chat }`) 시 모든 메서드가 유지되도록
 * `ISqlStorage["chat"]`을 자체 속성 일반 객체로 감싼다.
 *
 * @param domain - Chat domain instance. 채팅 도메인 인스턴스.
 * @returns Spread-safe chat domain object. 스프레드 안전 채팅 도메인 객체.
 */
export function bindChatDomain(
  domain: ISqlStorage["chat"],
): ISqlStorage["chat"] {
  return {
    createMany: (...args) => domain.createMany(...args),
    ref: (id) => domain.ref(id),
    load: (id) => domain.load(id),
    read: (id, ...keys) => domain.read(id, ...keys),
    readMany: (ids, keys) => domain.readMany(ids, keys),
    update: (id, patch) => domain.update(id, patch),
    count: (characterId) => domain.count(characterId),
    list: (characterId, options) => domain.list(characterId, options),
    create: (characterId, name, position) =>
      domain.create(characterId, name, position),
    delete: (id) => domain.delete(id),
    move: (id, position) => domain.move(id, position),
    listRecent: (limit, activeChatId) =>
      domain.listRecent(limit, activeChatId),
    position: {
      max: (id) => domain.position.max(id),
    },
    folder: {
      list: (characterId) => domain.folder.list(characterId),
      create: (characterId, name, position) =>
        domain.folder.create(characterId, name, position),
      update: (characterId, folderId, patch) =>
        domain.folder.update(characterId, folderId, patch),
      delete: (characterId, folderId) =>
        domain.folder.delete(characterId, folderId),
      move: (characterId, folderId, position) =>
        domain.folder.move(characterId, folderId, position),
    },
  };
}

/**
 * Wraps `ISqlStorage["module"]` as a plain own-property object so object
 * spread (`{ ...storage.module }`) preserves every method.
 * 객체 스프레드(`{ ...storage.module }`) 시 모든 메서드가 유지되도록
 * `ISqlStorage["module"]`을 자체 속성 일반 객체로 감싼다.
 *
 * @param domain - Module domain instance. 모듈 도메인 인스턴스.
 * @returns Spread-safe module domain object. 스프레드 안전 모듈 도메인 객체.
 */
export function bindModuleDomain(
  domain: ISqlStorage["module"],
): ISqlStorage["module"] {
  return {
    createMany: (...args) => domain.createMany(...args),
    ref: (id) => domain.ref(id),
    load: (id) => domain.load(id),
    read: (id) => domain.read(id),
    readMany: (ids) => domain.readMany(ids),
    update: (id, patch) => domain.update(id, patch),
    create: (name, initial) => domain.create(name, initial),
    delete: (id) => domain.delete(id),
    count: () => domain.count(),
    list: (options, ...keys) => domain.list(options, ...keys),
    move: (id, position) => domain.move(id, position),
  };
}

/**
 * Wraps `ISqlStorage["persona"]` as a plain own-property object so object
 * spread (`{ ...storage.persona }`) preserves every method.
 * 객체 스프레드(`{ ...storage.persona }`) 시 모든 메서드가 유지되도록
 * `ISqlStorage["persona"]`을 자체 속성 일반 객체로 감싼다.
 *
 * @param domain - Persona domain instance. 페르소나 도메인 인스턴스.
 * @returns Spread-safe persona domain object. 스프레드 안전 페르소나 도메인 객체.
 */
export function bindPersonaDomain(
  domain: ISqlStorage["persona"],
): ISqlStorage["persona"] {
  return {
    ...bindActiveOrderedDomain(domain),
    read: (id) => domain.read(id),
    list: (options, ...keys) => domain.list(options, ...keys),
  };
}

/**
 * Wraps `ISqlStorage["message"]` as a plain own-property object so object
 * spread (`{ ...storage.message }`) preserves every method.
 * 객체 스프레드(`{ ...storage.message }`) 시 모든 메서드가 유지되도록
 * `ISqlStorage["message"]`을 자체 속성 일반 객체로 감싼다.
 *
 * @param domain - Message domain instance. 메시지 도메인 인스턴스.
 * @returns Spread-safe message domain object. 스프레드 안전 메시지 도메인 객체.
 */
export function bindMessageDomain(
  domain: ISqlStorage["message"],
): ISqlStorage["message"] {
  return {
    createMany: (...args) => domain.createMany(...args),
    create: (chatId, message) => domain.create(chatId, message),
    delete: (id) => domain.delete(id),
    list: (chatId) => domain.list(chatId),
    read: (id, ...keys) => domain.read(id, ...keys),
    readMany: (ids, keys) => domain.readMany(ids, keys),
    update: (id, patch, revision) => domain.update(id, patch, revision),
    page: (chatId, before, limit) => domain.page(chatId, before, limit),
    search: (query, scope, limit) => domain.search(query, scope, limit),
  };
}
