import { AuthorNote } from "../../../shared/protocol/domain/authorNote.ts";
import { Character, type CharacterFields } from "../../../shared/protocol/domain/character.ts";
import { Chat, type ChatFields } from "../../../shared/protocol/domain/chat.ts";
import { GroupChat, type GroupChatFields } from "../../../shared/protocol/domain/groupChat.ts";
import { Module, type ModuleFields } from "../../../shared/protocol/domain/module.ts";
import { Persona, type PersonaFields } from "../../../shared/protocol/domain/persona.ts";
import { Preset, type PresetFields } from "../../../shared/protocol/domain/preset.ts";
import type { SettingFields } from "../../../shared/protocol/domain/setting.ts";
import type { ISqlStorage } from "../../../shared/storage/src/sqlStorageContracts.ts";
import { projectFields, projectRuntimeFields } from "../../../drivers/common/fieldProjection.ts";
import {
  authorNoteFieldsBase,
  characterFieldsBase,
  chatFieldsBase,
  groupChatFieldsBase,
  moduleFieldsBase,
  personaFieldsBase,
  presetFieldsBase,
} from "../../../drivers/common/projectionBases.ts";
import type { StorageTrpcClient } from "./trpcClient.ts";

/**
 * Projects a partial record row returned over tRPC onto `Pick<T, K>`.
 * tRPC로 반환된 부분 레코드 행을 `Pick<T, K>`로 투영함.
 */
function projectRow<T extends object, K extends keyof T>(
  base: T,
  row: Partial<T>,
  keys: readonly K[],
): Pick<T, K> {
  return projectRuntimeFields(base, row, keys);
}

/**
 * Creates the `character` domain backed by tRPC.
 * tRPC에 기반한 `character` 도메인을 생성함.
 *
 * @param trpc - Typed storage tRPC client. 타입 지정 저장소 tRPC 클라이언트.
 * @returns The character domain. 캐릭터 도메인.
 */
export function createCharacterDomain(trpc: StorageTrpcClient): ISqlStorage["character"] {
  const readFields = async <K extends keyof CharacterFields>(
    id: string,
    keys: readonly [K, ...K[]],
  ): Promise<Pick<CharacterFields, K>> =>
    projectRow(
      characterFieldsBase(),
      await trpc.character.read.query({
        id,
        keys: [keys[0], ...keys.slice(1)],
      }),
      keys,
    );

  const character: ISqlStorage["character"] = {
    count: () => trpc.character.count.query(),
    list: (options) => trpc.character.list.query(options),
    searchByTag: (tag, limit) => trpc.character.searchByTag.query({ tag, limit }),
    searchByName: (name, limit) => trpc.character.searchByName.query({ name, limit }),
    ref: (id) =>
      new Character(
        id,
        <K extends keyof CharacterFields>(...keys: [K, ...K[]]) => readFields(id, keys),
        (patch) => trpc.character.update.mutate({ id, patch }),
      ),
    load: async (id) => character.ref((await trpc.character.load.query({ id })).id),
    createMany: (rows) => trpc.character.createMany.mutate([...rows]),
    create: async (name, initial) =>
      character.ref(
        (
          await trpc.character.create.mutate({
            name,
            initial: typeof initial === "string" ? { chaId: initial } : initial,
          })
        ).id,
      ),
    read: <K extends keyof CharacterFields>(id: string, ...keys: [K, ...K[]]) => readFields(id, keys),
    readMany: async <K extends keyof CharacterFields>(ids: readonly string[], keys: readonly K[]) => {
      if (ids.length === 0) return [];
      const rows = await trpc.character.readMany.query({
        ids: [...ids],
        keys: [...keys],
      });
      return rows.map((row) => ({
        ...projectRow(characterFieldsBase(), row, keys),
        chaId: row.chaId,
      }));
    },
    update: (id, patch) => trpc.character.update.mutate({ id, patch }),
    delete: (id) => trpc.character.delete.mutate({ id }),
    position: { max: () => trpc.character.position.max.query() },
  };
  return character;
}

/**
 * Creates the `group` domain backed by tRPC.
 * tRPC에 기반한 `group` 도메인을 생성함.
 *
 * @param trpc - Typed storage tRPC client. 타입 지정 저장소 tRPC 클라이언트.
 * @returns The group domain. 그룹 도메인.
 */
export function createGroupDomain(trpc: StorageTrpcClient): ISqlStorage["group"] {
  const readFields = async <K extends keyof GroupChatFields>(
    id: string,
    keys: readonly [K, ...K[]],
  ): Promise<Pick<GroupChatFields, K>> => {
    const row = await trpc.group.read.query({
      id,
      keys: [keys[0], ...keys.slice(1)],
    });
    return projectRow(groupChatFieldsBase(), row, keys);
  };

  const group: ISqlStorage["group"] = {
    ref: (id) =>
      new GroupChat(
        id,
        <K extends keyof GroupChatFields>(
          ...keys: readonly K[]
        ): Promise<Pick<GroupChatFields, K>> => {
          const first = keys.at(0);
          if (first === undefined) {
            return Promise.resolve(projectRow(groupChatFieldsBase(), {}, keys));
          }
          return readFields(id, [first, ...keys.slice(1)]);
        },
        (patch) => trpc.group.update.mutate({ id, patch }),
      ),
    load: async (id) => {
      const res = await trpc.group.load.query({ id });
      return group.ref(res.id);
    },
    createMany: (rows) => trpc.group.createMany.mutate([...rows]),
    create: async (name, initial) => {
      const res = await trpc.group.create.mutate({
        name,
        initial: typeof initial === "string" ? { chaId: initial } : initial,
      });
      return group.ref(res.id);
    },
    read: <K extends keyof GroupChatFields>(id: string, ...keys: [K, ...K[]]) => readFields(id, keys),
    readMany: async <K extends keyof GroupChatFields>(ids: readonly string[], keys: readonly K[]) => {
      if (ids.length === 0) return [];
      const rows = await trpc.group.readMany.query({
        ids: [...ids],
        keys: [...keys],
      });
      return rows.map((row) => ({
        ...projectRow(groupChatFieldsBase(), row, keys),
        chaId: row.chaId,
      }));
    },
    update: (id, patch) => trpc.group.update.mutate({ id, patch }),
    delete: (id) => trpc.group.delete.mutate({ id }),
  };
  return group;
}

/**
 * Creates the `chat` domain backed by tRPC.
 * tRPC에 기반한 `chat` 도메인을 생성함.
 *
 * @param trpc - Typed storage tRPC client. 타입 지정 저장소 tRPC 클라이언트.
 * @returns The chat domain. 채팅 도메인.
 */
function createChatFolderDomain(trpc: StorageTrpcClient): ISqlStorage["chat"]["folder"] {
  return {
    list: (characterId) => trpc.chat.folder.list.query({ characterId }),
    create: (characterId, name, position) =>
      trpc.chat.folder.create.mutate({ characterId, name, position }),
    update: (characterId, folderId, patch) =>
      trpc.chat.folder.update.mutate({ characterId, folderId, patch }),
    delete: (characterId, folderId) => trpc.chat.folder.delete.mutate({ characterId, folderId }),
    move: (characterId, folderId, position) =>
      trpc.chat.folder.move.mutate({ characterId, folderId, position }),
  };
}

/**
 * Creates the `chat` domain backed by tRPC.
 * tRPC에 기반한 `chat` 도메인을 생성함.
 *
 * @param trpc - Typed storage tRPC client. 타입 지정 저장소 tRPC 클라이언트.
 * @returns The chat domain. 채팅 도메인.
 */
export function createChatDomain(trpc: StorageTrpcClient): ISqlStorage["chat"] {
  const readFields = async <K extends keyof ChatFields>(
    id: string,
    keys: readonly [K, ...K[]],
  ): Promise<Pick<ChatFields, K>> =>
    projectRow(
      chatFieldsBase(),
      await trpc.chat.read.query({ id, keys: [keys[0], ...keys.slice(1)] }),
      keys,
    );

  const chat: ISqlStorage["chat"] = {
    ref: (id) =>
      new Chat(
        id,
        <K extends keyof ChatFields>(...keys: [K, ...K[]]) => readFields(id, keys),
        (patch) => trpc.chat.update.mutate({ id, patch }),
      ),
    load: async (id) => chat.ref((await trpc.chat.load.query({ id })).id),
    read: <K extends keyof ChatFields>(id: string, ...keys: [K, ...K[]]) => readFields(id, keys),
    readMany: async <K extends keyof ChatFields>(ids: readonly string[], keys: readonly [K, ...K[]]) => {
      if (ids.length === 0) return [];
      const rows = await trpc.chat.readMany.query({
        ids: [...ids],
        keys: [keys[0], ...keys.slice(1)],
      });
      return rows.map((row) => ({
        ...projectRow(chatFieldsBase(), row, keys),
        id: row.id,
      }));
    },
    update: (id, patch) => trpc.chat.update.mutate({ id, patch }),
    count: (characterId) => trpc.chat.count.query({ characterId }),
    list: (characterId, options) => trpc.chat.list.query({ characterId, options }),
    createMany: (rows) => trpc.chat.createMany.mutate([...rows]),
    create: async (characterId, name, initial) =>
      chat.ref(
        (
          await trpc.chat.create.mutate({
            characterId,
            name,
            initial: typeof initial === "number" ? { position: initial } : initial,
          })
        ).id,
      ),
    delete: (id) => trpc.chat.delete.mutate({ id }),
    move: (id, position) => trpc.chat.move.mutate({ id, position }),
    listRecent: (limit, activeChatId) => trpc.chat.listRecent.query({ limit, activeChatId }),
    position: { max: (id) => trpc.chat.position.max.query({ id }) },
    folder: createChatFolderDomain(trpc),
  };
  return chat;
}

/**
 * Creates the `authorNote` domain backed by tRPC.
 * tRPC에 기반한 `authorNote` 도메인을 생성함.
 *
 * @param trpc - Typed storage tRPC client. 타입 지정 저장소 tRPC 클라이언트.
 * @returns The authorNote domain. 작성자 노트 도메인.
 */
export function createAuthorNoteDomain(trpc: StorageTrpcClient): ISqlStorage["authorNote"] {
  const authorNote: ISqlStorage["authorNote"] = {
    ref: (id) =>
      new AuthorNote(
        id,
        () => trpc.authorNote.read.query({ id }),
        (patch) => trpc.authorNote.update.mutate({ id, patch }),
      ),
    load: async (id) => {
      const res = await trpc.authorNote.load.query({ id });
      return authorNote.ref(res.id);
    },
    read: (id) => trpc.authorNote.read.query({ id }),
    update: (id, patch) => trpc.authorNote.update.mutate({ id, patch }),
    createMany: (rows) => trpc.authorNote.createMany.mutate([...rows]),
    create: async (name, initial) => {
      const res = await trpc.authorNote.create.mutate({
        name,
        initial: typeof initial === "string" ? { content: initial } : initial,
      });
      return authorNote.ref(res.id);
    },
    delete: (id) => trpc.authorNote.delete.mutate({ id }),
    count: () => trpc.authorNote.count.query(),
    list: async <K extends "name" | "updatedAt" = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ) => {
      const rows = await trpc.authorNote.list.query({ options, keys });
      return rows.map((row) => ({
        ...projectRow(authorNoteFieldsBase(), row, keys),
        id: row.id,
      }));
    },
    scriptWrite: {
      get: () => trpc.authorNote.scriptWrite.get.query(),
      set: (enabled) => trpc.authorNote.scriptWrite.set.mutate({ enabled }),
    },
  };
  return authorNote;
}

/**
 * Creates the `persona` domain backed by tRPC.
 * tRPC에 기반한 `persona` 도메인을 생성함.
 *
 * @param trpc - Typed storage tRPC client. 타입 지정 저장소 tRPC 클라이언트.
 * @returns The persona domain. 페르소나 도메인.
 */
export function createPersonaDomain(trpc: StorageTrpcClient): ISqlStorage["persona"] {
  const persona: ISqlStorage["persona"] = {
    ref: (id) =>
      new Persona(
        id,
        () => trpc.persona.read.query({ id }),
        (patch) => trpc.persona.update.mutate({ id, patch }),
      ),
    load: async (id) => {
      const res = await trpc.persona.load.query({ id });
      return persona.ref(res.id);
    },
    read: (id) => trpc.persona.read.query({ id }),
    update: (id, patch) => trpc.persona.update.mutate({ id, patch }),
    create: async (name, initial) => {
      const res = await trpc.persona.create.mutate({ name, initial });
      return persona.ref(res.id);
    },
    delete: (id) => trpc.persona.delete.mutate({ id }),
    count: () => trpc.persona.count.query(),
    list: async <K extends keyof PersonaFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ) => {
      const rows = await trpc.persona.list.query({ options, keys });
      return rows.map((row) => ({
        ...projectRow(personaFieldsBase(), row, keys),
        id: row.id,
        position: row.position,
      }));
    },
    move: (id, position) => trpc.persona.move.mutate({ id, position }),
    active: {
      get: async () => {
        const res = await trpc.persona.active.get.query();
        return res ? persona.ref(res.id) : null;
      },
      set: (id) => trpc.persona.active.set.mutate({ id }),
    },
  };
  return persona;
}

/**
 * Creates the `preset` domain backed by tRPC.
 * tRPC에 기반한 `preset` 도메인을 생성함.
 *
 * @param trpc - Typed storage tRPC client. 타입 지정 저장소 tRPC 클라이언트.
 * @returns The preset domain. 프리셋 도메인.
 */
export function createPresetDomain(trpc: StorageTrpcClient): ISqlStorage["preset"] {
  const readFields = async <K extends keyof PresetFields>(
    id: string,
    keys: readonly [K, ...K[]],
  ): Promise<Pick<PresetFields, K>> => {
    const row = await trpc.preset.read.query({
      id,
      keys: [keys[0], ...keys.slice(1)],
    });
    return projectRow(presetFieldsBase(), row, keys);
  };

  const preset: ISqlStorage["preset"] = {
    ref: (id) =>
      new Preset(
        id,
        <K extends keyof PresetFields>(...keys: [K, ...K[]]) => readFields(id, keys),
        (patch) => trpc.preset.update.mutate({ id, patch }),
      ),
    load: async (id) => {
      const res = await trpc.preset.load.query({ id });
      return preset.ref(res.id);
    },
    read: <K extends keyof PresetFields>(id: string, ...keys: [K, ...K[]]) => readFields(id, keys),
    update: (id, patch) => trpc.preset.update.mutate({ id, patch }),
    createMany: (rows) => trpc.preset.createMany.mutate([...rows]),
    create: async (name, initial) => {
      const res = await trpc.preset.create.mutate({ name, initial });
      return preset.ref(res.id);
    },
    delete: (id) => trpc.preset.delete.mutate({ id }),
    count: () => trpc.preset.count.query(),
    list: async <K extends keyof PresetFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ) => {
      const rows = await trpc.preset.list.query({ options, keys });
      return rows.map((row) => ({
        ...projectRow(presetFieldsBase(), row, keys),
        id: row.id,
        position: row.position,
      }));
    },
    move: (id, position) => trpc.preset.move.mutate({ id, position }),
    active: {
      get: async () => {
        const res = await trpc.preset.active.get.query();
        return res ? preset.ref(res.id) : null;
      },
      set: (id) => trpc.preset.active.set.mutate({ id }),
    },
  };
  return preset;
}

/**
 * Creates the `module` domain backed by tRPC.
 * tRPC에 기반한 `module` 도메인을 생성함.
 *
 * @param trpc - Typed storage tRPC client. 타입 지정 저장소 tRPC 클라이언트.
 * @returns The module domain. 모듈 도메인.
 */
export function createModuleDomain(trpc: StorageTrpcClient): ISqlStorage["module"] {
  const mod: ISqlStorage["module"] = {
    ref: (id) =>
      new Module(
        id,
        () => trpc.module.read.query({ id }),
        (patch) => trpc.module.update.mutate({ id, patch }),
      ),
    load: async (id) => {
      const res = await trpc.module.load.query({ id });
      return mod.ref(res.id);
    },
    read: (id) => trpc.module.read.query({ id }),
    readMany: (ids) =>
      ids.length === 0 ? Promise.resolve([]) : trpc.module.readMany.query({ ids: [...ids] }),
    update: (id, patch) => trpc.module.update.mutate({ id, patch }),
    createMany: (rows) => trpc.module.createMany.mutate([...rows]),
    create: async (name, initial) => {
      const res = await trpc.module.create.mutate({ name, initial });
      return mod.ref(res.id);
    },
    delete: (id) => trpc.module.delete.mutate({ id }),
    count: () => trpc.module.count.query(),
    list: async <K extends keyof ModuleFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ) => {
      const rows = await trpc.module.list.query({ options, keys });
      return rows.map((row) => ({
        ...projectRow(moduleFieldsBase(), row, keys),
        id: row.id,
        position: row.position,
      }));
    },
    move: (id, position) => trpc.module.move.mutate({ id, position }),
  };
  return mod;
}

/**
 * Creates the `setting` domain backed by tRPC.
 * tRPC에 기반한 `setting` 도메인을 생성함.
 *
 * @param trpc - Typed storage tRPC client. 타입 지정 저장소 tRPC 클라이언트.
 * @returns The setting domain. 설정 도메인.
 */
export function createSettingDomain(trpc: StorageTrpcClient): ISqlStorage["setting"] {
  return {
    get: async <K extends keyof SettingFields>(key: K): Promise<SettingFields[K] | undefined> => {
      const values: Partial<SettingFields> = await trpc.setting.getMany.query({ keys: [key] });
      return values[key];
    },
    set: async <K extends keyof SettingFields>(key: K, value: SettingFields[K]) => {
      const patch: Partial<SettingFields> = {};
      patch[key] = value;
      await trpc.setting.setMany.mutate(patch);
    },
    setMany: (patch) => trpc.setting.setMany.mutate(patch),
    delete: (key) => trpc.setting.delete.mutate({ key }),
    keys: () => trpc.setting.keys.query(),
    getMany: async <K extends keyof SettingFields>(
      keys: readonly K[],
    ): Promise<Partial<Pick<SettingFields, K>>> => {
      if (keys.length === 0) return {};
      const values: Partial<SettingFields> = await trpc.setting.getMany.query({ keys: [...keys] });
      return projectFields(values, keys);
    },
  };
}
