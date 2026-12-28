import { z } from "zod";
import type { NodePostgresCharacterSearchResult } from "../../../shared/protocol/databaseApi.ts";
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
import {
  projectFields,
  withProperty,
} from "../../../drivers/common/fieldProjection.ts";
import {
  authorNoteFieldsBase,
  characterFieldsBase,
  chatFieldsBase,
  groupChatFieldsBase,
  moduleFieldsBase,
  personaFieldsBase,
  presetFieldsBase,
} from "../../../drivers/common/projectionBases.ts";
import { parseKnownSettingKeys } from "../../../drivers/common/settingKeys.ts";
import type { RpcDomainContext } from "./domainContext.ts";
import {
  authorNoteFieldsSchema,
  booleanSchema,
  characterListSchema,
  characterSearchListSchema,
  chatFolderListSchema,
  chatFolderSchema,
  chatListSchema,
  handleIdSchema,
  moduleFieldsListSchema,
  moduleFieldsSchema,
  nullableHandleIdSchema,
  numberSchema,
  parseShallowObjectList,
  personaFieldsSchema,
  projectRowsWithChaId,
  projectRowsWithId,
  projectRowsWithIdAndPosition,
  recentChatListSchema,
  stringArraySchema,
} from "./wireSchemas.ts";

const wireRecordSchema = z.looseObject({});

/**
 * Overlays requested wire fields onto a typed base object and projects `keys`.
 * 요청된 와이어 필드를 타입 기준 객체에 덮어쓰고 `keys`만 투영함.
 */
function projectRecordPayload<T extends object, K extends keyof T>(
  base: T,
  values: object,
  keys: readonly K[],
): Pick<T, K> {
  const allowed = new Set<string>(keys.map(String));
  let full = base;
  for (const [name, value] of Object.entries(values)) {
    if (allowed.has(name)) {
      full = withProperty(full, name, value);
    }
  }
  return projectFields(full, keys);
}

/**
 * Creates the `character` domain with batched field reads and write-through
 * handle references.
 * 필드 단위 배치 읽기와 write-through 핸들 참조를 갖춘 `character` 도메인을
 * 생성함.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트.
 * @returns The character domain. 캐릭터 도메인.
 */
export function createCharacterDomain(
  ctx: RpcDomainContext,
): ISqlStorage["character"] {
  const readFields = async <K extends keyof CharacterFields>(
    id: string,
    keys: readonly K[],
  ): Promise<Pick<CharacterFields, K>> =>
    projectRecordPayload(
      characterFieldsBase(),
      await ctx.rpc("character", "read", wireRecordSchema, [id, ...keys]),
      keys,
    );
  const character: ISqlStorage["character"] = {
    count: (): Promise<number> => ctx.rpc("character", "count", numberSchema),
    list: (options): Promise<SqlCharacterListItem[]> =>
      ctx.rpc("character", "list", characterListSchema, [options]),
    searchByTag: (tag, limit): Promise<NodePostgresCharacterSearchResult[]> =>
      ctx.rpc("character", "searchByTag", characterSearchListSchema, [tag, limit]),
    searchByName: (name, limit): Promise<NodePostgresCharacterSearchResult[]> =>
      ctx.rpc("character", "searchByName", characterSearchListSchema, [name, limit]),
    ref: (id: string): Character =>
      new Character(id, (...keys) => readFields(id, keys), (patch) => character.update(id, patch)),
    load: async (id: string): Promise<Character> => {
      await ctx.rpcVoid("character", "load", [id]);
      return character.ref(id);
    },
    create: async (name: string, chaId?: string): Promise<Character> =>
      character.ref((await ctx.rpc("character", "create", handleIdSchema, [name, chaId])).id),
    read: (id, ...keys) => readFields(id, keys),
    readMany: async <K extends keyof CharacterFields>(
      ids: readonly string[],
      keys: readonly K[],
    ): Promise<Array<Pick<CharacterFields, K> & { chaId: string }>> =>
      projectRowsWithChaId(
        parseShallowObjectList(await ctx.rpcRaw("character", "readMany", [ids, keys])),
        characterFieldsBase,
        keys,
      ),
    update: (id: string, patch: CharacterUpdate): Promise<void> =>
      ctx.rpcVoid("character", "update", [id, patch]),
    delete: (id: string): Promise<void> =>
      ctx.rpcVoid("character", "delete", [id]),
    position: {
      max: (): Promise<number> => ctx.rpc("character.position", "max", numberSchema),
    },
  };
  return character;
}

/**
 * Creates the `group` domain with batched field reads and handle references.
 * 필드 단위 배치 읽기와 핸들 참조를 갖춘 `group` 도메인을 생성함.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트.
 * @returns The group domain. 그룹 도메인.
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
      await ctx.rpcVoid("group", "load", [id]);
      return group.ref(id);
    },
    create: async (name: string, chaId?: string): Promise<GroupChat> => {
      const handle = await ctx.rpc("group", "create", handleIdSchema, [
        name,
        chaId,
      ]);
      return group.ref(handle.id);
    },
    read: async <K extends keyof GroupChatFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<GroupChatFields, K>> =>
      projectRecordPayload(
        groupChatFieldsBase(),
        await ctx.rpc("group", "read", wireRecordSchema, [id, ...keys]),
        keys,
      ),
    readMany: async <K extends keyof GroupChatFields>(
      ids: readonly string[],
      keys: readonly K[],
    ): Promise<Array<Pick<GroupChatFields, K> & { chaId: string }>> => {
      const raw = await ctx.rpcRaw("group", "readMany", [ids, keys]);
      return projectRowsWithChaId(
        parseShallowObjectList(raw),
        groupChatFieldsBase,
        keys,
      );
    },
    update: (id: string, patch: GroupChatUpdate): Promise<void> =>
      ctx.rpcVoid("group", "update", [id, patch]),
    delete: (id: string): Promise<void> =>
      ctx.rpcVoid("group", "delete", [id]),
  };
  return group;
}

/**
 * Creates the `chat` domain with batched field reads, folders, and recent
 * listing.
 * 필드 단위 배치 읽기, 폴더, 최근 목록을 갖춘 `chat` 도메인을 생성함.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트.
 * @returns The chat domain. 채팅 도메인.
 */
export function createChatDomain(ctx: RpcDomainContext): ISqlStorage["chat"] {
  const read = async <K extends keyof ChatFields>(
    id: string,
    ...keys: [K, ...K[]]
  ): Promise<Pick<ChatFields, K>> =>
    projectRecordPayload(
      chatFieldsBase(),
      await ctx.rpc("chat", "read", wireRecordSchema, [id, ...keys]),
      keys,
    );
  const chat: ISqlStorage["chat"] = {
    ref: (id: string): Chat =>
      new Chat(id, (...keys) => read(id, ...keys), (patch) => chat.update(id, patch)),
    load: async (id: string): Promise<Chat> => {
      await ctx.rpcVoid("chat", "load", [id]);
      return chat.ref(id);
    },
    read,
    readMany: async <K extends keyof ChatFields>(
      ids: readonly string[],
      keys: readonly [K, ...K[]],
    ): Promise<Array<Pick<ChatFields, K> & { id: string }>> =>
      projectRowsWithId(
        parseShallowObjectList(await ctx.rpcRaw("chat", "readMany", [ids, keys])),
        chatFieldsBase,
        keys,
      ),
    update: (id: string, patch: ChatUpdate): Promise<void> =>
      ctx.rpcVoid("chat", "update", [id, patch]),
    count: (characterId: string): Promise<number> =>
      ctx.rpc("chat", "count", numberSchema, [characterId]),
    list: (characterId, options): Promise<SqlChatListItem[]> =>
      ctx.rpc("chat", "list", chatListSchema, [characterId, options]),
    create: async (characterId, name, position): Promise<Chat> =>
      chat.ref((await ctx.rpc("chat", "create", handleIdSchema, [characterId, name, position])).id),
    delete: (id: string): Promise<void> => ctx.rpcVoid("chat", "delete", [id]),
    move: (id: string, position: number): Promise<void> =>
      ctx.rpcVoid("chat", "move", [id, position]),
    listRecent: (limit, activeChatId): Promise<RecentChat[]> =>
      ctx.rpc("chat", "listRecent", recentChatListSchema, [limit, activeChatId]),
    position: createChatPositionDomain(ctx),
    folder: createChatFolderDomain(ctx),
  };
  return chat;
}

/**
 * Creates the chat position sub-domain (max position query).
 * 채팅 위치 하위 도메인(최대 위치 조회)을 생성함.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트.
 * @returns The chat position domain. 채팅 위치 도메인.
 */
function createChatPositionDomain(
  ctx: RpcDomainContext,
): ISqlStorage["chat"]["position"] {
  return {
    max: (id: string): Promise<number> =>
      ctx.rpc("chat.position", "max", numberSchema, [id]),
  };
}

/**
 * Creates the chat folder sub-domain (list, create, update, delete, move).
 * 채팅 폴더 하위 도메인(목록, 생성, 수정, 삭제, 이동)을 생성함.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트.
 * @returns The chat folder domain. 채팅 폴더 도메인.
 */
function createChatFolderDomain(
  ctx: RpcDomainContext,
): ISqlStorage["chat"]["folder"] {
  return {
    list: (characterId: string): Promise<ChatFolder[]> =>
      ctx.rpc("chat.folder", "list", chatFolderListSchema, [characterId]),
    create: (
      characterId: string,
      name: string,
      position?: number,
    ): Promise<ChatFolder> =>
      ctx.rpc("chat.folder", "create", chatFolderSchema, [
        characterId,
        name,
        position,
      ]),
    update: (
      characterId: string,
      folderId: string,
      patch: ChatFolderUpdate,
    ): Promise<void> =>
      ctx.rpcVoid("chat.folder", "update", [characterId, folderId, patch]),
    delete: (characterId: string, folderId: string): Promise<void> =>
      ctx.rpcVoid("chat.folder", "delete", [characterId, folderId]),
    move: (
      characterId: string,
      folderId: string,
      position: number,
    ): Promise<void> =>
      ctx.rpcVoid("chat.folder", "move", [characterId, folderId, position]),
  };
}

/**
 * Creates the `authorNote` domain with handle references and script-write
 * toggles.
 * 핸들 참조와 스크립트 쓰기 토글을 갖춘 `authorNote` 도메인을 생성함.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트.
 * @returns The author note domain. 작가 노트 도메인.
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
      await ctx.rpcVoid("authorNote", "load", [id]);
      return authorNote.ref(id);
    },
    read: (id: string): Promise<AuthorNoteFields> =>
      ctx.rpc("authorNote", "read", authorNoteFieldsSchema, [id]),
    update: (id: string, patch: AuthorNoteUpdate): Promise<void> =>
      ctx.rpcVoid("authorNote", "update", [id, patch]),
    create: async (name: string, content?: string): Promise<AuthorNote> => {
      const handle = await ctx.rpc("authorNote", "create", handleIdSchema, [
        name,
        content,
      ]);
      return authorNote.ref(handle.id);
    },
    delete: (id: string): Promise<void> =>
      ctx.rpcVoid("authorNote", "delete", [id]),
    count: (): Promise<number> => ctx.rpc("authorNote", "count", numberSchema),
    list: async <K extends "name" | "updatedAt" = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<AuthorNoteFields, K> & { id: string }>> => {
      const raw = await ctx.rpcRaw("authorNote", "list", [options, ...keys]);
      return projectRowsWithId(
        parseShallowObjectList(raw),
        authorNoteFieldsBase,
        keys,
      );
    },
    scriptWrite: {
      get: (): Promise<boolean> =>
        ctx.rpc("authorNote.scriptWrite", "get", booleanSchema),
      set: (enabled: boolean): Promise<void> =>
        ctx.rpcVoid("authorNote.scriptWrite", "set", [enabled]),
    },
  };
  return authorNote;
}

/**
 * Creates the `persona` domain with handle references and the active
 * persona pointer.
 * 핸들 참조와 활성 페르소나 포인터를 갖춘 `persona` 도메인을 생성함.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트.
 * @returns The persona domain. 페르소나 도메인.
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
      await ctx.rpcVoid("persona", "load", [id]);
      return persona.ref(id);
    },
    read: (id: string): Promise<PersonaFields> =>
      ctx.rpc("persona", "read", personaFieldsSchema, [id]),
    update: (id: string, patch: PersonaUpdate): Promise<void> =>
      ctx.rpcVoid("persona", "update", [id, patch]),
    create: async (name: string): Promise<Persona> => {
      const handle = await ctx.rpc("persona", "create", handleIdSchema, [name]);
      return persona.ref(handle.id);
    },
    delete: (id: string): Promise<void> =>
      ctx.rpcVoid("persona", "delete", [id]),
    count: (): Promise<number> => ctx.rpc("persona", "count", numberSchema),
    list: async <K extends keyof PersonaFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<
      Array<Pick<PersonaFields, K> & { id: string; position: number }>
    > => {
      const raw = await ctx.rpcRaw("persona", "list", [options, ...keys]);
      return projectRowsWithIdAndPosition(
        parseShallowObjectList(raw),
        personaFieldsBase,
        keys,
      );
    },
    move: (id: string, position: number): Promise<void> =>
      ctx.rpcVoid("persona", "move", [id, position]),
    active: {
      get: async (): Promise<Persona | null> => {
        const handle = await ctx.rpc(
          "persona.active",
          "get",
          nullableHandleIdSchema,
        );
        return handle ? persona.ref(handle.id) : null;
      },
      set: (id: string): Promise<void> =>
        ctx.rpcVoid("persona.active", "set", [id]),
    },
  };
  return persona;
}

/**
 * Creates the `preset` domain with batched field reads and the active
 * preset pointer.
 * 필드 단위 배치 읽기와 활성 프리셋 포인터를 갖춘 `preset` 도메인을
 * 생성함.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트.
 * @returns The preset domain. 프리셋 도메인.
 */
export function createPresetDomain(
  ctx: RpcDomainContext,
): ISqlStorage["preset"] {
  const read = async <K extends keyof PresetFields>(
    id: string,
    ...keys: [K, ...K[]]
  ): Promise<Pick<PresetFields, K>> =>
    projectRecordPayload(
      presetFieldsBase(),
      await ctx.rpc("preset", "read", wireRecordSchema, [id, ...keys]),
      keys,
    );
  const preset: ISqlStorage["preset"] = {
    ref: (id: string): Preset =>
      new Preset(id, (...keys) => read(id, ...keys), (patch) => preset.update(id, patch)),
    load: async (id: string): Promise<Preset> => {
      await ctx.rpcVoid("preset", "load", [id]);
      return preset.ref(id);
    },
    read,
    update: (id: string, patch: PresetUpdate): Promise<void> =>
      ctx.rpcVoid("preset", "update", [id, patch]),
    create: async (name: string): Promise<Preset> =>
      preset.ref((await ctx.rpc("preset", "create", handleIdSchema, [name])).id),
    delete: (id: string): Promise<void> => ctx.rpcVoid("preset", "delete", [id]),
    count: (): Promise<number> => ctx.rpc("preset", "count", numberSchema),
    list: async <K extends keyof PresetFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<PresetFields, K> & { id: string; position: number }>> =>
      projectRowsWithIdAndPosition(
        parseShallowObjectList(await ctx.rpcRaw("preset", "list", [options, ...keys])),
        presetFieldsBase,
        keys,
      ),
    move: (id: string, position: number): Promise<void> =>
      ctx.rpcVoid("preset", "move", [id, position]),
    active: {
      get: async (): Promise<Preset | null> => {
        const handle = await ctx.rpc("preset.active", "get", nullableHandleIdSchema);
        return handle ? preset.ref(handle.id) : null;
      },
      set: (id: string): Promise<void> => ctx.rpcVoid("preset.active", "set", [id]),
    },
  };
  return preset;
}

/**
 * Creates the `module` domain with batched reads and handle references.
 * 배치 읽기와 핸들 참조를 갖춘 `module` 도메인을 생성함.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트.
 * @returns The module domain. 모듈 도메인.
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
      await ctx.rpcVoid("module", "load", [id]);
      return module.ref(id);
    },
    read: (id: string): Promise<ModuleFields> =>
      ctx.rpc("module", "read", moduleFieldsSchema, [id]),
    readMany: (ids: readonly string[]): Promise<ModuleFields[]> =>
      ctx.rpc("module", "readMany", moduleFieldsListSchema, [ids]),
    update: (id: string, patch: ModuleUpdate): Promise<void> =>
      ctx.rpcVoid("module", "update", [id, patch]),
    create: async (name: string): Promise<Module> => {
      const handle = await ctx.rpc("module", "create", handleIdSchema, [name]);
      return module.ref(handle.id);
    },
    delete: (id: string): Promise<void> =>
      ctx.rpcVoid("module", "delete", [id]),
    count: (): Promise<number> => ctx.rpc("module", "count", numberSchema),
    list: async <K extends keyof ModuleFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<
      Array<Pick<ModuleFields, K> & { id: string; position: number }>
    > => {
      const raw = await ctx.rpcRaw("module", "list", [options, ...keys]);
      return projectRowsWithIdAndPosition(
        parseShallowObjectList(raw),
        moduleFieldsBase,
        keys,
      );
    },
    move: (id: string, position: number): Promise<void> =>
      ctx.rpcVoid("module", "move", [id, position]),
  };
  return module;
}

/**
 * Creates the `setting` domain backed by the batched settings reader.
 * 일괄 설정 리더에 기반한 `setting` 도메인을 생성함.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트.
 * @returns The setting domain. 설정 도메인.
 */
export function createSettingDomain(
  ctx: RpcDomainContext,
): ISqlStorage["setting"] {
  const getMany = async <K extends keyof SettingFields>(
    keys: readonly K[],
  ): Promise<Partial<Pick<SettingFields, K>>> => {
    if (keys.length === 0) return {};
    const values = await ctx.rpc("setting", "getMany", wireRecordSchema, [keys]);
    const allowed = new Set<string>(keys.map(String));
    let projected: Partial<Pick<SettingFields, K>> = {};
    for (const [name, value] of Object.entries(values)) {
      if (allowed.has(name) && value !== undefined) {
        projected = withProperty(projected, name, value);
      }
    }
    return projected;
  };
  return {
    get: async <K extends keyof SettingFields>(
      key: K,
    ): Promise<SettingFields[K] | undefined> => {
      const res = await getMany([key]);
      return res[key];
    },
    set: async <K extends keyof SettingFields>(
      key: K,
      value: SettingFields[K],
    ): Promise<void> => {
      await ctx.rpcVoid("setting", "set", [key, value]);
    },
    delete: async <K extends keyof SettingFields>(key: K): Promise<void> => {
      await ctx.rpcVoid("setting", "delete", [key]);
    },
    keys: async (): Promise<Array<keyof SettingFields>> => {
      const keys = await ctx.rpc("setting", "keys", stringArraySchema);
      return parseKnownSettingKeys(keys);
    },
    getMany,
  };
}
