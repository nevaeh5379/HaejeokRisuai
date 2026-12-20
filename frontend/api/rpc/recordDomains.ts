import type {
  NodePostgresCharacterSearchResult,
} from "../../../shared/protocol/databaseApi.ts";
import {
  AuthorNote,
  type AuthorNoteFields,
  type AuthorNoteUpdate,
} from "../../../shared/protocol/domain/authorNote.ts";
import {
  Character,
  type CharacterFields,
  type CharacterUpdate,
} from "../../../shared/protocol/domain/character.ts";
import {
  Chat,
  type ChatFields,
  type ChatFolder,
  type ChatFolderUpdate,
  type ChatUpdate,
} from "../../../shared/protocol/domain/chat.ts";
import {
  GroupChat,
  type GroupChatFields,
  type GroupChatUpdate,
} from "../../../shared/protocol/domain/groupChat.ts";
import {
  Module,
  type ModuleFields,
  type ModuleUpdate,
} from "../../../shared/protocol/domain/module.ts";
import {
  Persona,
  type PersonaFields,
  type PersonaUpdate,
} from "../../../shared/protocol/domain/persona.ts";
import {
  Preset,
  type PresetFields,
  type PresetUpdate,
} from "../../../shared/protocol/domain/preset.ts";
import type { SettingFields } from "../../../shared/protocol/domain/setting.ts";
import type {
  RecentChat,
  SqlCharacterListItem,
  SqlChatListItem,
} from "../../../shared/storage/src/sqlStorageTypes.ts";
import type { ISqlStorage } from "../../../shared/storage/src/sqlStorageContracts.ts";
import type { RpcDomainContext } from "./domainContext.ts";

/**
 * Creates the `character` domain with batched field reads and write-through
 * handle references.
 * 필드 단위 배치 읽기와 write-through 핸들 참조를 갖춘 `character` 도메인을
 * 생성합니다.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트입니다.
 * @returns The character domain. 캐릭터 도메인입니다.
 */
export function createCharacterDomain(
  ctx: RpcDomainContext,
): ISqlStorage["character"] {
  const character: ISqlStorage["character"] = {
    count: (): Promise<number> => ctx.rpc("character", "count"),
    list: (options: {
      offset: number;
      limit: number;
    }): Promise<SqlCharacterListItem[]> =>
      ctx.rpc("character", "list", [options]),
    searchByTag: (
      tag: string,
      limit?: number,
    ): Promise<NodePostgresCharacterSearchResult[]> =>
      ctx.rpc("character", "searchByTag", [tag, limit]),
    searchByName: (
      name: string,
      limit?: number,
    ): Promise<NodePostgresCharacterSearchResult[]> =>
      ctx.rpc("character", "searchByName", [name, limit]),
    ref: (id: string): Character =>
      new Character(
        id,
        <K extends keyof CharacterFields>(
          ...keys: [K, ...K[]]
        ): Promise<Pick<CharacterFields, K>> => character.read(id, ...keys),
        (patch) => character.update(id, patch),
      ),
    load: async (id: string): Promise<Character> => {
      await ctx.rpc("character", "load", [id]);
      return character.ref(id);
    },
    create: async (name: string, chaId?: string): Promise<Character> => {
      const handle = await ctx.rpc<{ id: string }>("character", "create", [
        name,
        chaId,
      ]);
      return character.ref(handle.id);
    },
    read: <K extends keyof CharacterFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<CharacterFields, K>> =>
      ctx.readRecordFields<Pick<CharacterFields, K>>("character", id, keys),
    readMany: <K extends keyof CharacterFields>(
      ids: readonly string[],
      keys: readonly K[],
    ): Promise<Array<Pick<CharacterFields, K> & { chaId: string }>> =>
      ctx.rpc("character", "readMany", [ids, keys]),
    update: (id: string, patch: CharacterUpdate): Promise<void> =>
      ctx.rpc("character", "update", [id, patch]),
    position: {
      max: (): Promise<number> => ctx.rpc("character.position", "max"),
    },
  };
  return character;
}

/**
 * Creates the `group` domain with batched field reads and handle references.
 * 필드 단위 배치 읽기와 핸들 참조를 갖춘 `group` 도메인을 생성합니다.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트입니다.
 * @returns The group domain. 그룹 도메인입니다.
 */
export function createGroupDomain(
  ctx: RpcDomainContext,
): ISqlStorage["group"] {
  const group: ISqlStorage["group"] = {
    ref: (id: string): GroupChat =>
      new GroupChat(
        id,
        <K extends keyof GroupChatFields>(
          ...keys: [K, ...K[]]
        ): Promise<Pick<GroupChatFields, K>> => group.read(id, ...keys),
        (patch) => group.update(id, patch),
      ),
    load: async (id: string): Promise<GroupChat> => {
      await ctx.rpc("group", "load", [id]);
      return group.ref(id);
    },
    create: async (name: string, chaId?: string): Promise<GroupChat> => {
      const handle = await ctx.rpc<{ id: string }>("group", "create", [
        name,
        chaId,
      ]);
      return group.ref(handle.id);
    },
    read: <K extends keyof GroupChatFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<GroupChatFields, K>> =>
      ctx.readRecordFields<Pick<GroupChatFields, K>>("group", id, keys),
    readMany: <K extends keyof GroupChatFields>(
      ids: readonly string[],
      keys: readonly K[],
    ): Promise<Array<Pick<GroupChatFields, K> & { chaId: string }>> =>
      ctx.rpc("group", "readMany", [ids, keys]),
    update: (id: string, patch: GroupChatUpdate): Promise<void> =>
      ctx.rpc("group", "update", [id, patch]),
  };
  return group;
}

/**
 * Creates the `chat` domain with batched field reads, folders, and recent
 * listing.
 * 필드 단위 배치 읽기, 폴더, 최근 목록을 갖춘 `chat` 도메인을 생성합니다.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트입니다.
 * @returns The chat domain. 채팅 도메인입니다.
 */
export function createChatDomain(ctx: RpcDomainContext): ISqlStorage["chat"] {
  const chat: ISqlStorage["chat"] = {
    ref: (id: string): Chat =>
      new Chat(
        id,
        <K extends keyof ChatFields>(
          ...keys: [K, ...K[]]
        ): Promise<Pick<ChatFields, K>> => chat.read(id, ...keys),
        (patch) => chat.update(id, patch),
      ),
    load: async (id: string): Promise<Chat> => {
      await ctx.rpc("chat", "load", [id]);
      return chat.ref(id);
    },
    read: <K extends keyof ChatFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<ChatFields, K>> =>
      ctx.readRecordFields<Pick<ChatFields, K>>("chat", id, keys),
    readMany: <K extends keyof ChatFields>(
      ids: readonly string[],
      keys: readonly [K, ...K[]],
    ): Promise<Array<Pick<ChatFields, K> & { id: string }>> =>
      ctx.rpc("chat", "readMany", [ids, keys]),
    update: (id: string, patch: ChatUpdate): Promise<void> =>
      ctx.rpc("chat", "update", [id, patch]),
    count: (characterId: string): Promise<number> =>
      ctx.rpc("chat", "count", [characterId]),
    list: (
      characterId: string,
      options?: { offset?: number; limit?: number },
    ): Promise<SqlChatListItem[]> =>
      ctx.rpc("chat", "list", [characterId, options]),
    create: async (
      characterId: string,
      name: string,
      position?: number,
    ): Promise<Chat> => {
      const handle = await ctx.rpc<{ id: string }>("chat", "create", [
        characterId,
        name,
        position,
      ]);
      return chat.ref(handle.id);
    },
    delete: (id: string): Promise<void> => ctx.rpc("chat", "delete", [id]),
    move: (id: string, position: number): Promise<void> =>
      ctx.rpc("chat", "move", [id, position]),
    listRecent: (
      limit?: number,
      activeChatId?: string,
    ): Promise<RecentChat[]> =>
      ctx.rpc("chat", "listRecent", [limit, activeChatId]),
    position: createChatPositionDomain(ctx),
    folder: createChatFolderDomain(ctx),
  };
  return chat;
}

/**
 * Creates the chat position sub-domain (max position query).
 * 채팅 위치 하위 도메인(최대 위치 조회)을 생성합니다.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트입니다.
 * @returns The chat position domain. 채팅 위치 도메인입니다.
 */
function createChatPositionDomain(
  ctx: RpcDomainContext,
): ISqlStorage["chat"]["position"] {
  return {
    max: (id: string): Promise<number> =>
      ctx.rpc("chat.position", "max", [id]),
  };
}

/**
 * Creates the chat folder sub-domain (list, create, update, delete, move).
 * 채팅 폴더 하위 도메인(목록, 생성, 수정, 삭제, 이동)을 생성합니다.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트입니다.
 * @returns The chat folder domain. 채팅 폴더 도메인입니다.
 */
function createChatFolderDomain(
  ctx: RpcDomainContext,
): ISqlStorage["chat"]["folder"] {
  return {
    list: (characterId: string): Promise<ChatFolder[]> =>
      ctx.rpc("chat.folder", "list", [characterId]),
    create: (
      characterId: string,
      name: string,
      position?: number,
    ): Promise<ChatFolder> =>
      ctx.rpc("chat.folder", "create", [characterId, name, position]),
    update: (
      characterId: string,
      folderId: string,
      patch: ChatFolderUpdate,
    ): Promise<void> =>
      ctx.rpc("chat.folder", "update", [characterId, folderId, patch]),
    delete: (characterId: string, folderId: string): Promise<void> =>
      ctx.rpc("chat.folder", "delete", [characterId, folderId]),
    move: (
      characterId: string,
      folderId: string,
      position: number,
    ): Promise<void> =>
      ctx.rpc("chat.folder", "move", [characterId, folderId, position]),
  };
}

/**
 * Creates the `authorNote` domain with handle references and script-write
 * toggles.
 * 핸들 참조와 스크립트 쓰기 토글을 갖춘 `authorNote` 도메인을 생성합니다.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트입니다.
 * @returns The author note domain. 작가 노트 도메인입니다.
 */
export function createAuthorNoteDomain(
  ctx: RpcDomainContext,
): ISqlStorage["authorNote"] {
  const authorNote: ISqlStorage["authorNote"] = {
    ref: (id: string): AuthorNote =>
      new AuthorNote(
        id,
        () => authorNote.read(id),
        (patch) => authorNote.update(id, patch),
      ),
    load: async (id: string): Promise<AuthorNote> => {
      await ctx.rpc("authorNote", "load", [id]);
      return authorNote.ref(id);
    },
    read: (id: string): Promise<AuthorNoteFields> =>
      ctx.rpc("authorNote", "read", [id]),
    update: (id: string, patch: AuthorNoteUpdate): Promise<void> =>
      ctx.rpc("authorNote", "update", [id, patch]),
    create: async (name: string, content?: string): Promise<AuthorNote> => {
      const handle = await ctx.rpc<{ id: string }>("authorNote", "create", [
        name,
        content,
      ]);
      return authorNote.ref(handle.id);
    },
    delete: (id: string): Promise<void> =>
      ctx.rpc("authorNote", "delete", [id]),
    count: (): Promise<number> => ctx.rpc("authorNote", "count"),
    list: <K extends "name" | "updatedAt" = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<AuthorNoteFields, K> & { id: string }>> =>
      ctx.rpc("authorNote", "list", [options, ...keys]),
    scriptWrite: {
      get: (): Promise<boolean> =>
        ctx.rpc("authorNote.scriptWrite", "get"),
      set: (enabled: boolean): Promise<void> =>
        ctx.rpc("authorNote.scriptWrite", "set", [enabled]),
    },
  };
  return authorNote;
}

/**
 * Creates the `persona` domain with handle references and the active
 * persona pointer.
 * 핸들 참조와 활성 페르소나 포인터를 갖춘 `persona` 도메인을 생성합니다.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트입니다.
 * @returns The persona domain. 페르소나 도메인입니다.
 */
export function createPersonaDomain(
  ctx: RpcDomainContext,
): ISqlStorage["persona"] {
  const persona: ISqlStorage["persona"] = {
    ref: (id: string): Persona =>
      new Persona(
        id,
        () => persona.read(id),
        (patch) => persona.update(id, patch),
      ),
    load: async (id: string): Promise<Persona> => {
      await ctx.rpc("persona", "load", [id]);
      return persona.ref(id);
    },
    read: (id: string): Promise<PersonaFields> =>
      ctx.rpc("persona", "read", [id]),
    update: (id: string, patch: PersonaUpdate): Promise<void> =>
      ctx.rpc("persona", "update", [id, patch]),
    create: async (name: string): Promise<Persona> => {
      const handle = await ctx.rpc<{ id: string }>("persona", "create", [
        name,
      ]);
      return persona.ref(handle.id);
    },
    delete: (id: string): Promise<void> =>
      ctx.rpc("persona", "delete", [id]),
    count: (): Promise<number> => ctx.rpc("persona", "count"),
    list: <K extends keyof PersonaFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<
      Array<Pick<PersonaFields, K> & { id: string; position: number }>
    > => ctx.rpc("persona", "list", [options, ...keys]),
    move: (id: string, position: number): Promise<void> =>
      ctx.rpc("persona", "move", [id, position]),
    active: {
      get: async (): Promise<Persona | null> => {
        const handle = await ctx.rpc<{ id: string } | null>(
          "persona.active",
          "get",
        );
        return handle ? persona.ref(handle.id) : null;
      },
      set: (id: string): Promise<void> =>
        ctx.rpc("persona.active", "set", [id]),
    },
  };
  return persona;
}

/**
 * Creates the `preset` domain with batched field reads and the active
 * preset pointer.
 * 필드 단위 배치 읽기와 활성 프리셋 포인터를 갖춘 `preset` 도메인을
 * 생성합니다.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트입니다.
 * @returns The preset domain. 프리셋 도메인입니다.
 */
export function createPresetDomain(
  ctx: RpcDomainContext,
): ISqlStorage["preset"] {
  const preset: ISqlStorage["preset"] = {
    ref: (id: string): Preset =>
      new Preset(
        id,
        <K extends keyof PresetFields>(
          ...keys: [K, ...K[]]
        ): Promise<Pick<PresetFields, K>> => preset.read(id, ...keys),
        (patch) => preset.update(id, patch),
      ),
    load: async (id: string): Promise<Preset> => {
      await ctx.rpc("preset", "load", [id]);
      return preset.ref(id);
    },
    read: <K extends keyof PresetFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<PresetFields, K>> =>
      ctx.rpc("preset", "read", [id, ...keys]),
    update: (id: string, patch: PresetUpdate): Promise<void> =>
      ctx.rpc("preset", "update", [id, patch]),
    create: async (name: string): Promise<Preset> => {
      const handle = await ctx.rpc<{ id: string }>("preset", "create", [
        name,
      ]);
      return preset.ref(handle.id);
    },
    delete: (id: string): Promise<void> =>
      ctx.rpc("preset", "delete", [id]),
    count: (): Promise<number> => ctx.rpc("preset", "count"),
    list: <K extends keyof PresetFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<
      Array<Pick<PresetFields, K> & { id: string; position: number }>
    > => ctx.rpc("preset", "list", [options, ...keys]),
    move: (id: string, position: number): Promise<void> =>
      ctx.rpc("preset", "move", [id, position]),
    active: {
      get: async (): Promise<Preset | null> => {
        const handle = await ctx.rpc<{ id: string } | null>(
          "preset.active",
          "get",
        );
        return handle ? preset.ref(handle.id) : null;
      },
      set: (id: string): Promise<void> =>
        ctx.rpc("preset.active", "set", [id]),
    },
  };
  return preset;
}

/**
 * Creates the `module` domain with batched reads and handle references.
 * 배치 읽기와 핸들 참조를 갖춘 `module` 도메인을 생성합니다.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트입니다.
 * @returns The module domain. 모듈 도메인입니다.
 */
export function createModuleDomain(
  ctx: RpcDomainContext,
): ISqlStorage["module"] {
  const module: ISqlStorage["module"] = {
    ref: (id: string): Module =>
      new Module(
        id,
        () => module.read(id),
        (patch) => module.update(id, patch),
      ),
    load: async (id: string): Promise<Module> => {
      await ctx.rpc("module", "load", [id]);
      return module.ref(id);
    },
    read: (id: string): Promise<ModuleFields> =>
      ctx.rpc("module", "read", [id]),
    readMany: (ids: readonly string[]): Promise<ModuleFields[]> =>
      ctx.rpc("module", "readMany", [ids]),
    update: (id: string, patch: ModuleUpdate): Promise<void> =>
      ctx.rpc("module", "update", [id, patch]),
    create: async (name: string): Promise<Module> => {
      const handle = await ctx.rpc<{ id: string }>("module", "create", [
        name,
      ]);
      return module.ref(handle.id);
    },
    delete: (id: string): Promise<void> =>
      ctx.rpc("module", "delete", [id]),
    count: (): Promise<number> => ctx.rpc("module", "count"),
    list: <K extends keyof ModuleFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<
      Array<Pick<ModuleFields, K> & { id: string; position: number }>
    > => ctx.rpc("module", "list", [options, ...keys]),
    move: (id: string, position: number): Promise<void> =>
      ctx.rpc("module", "move", [id, position]),
  };
  return module;
}

/**
 * Creates the `setting` domain backed by the batched settings reader.
 * 일괄 설정 리더에 기반한 `setting` 도메인을 생성합니다.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트입니다.
 * @returns The setting domain. 설정 도메인입니다.
 */
export function createSettingDomain(
  ctx: RpcDomainContext,
): ISqlStorage["setting"] {
  return {
    get: async <K extends keyof SettingFields>(
      key: K,
    ): Promise<SettingFields[K] | undefined> => {
      const res = await ctx.readSettingsBatched([key]);
      return res[key];
    },
    set: async <K extends keyof SettingFields>(
      key: K,
      value: SettingFields[K],
    ): Promise<void> => {
      ctx.forgetSetting(key);
      await ctx.rpc("setting", "set", [key, value]);
    },
    delete: async <K extends keyof SettingFields>(key: K): Promise<void> => {
      ctx.forgetSetting(key);
      await ctx.rpc("setting", "delete", [key]);
    },
    keys: (): Promise<Array<keyof SettingFields>> =>
      ctx.rpc("setting", "keys"),
    getMany: <K extends keyof SettingFields>(
      keys: readonly K[],
    ): Promise<Partial<Pick<SettingFields, K>>> =>
      ctx.readSettingsBatched(keys),
  };
}
