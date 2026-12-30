import { untrack } from "svelte";
import { findKeyValue } from "../util/util";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import {
  getSqlStorage,
  hasSqlStorage,
} from "src/ts/storage/sql/sqlStorageFactory";
import {
  storageVersion,
  trackSettingKeys,
} from "src/ts/storage/sql/storageEvents.svelte";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import type {
  ChatFields,
  ExactChatUpdate,
} from "@risuai/protocol/domain/chat.ts";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";

/** Explicit data required to resolve chat variables without global caches. */
export type ChatVarSnapshot = {
  character: Pick<CharacterFields, "defaultVariables">;
  chat: ChatVarChatFields;
  templateDefaultVariables?: string;
  globalChatVariables?: Record<string, string>;
};

/** Execution target optionally carrying an explicit chat variable snapshot. */
export type ChatVarTarget = ChatExecutionTarget & Partial<ChatVarSnapshot>;

type ChatVarChatFields = Pick<
  ChatFields,
  "scriptstate" | "GLGlobalVariables" | "useLocallySetGlobalVariables"
>;

type SyncSlot = "character" | "chat" | "preset" | "globals";

const GLOBAL_VAR_SETTING_KEYS = ["globalChatVariables"] as const;

/**
 * Checks whether two flat key-value objects have the exact same keys and values.
 * Used to avoid overwriting Svelte `$state` when the DB returns identical data.
 * 두 키-값 객체의 키와 값이 완전히 같은지 비교함.
 * DB에서 똑같은 데이터를 다시 읽었을 때 Svelte `$state`를 불필요하게 덮어쓰지 않기 위해 사용함.
 *
 * @param a - Existing object. 기존 객체.
 * @param b - Newly loaded object. 새로 불러온 객체.
 * @returns `true` if every key and value matches. 모든 키와 값이 같으면 `true`.
 */
function shallowRecordEqual<T extends object | undefined>(
  a: T,
  b: T,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (
      !Object.hasOwn(b, key) ||
      Object.getOwnPropertyDescriptor(a, key)?.value !==
        Object.getOwnPropertyDescriptor(b, key)?.value
    ) {
      return false;
    }
  }
  return true;
}

type ChatVarSqlStorage = Awaited<ReturnType<typeof getSqlStorage>>;

/**
 * Returns the id of the first preset in the list, if any.
 * 목록의 첫 번째 프리셋 ID를 반환하며, 없으면 undefined.
 *
 * @param sql - SQL storage. SQL 저장소.
 * @returns First preset id. 첫 번째 프리셋 ID.
 */
async function listFirstPresetId(
  sql: ChatVarSqlStorage,
): Promise<string | undefined> {
  const list = await sql.preset.list({ offset: 0, limit: 1 });
  if (list.length === 0) return undefined;
  return list[0].id;
}

/**
 * Handles all DB reads and writes for chat variables.
 * 채팅 변수에 필요한 DB 읽기/쓰기를 담당함.
 */
class SqlChatVarRepository {
  /**
   * Reads `defaultVariables` for a character or group chat ID.
   * 캐릭터 또는 그룹 채팅 ID의 `defaultVariables`를 읽음.
   *
   * @param chaId - Character or group chat ID. 캐릭터 또는 그룹 채팅 ID.
   * @returns Default variables string, or empty string if unavailable. 기본 변수 문자열이며 없으면 빈 문자열.
   */
  async readCharacterDefaultVariables(chaId: string): Promise<string> {
    if (!hasSqlStorage()) return "";
    const sql = await getSqlStorage();
    try {
      const fields = await sql.character.read(chaId, "defaultVariables");
      return fields.defaultVariables ?? "";
    } catch {
      try {
        const fields = await sql.group.read(chaId, "defaultVariables");
        return fields.defaultVariables ?? "";
      } catch {
        return "";
      }
    }
  }

  /**
   * Reads variable-related fields for a chat ID.
   * 채팅 ID의 변수 관련 필드를 읽음.
   *
   * @param chatId - Chat ID. 채팅 ID.
   * @returns Chat variable fields, or an empty object on failure. 채팅 변수 필드이며 실패 시 빈 객체.
   */
  async readChatVarFields(chatId: string): Promise<ChatVarChatFields> {
    if (!hasSqlStorage()) return {};
    try {
      const sql = await getSqlStorage();
      return await sql.chat.read(
        chatId,
        "scriptstate",
        "GLGlobalVariables",
        "useLocallySetGlobalVariables",
      );
    } catch {
      return {};
    }
  }

  /**
   * Reads `templateDefaultVariables` from the active preset.
   * 현재 활성 프리셋에서 `templateDefaultVariables`를 읽음.
   *
   * @returns Template default variables string, or empty string if unavailable. 템플릿 기본 변수 문자열이며 없으면 빈 문자열.
   */
  async readActivePresetDefaultVariables(): Promise<string> {
    if (!hasSqlStorage()) return "";
    try {
      const sql = await getSqlStorage();
      const active = await sql.preset.active.get();
      const targetId = active?.id ?? (await listFirstPresetId(sql));
      if (!targetId) return "";
      const fields = await sql.preset.read(
        targetId,
        "templateDefaultVariables",
      );
      return fields.templateDefaultVariables;
    } catch {
      return "";
    }
  }

  /**
   * Reads global chat variables from root settings.
   * 루트 설정에서 전역 채팅 변수를 읽음.
   *
   * @returns Global chat variables map. 전역 채팅 변수 맵.
   */
  async readGlobalChatVariables(): Promise<Record<string, string>> {
    if (!hasSqlStorage()) return {};
    try {
      const sql = await getSqlStorage();
      return (await sql.setting.get("globalChatVariables")) ?? {};
    } catch {
      return {};
    }
  }

  /**
   * Saves a partial chat update to the DB in the background.
   * 변경된 채팅 필드를 백그라운드에서 DB에 저장함.
   *
   * @param chatId - Chat ID to update. 저장할 채팅 ID.
   * @param patch - Fields to update. 업데이트할 필드.
   */
  persistChat<T extends ExactChatUpdate<T>>(
    chatId: string | null | undefined,
    patch: T,
  ): void {
    if (!chatId || !hasSqlStorage()) return;
    void (async () => {
      try {
        const sql = await getSqlStorage();
        await sql.chat.update(chatId, patch);
      } catch {
        // Ignore persistence errors from fire-and-forget variable writes.
      }
    })();
  }

  /**
   * Saves the global chat variables object to DB settings in the background.
   * 전역 채팅 변수 객체를 백그라운드에서 DB 설정에 저장함.
   *
   * @param globals - Global chat variables object. 전역 채팅 변수 객체.
   */
  persistGlobalChatVariables(globals: Record<string, string>): void {
    if (!hasSqlStorage()) return;
    void (async () => {
      try {
        const sql = await getSqlStorage();
        await sql.setting.set("globalChatVariables", globals);
      } catch {
        // Ignore persistence errors from fire-and-forget variable writes.
      }
    })();
  }

  /**
   * Reads `scriptstate` from the DB, updates one variable, and saves it back.
   * Used when `setChatVar` is called before the chat data is loaded in memory.
   * DB에서 `scriptstate`를 읽어 변수 하나를 바꾼 뒤 다시 저장함.
   * 채팅 데이터가 아직 메모리에 없을 때 `setChatVar`가 호출되면 사용함.
   *
   * @param chatId - Chat ID to update. 수정할 채팅 ID.
   * @param key - Variable name. 변수 이름.
   * @param value - New value. 새 값.
   */
  writeChatVarFallback(chatId: string, key: string, value: string): void {
    if (!hasSqlStorage()) return;
    void (async () => {
      try {
        const sql = await getSqlStorage();
        const fields = await sql.chat.read(chatId, "scriptstate");
        if (fields.scriptstate?.["$" + key] === value) return;
        const scriptstate = {
          ...(fields.scriptstate ?? {}),
          ["$" + key]: value,
        };
        await sql.chat.update(chatId, { scriptstate });
      } catch {
        // Ignore persistence errors from fire-and-forget variable writes.
      }
    })();
  }

  /**
   * Reads the chat and global settings from the DB, updates one global variable, and saves it back.
   * Used when `setGlobalChatVar` is called before the chat data is loaded in memory.
   * DB에서 채팅과 전역 설정을 읽어 전역 변수 하나를 바꾼 뒤 다시 저장함.
   * 채팅 데이터가 아직 메모리에 없을 때 `setGlobalChatVar`가 호출되면 사용함.
   *
   * @param chatId - Chat ID to check local-global mode on. 로컬 전역 변수 모드를 확인할 채팅 ID.
   * @param key - Variable name. 변수 이름.
   * @param value - New value. 새 값.
   */
  writeGlobalVarFallback(chatId: string, key: string, value: string): void {
    if (!hasSqlStorage()) return;
    void (async () => {
      try {
        const sql = await getSqlStorage();
        const [chatFields, currentGlobals] = await Promise.all([
          sql.chat.read(
            chatId,
            "useLocallySetGlobalVariables",
            "GLGlobalVariables",
          ),
          sql.setting.get("globalChatVariables"),
        ]);
        const localGlobals = { ...(chatFields.GLGlobalVariables ?? {}) };
        if (chatFields.useLocallySetGlobalVariables) {
          localGlobals[key] = value;
          await sql.chat.update(chatId, { GLGlobalVariables: localGlobals });
          return;
        }
        if (key in localGlobals) {
          delete localGlobals[key];
          await sql.chat.update(chatId, { GLGlobalVariables: localGlobals });
        }
        if ((currentGlobals ?? {})[key] === value) return;
        await sql.setting.set("globalChatVariables", {
          ...(currentGlobals ?? {}),
          [key]: value,
        });
      } catch {
        // Ignore persistence errors from fire-and-forget variable writes.
      }
    })();
  }

  /**
   * Deletes one chat-local global variable directly in the DB when chat data is not in memory.
   * 채팅 데이터가 메모리에 없을 때 채팅 로컬 전역 변수 하나를 DB에서 직접 삭제함.
   *
   * @param chatId - Chat ID to update. 수정할 채팅 ID.
   * @param key - Variable name to delete. 삭제할 변수 이름.
   */
  removeLocalGlobalVarFallback(chatId: string, key: string): void {
    if (!hasSqlStorage()) return;
    void (async () => {
      try {
        const sql = await getSqlStorage();
        const fields = await sql.chat.read(chatId, "GLGlobalVariables");
        if (!fields.GLGlobalVariables || !(key in fields.GLGlobalVariables)) {
          return;
        }
        const globals = { ...fields.GLGlobalVariables };
        delete globals[key];
        await sql.chat.update(chatId, { GLGlobalVariables: globals });
      } catch {
        // Ignore persistence errors from fire-and-forget variable writes.
      }
    })();
  }
}

/**
 * Keeps only the variable fields of the currently open character, chat, preset,
 * and global settings in Svelte 5 `$state`, and auto-refreshes them when the DB changes.
 * 현재 열려 있는 캐릭터·채팅·프리셋·전역 설정의 변수 필드만 Svelte 5 `$state`에
 * 담아 두고, DB가 바뀔 때마다 자동으로 다시 불러옴.
 */
class ActiveChatVarStore {
  private characterId = $state<string | null>(null);
  private defaultVariables = $state("");
  private chatId = $state<string | null>(null);
  private scriptstate = $state<ChatFields["scriptstate"]>(undefined);
  private glGlobalVariables =
    $state<ChatFields["GLGlobalVariables"]>(undefined);
  private useLocallySetGlobalVariables =
    $state<ChatFields["useLocallySetGlobalVariables"]>(undefined);
  private templateDefaultVariables = $state("");
  private globalChatVariables = $state<Record<string, string>>({});

  private readonly reqIds: Record<SyncSlot, number> = {
    character: 0,
    chat: 0,
    preset: 0,
    globals: 0,
  };
  private presetLoaded = false;
  private globalsLoaded = false;

  constructor(private readonly repo: SqlChatVarRepository) {
    this.startSync();
  }

  private startSync(): void {
    $effect.root(() => {
      $effect(() => {
        const chaId = activeSelection.chaId;
        void storageVersion.character;
        void this.refreshCharacter(chaId);
      });

      $effect(() => {
        const chatId = activeSelection.chatId;
        void storageVersion.chat;
        void this.refreshChat(chatId);
      });

      $effect(() => {
        void activeSelection.chaId;
        void activeSelection.chatId;
        void storageVersion.preset;
        void this.refreshPreset();
      });

      $effect(() => {
        void activeSelection.chaId;
        void activeSelection.chatId;
        trackSettingKeys(GLOBAL_VAR_SETTING_KEYS);
        void this.refreshGlobals();
      });
    });
  }

  private async runSlot<T>(
    slot: SyncSlot,
    load: () => Promise<T>,
    apply: (value: T) => void,
  ): Promise<void> {
    const reqId = ++this.reqIds[slot];
    try {
      const value = await load();
      if (reqId === this.reqIds[slot]) apply(value);
    } catch {
      // Ignore transient read failures while switching selection.
    }
  }

  private async refreshCharacter(chaId: string | null): Promise<void> {
    if (!chaId) {
      this.reqIds.character += 1;
      if (this.characterId !== null) this.characterId = null;
      if (this.defaultVariables !== "") this.defaultVariables = "";
      return;
    }
    if (!hasSqlStorage()) return;
    await this.runSlot(
      "character",
      () => this.repo.readCharacterDefaultVariables(chaId),
      (defaultVariables) => {
        if (this.characterId !== chaId) this.characterId = chaId;
        if (this.defaultVariables !== defaultVariables) {
          this.defaultVariables = defaultVariables;
        }
      },
    );
  }

  private async refreshChat(chatId: string | null): Promise<void> {
    if (!chatId) {
      this.reqIds.chat += 1;
      if (this.chatId !== null) this.chatId = null;
      if (this.scriptstate !== undefined) this.scriptstate = undefined;
      if (this.glGlobalVariables !== undefined) {
        this.glGlobalVariables = undefined;
      }
      if (this.useLocallySetGlobalVariables !== undefined) {
        this.useLocallySetGlobalVariables = undefined;
      }
      return;
    }
    if (!hasSqlStorage()) return;
    await this.runSlot(
      "chat",
      () => this.repo.readChatVarFields(chatId),
      (fields) => {
        if (this.chatId !== chatId) this.chatId = chatId;
        if (!shallowRecordEqual(this.scriptstate, fields.scriptstate)) {
          this.scriptstate = fields.scriptstate;
        }
        if (
          !shallowRecordEqual(this.glGlobalVariables, fields.GLGlobalVariables)
        ) {
          this.glGlobalVariables = fields.GLGlobalVariables;
        }
        if (
          this.useLocallySetGlobalVariables !==
          fields.useLocallySetGlobalVariables
        ) {
          this.useLocallySetGlobalVariables =
            fields.useLocallySetGlobalVariables;
        }
      },
    );
  }

  private async refreshPreset(): Promise<void> {
    if (!hasSqlStorage()) return;
    await this.runSlot(
      "preset",
      () => this.repo.readActivePresetDefaultVariables(),
      (templateDefaultVariables) => {
        this.presetLoaded = true;
        if (this.templateDefaultVariables !== templateDefaultVariables) {
          this.templateDefaultVariables = templateDefaultVariables;
        }
      },
    );
  }

  private async refreshGlobals(): Promise<void> {
    if (!hasSqlStorage()) return;
    await this.runSlot(
      "globals",
      () => this.repo.readGlobalChatVariables(),
      (globals) => {
        this.globalsLoaded = true;
        if (!shallowRecordEqual(this.globalChatVariables, globals)) {
          this.globalChatVariables = globals;
        }
      },
    );
  }

  /**
   * Immediately reloads all variable fields for the currently open chat from the DB.
   * 현재 열려 있는 채팅의 모든 변수 필드를 DB에서 즉시 다시 불러옴.
   */
  async sync(): Promise<void> {
    if (!hasSqlStorage()) return;
    await Promise.all([
      this.refreshCharacter(activeSelection.chaId),
      this.refreshChat(activeSelection.chatId),
      this.refreshPreset(),
      this.refreshGlobals(),
    ]);
  }

  /**
   * Checks whether `target` points to the currently open character and chat.
   * `target`이 현재 열려 있는 캐릭터와 채팅을 가리키는지 확인함.
   *
   * @param target - Optional target to check. 확인할 대상.
   * @returns `true` if omitted or matching the currently open chat. 생략되었거나 현재 열린 채팅과 같으면 `true`.
   */
  isActive(target?: ChatVarTarget): boolean {
    return (
      !target ||
      (target.characterId === activeSelection.chaId &&
        target.chatId === activeSelection.chatId)
    );
  }

  /**
   * Reads cached values for the open chat without making Svelte re-run effects when they change.
   * Svelte `$effect`가 이 값을 구독하지 않도록(`untrack`) 현재 열린 채팅의 캐시 값만 살짝 읽어옴.
   *
   * @param target - Target to match against the open chat. 현재 열린 채팅과 대조할 대상.
   * @returns Cached variable fields that are already loaded. 이미 로드되어 있는 캐시 변수 필드.
   */
  peekUntracked(target: ChatVarTarget): Partial<ChatVarSnapshot> {
    return untrack(() => {
      if (!this.isActive(target)) return {};
      return {
        character:
          target.characterId && this.characterId === target.characterId
            ? { defaultVariables: this.defaultVariables }
            : undefined,
        chat:
          target.chatId && this.chatId === target.chatId
            ? {
                scriptstate: this.scriptstate,
                GLGlobalVariables: this.glGlobalVariables,
                useLocallySetGlobalVariables: this.useLocallySetGlobalVariables,
              }
            : undefined,
        templateDefaultVariables: this.presetLoaded
          ? this.templateDefaultVariables
          : undefined,
        globalChatVariables: this.globalsLoaded
          ? this.globalChatVariables
          : undefined,
      };
    });
  }

  /**
   * Builds the character snapshot, preferring an explicit target field.
   * 명시적 대상 필드를 우선하는 캐릭터 스냅샷을 만듦.
   *
   * @param target - Optional target. 선택적 대상.
   * @param targetCharId - Resolved character id. 확정된 캐릭터 ID.
   * @returns Character snapshot. 캐릭터 스냅샷.
   */
  private snapshotCharacter(
    target: ChatVarTarget | undefined,
    targetCharId: string | null | undefined,
  ): Pick<CharacterFields, "defaultVariables"> {
    if (target?.character) return target.character;
    const useCache = !!targetCharId && this.characterId === targetCharId;
    return { defaultVariables: useCache ? this.defaultVariables : "" };
  }

  /**
   * Builds the chat snapshot, preferring an explicit target field.
   * 명시적 대상 필드를 우선하는 채팅 스냅샷을 만듦.
   *
   * @param target - Optional target. 선택적 대상.
   * @param targetChatId - Resolved chat id. 확정된 채팅 ID.
   * @returns Chat snapshot. 채팅 스냅샷.
   */
  private snapshotChat(
    target: ChatVarTarget | undefined,
    targetChatId: string | null | undefined,
  ): ChatVarChatFields {
    if (target?.chat) return target.chat;
    if (!targetChatId || this.chatId !== targetChatId) return {};
    return {
      scriptstate: this.scriptstate,
      GLGlobalVariables: this.glGlobalVariables,
      useLocallySetGlobalVariables: this.useLocallySetGlobalVariables,
    };
  }

  /**
   * Checks whether any identifier is defined.
   * 식별자 중 하나라도 정의되어 있는지 확인함.
   *
   * @param values - Candidate identifiers. 후보 식별자들.
   * @returns `true` when at least one is defined. 하나 이상 정의되어 있으면 `true`.
   */
  private hasAnyIdentifier(...values: (string | null | undefined)[]): boolean {
    return values.some((value) => value !== undefined && value !== null);
  }

  /**
   * Checks whether the target has any snapshot source to resolve from.
   * 대상에 스냅샷 소스가 있는지 확인함.
   *
   * @param target - Optional target. 선택적 대상.
   * @returns `true` when a source exists. 소스가 있으면 `true`.
   */
  private hasSnapshotSource(target?: ChatVarTarget): boolean {
    if (target?.character || target?.chat) return true;
    return this.hasAnyIdentifier(
      target?.characterId,
      activeSelection.chaId,
      target?.chatId,
      activeSelection.chatId,
    );
  }

  /**
   * Builds the final snapshot object from target and cached fields.
   * 대상과 캐시 필드로 최종 스냅샷 객체를 만듦.
   *
   * @param target - Optional target. 선택적 대상.
   * @returns Complete snapshot. 완성된 스냅샷.
   */
  private buildSnapshot(target?: ChatVarTarget): ChatVarSnapshot {
    return {
      character: this.snapshotCharacter(
        target,
        target?.characterId ?? activeSelection.chaId,
      ),
      chat: this.snapshotChat(target, target?.chatId ?? activeSelection.chatId),
      templateDefaultVariables:
        target?.templateDefaultVariables ?? this.templateDefaultVariables,
      globalChatVariables:
        target?.globalChatVariables ?? this.globalChatVariables,
    };
  }

  /**
   * Builds a variable snapshot for the currently open chat, preferring any fields already on `target`.
   * 현재 열려 있는 채팅의 변수 스냅샷을 만듦. `target`에 이미 들어 있는 필드가 있으면 그 값을 우선 씀.
   *
   * @param target - Optional target. 선택적 대상.
   * @returns Variable snapshot, or `null` if no chat is open or `target` is a different chat. 변수 스냅샷이며 열린 채팅이 없거나 다른 채팅이면 `null`.
   */
  resolveActiveSnapshot(target?: ChatVarTarget): ChatVarSnapshot | null {
    if (!this.isActive(target)) return null;
    if (!this.hasSnapshotSource(target)) return null;
    return this.buildSnapshot(target);
  }

  /** Active preset's `templateDefaultVariables`. 현재 활성 프리셋의 `templateDefaultVariables`. */
  get currentTemplateDefaultVariables(): string {
    return this.templateDefaultVariables;
  }

  /** Global chat variables from settings. 설정에 저장된 전역 채팅 변수. */
  get currentGlobalChatVariables(): Record<string, string> {
    return this.globalChatVariables;
  }

  /**
   * Updates the cached `scriptstate` immediately if `chatId` is the currently open chat.
   * `chatId`가 현재 열린 채팅이면 캐시된 `scriptstate`를 즉시 갱신함.
   *
   * @param chatId - Updated chat ID. 변경된 채팅 ID.
   * @param scriptstate - New `scriptstate` object. 새 `scriptstate` 객체.
   */
  mirrorScriptstate(
    chatId: string | null | undefined,
    scriptstate: ChatFields["scriptstate"],
  ): void {
    if (chatId && chatId === this.chatId) {
      this.scriptstate = scriptstate;
    }
  }

  /**
   * Updates the cached `GLGlobalVariables` immediately if `chatId` is the currently open chat.
   * `chatId`가 현재 열린 채팅이면 캐시된 `GLGlobalVariables`를 즉시 갱신함.
   *
   * @param chatId - Updated chat ID. 변경된 채팅 ID.
   * @param globals - New chat-local global variables object. 새 채팅 로컬 전역 변수 객체.
   */
  mirrorLocalGlobals(
    chatId: string | null | undefined,
    globals: ChatFields["GLGlobalVariables"],
  ): void {
    if (chatId && chatId === this.chatId) {
      this.glGlobalVariables = globals;
    }
  }

  /**
   * Updates the cached global chat variables immediately.
   * 캐시된 전역 채팅 변수를 즉시 갱신함.
   *
   * @param globals - New global chat variables object. 새 전역 채팅 변수 객체.
   */
  mirrorGlobalVars(globals: Record<string, string>): void {
    this.globalChatVariables = globals;
  }
}

type MissingLoads = {
  defaultVars?: string;
  chat?: ChatVarChatFields;
  template?: string;
  globals?: Record<string, string>;
};

/**
 * Returns the first defined value among the candidates.
 * 후보 중 첫 번째로 정의된 값을 반환함.
 *
 * @param values - Candidate values. 후보 값들.
 * @returns First defined value or `undefined`. 첫 번째 정의된 값 또는 `undefined`.
 */
function firstDefined<T>(...values: (T | undefined)[]): T | undefined {
  return values.find((value) => value !== undefined);
}

/**
 * Reads `key` from `record` when the record owns the key.
 * 레코드가 키를 소유할 때 레코드에서 `key`를 읽음.
 *
 * @param record - Record to read. 읽을 레코드.
 * @param key - Key to read. 읽을 키.
 * @returns Own value or `undefined`. 소유한 값 또는 `undefined`.
 */
function firstOwnValue(
  record: Record<string, string> | undefined,
  key: string,
): string | undefined {
  if (!record || !Object.hasOwn(record, key)) return undefined;
  return record[key];
}

/**
 * Main entry point for reading, writing, and preloading chat and global variables.
 * 채팅 변수와 전역 변수를 읽고, 쓰고, 미리 불러오는 핵심 서비스.
 */
class ChatVarService {
  constructor(
    private readonly repo: SqlChatVarRepository,
    private readonly store: ActiveChatVarStore,
  ) {}

  private resolveTarget(target?: ChatVarTarget): ChatVarSnapshot | null {
    if (target?.character && target.chat) {
      return {
        character: target.character,
        chat: target.chat,
        templateDefaultVariables:
          target.templateDefaultVariables ??
          this.store.currentTemplateDefaultVariables,
        globalChatVariables:
          target.globalChatVariables ?? this.store.currentGlobalChatVariables,
      };
    }
    return this.store.resolveActiveSnapshot(target);
  }

  /**
   * Picks the first available variable fields from existing, target, and cache.
   * 기존 값, 대상, 캐시 순으로 변수 필드를 고름.
   *
   * @param target - Chat target. 채팅 대상.
   * @param existing - Already-loaded fields. 이미 불러온 필드들.
   * @param cached - Untracked cache peek. 추적되지 않은 캐시 조회 결과.
   * @returns First available fields for each slot. 각 슬롯별로 사용 가능한 첫 값들.
   */
  private pickInitialFields(
    target: ChatVarTarget,
    existing: Partial<ChatVarSnapshot> | undefined,
    cached: Partial<ChatVarSnapshot>,
  ): Partial<ChatVarSnapshot> {
    return {
      character: firstDefined(
        existing?.character,
        target.character,
        cached.character,
      ),
      chat: firstDefined(existing?.chat, target.chat, cached.chat),
      templateDefaultVariables: firstDefined(
        existing?.templateDefaultVariables,
        target.templateDefaultVariables,
        cached.templateDefaultVariables,
      ),
      globalChatVariables: firstDefined(
        existing?.globalChatVariables,
        target.globalChatVariables,
        cached.globalChatVariables,
      ),
    };
  }

  /**
   * Loads default variables for the target character when an id is present.
   * 대상 캐릭터 ID가 있으면 기본 변수를 불러옴.
   *
   * @param target - Chat target. 채팅 대상.
   * @returns Default variables string. 기본 변수 문자열.
   */
  private async loadDefaultVarsForTarget(
    target: ChatVarTarget,
  ): Promise<string> {
    if (!target.characterId) return "";
    return this.repo.readCharacterDefaultVariables(target.characterId);
  }

  /**
   * Loads chat variable fields for the target chat when an id is present.
   * 대상 채팅 ID가 있으면 채팅 변수 필드를 불러옴.
   *
   * @param target - Chat target. 채팅 대상.
   * @returns Chat variable fields. 채팅 변수 필드들.
   */
  private async loadChatFieldsForTarget(
    target: ChatVarTarget,
  ): Promise<ChatVarChatFields> {
    if (!target.chatId) return {};
    return this.repo.readChatVarFields(target.chatId);
  }

  /**
   * Loads only the variable slots that are still missing.
   * 아직 없는 변수 슬롯만 불러옴.
   *
   * @param target - Chat target. 채팅 대상.
   * @param initial - Initially picked fields. 처음 고른 필드들.
   * @returns Loaded values for the missing slots. 없는 슬롯들의 불러온 값.
   */
  private async loadMissingFromSql(
    target: ChatVarTarget,
    initial: Partial<ChatVarSnapshot>,
  ): Promise<MissingLoads> {
    const [loadedDefaultVars, loadedChat, loadedTemplateDefaults, loadedGlobals] =
      await Promise.all([
        initial.character
          ? Promise.resolve(undefined)
          : this.loadDefaultVarsForTarget(target),
        initial.chat
          ? Promise.resolve(undefined)
          : this.loadChatFieldsForTarget(target),
        initial.templateDefaultVariables !== undefined
          ? Promise.resolve(undefined)
          : this.repo.readActivePresetDefaultVariables(),
        initial.globalChatVariables !== undefined
          ? Promise.resolve(undefined)
          : this.repo.readGlobalChatVariables(),
      ]);

    return {
      defaultVars: loadedDefaultVars,
      chat: loadedChat,
      template: loadedTemplateDefaults,
      globals: loadedGlobals,
    };
  }

  /**
   * Composes final variable fields from picked and loaded values.
   * 고른 값과 불러온 값으로 최종 변수 필드를 완성함.
   *
   * @param initial - Initially picked fields. 처음 고른 필드들.
   * @param loaded - Values loaded from the DB. DB에서 불러온 값들.
   * @returns Complete variable fields. 완성된 변수 필드들.
   */
  private composeFields(
    initial: Partial<ChatVarSnapshot>,
    loaded: MissingLoads,
  ): Required<Pick<ChatVarSnapshot, "character" | "chat" | "templateDefaultVariables" | "globalChatVariables">> {
    return {
      character: initial.character ?? { defaultVariables: loaded.defaultVars ?? "" },
      chat: initial.chat ?? loaded.chat ?? {},
      templateDefaultVariables:
        initial.templateDefaultVariables ?? loaded.template ?? "",
      globalChatVariables: initial.globalChatVariables ?? loaded.globals ?? {},
    };
  }

  /**
   * Immediately reloads the currently open chat's variable cache from the DB.
   * 현재 열린 채팅의 변수 캐시를 DB에서 즉시 다시 불러옴.
   */
  syncActive(): Promise<void> {
    return this.store.sync();
  }

  /**
   * Returns a copy of `target` with all variable data filled in (default variables,
   * chat script state, preset defaults, and global variables).
   * Only fetches values from the DB if they were not already passed in or cached,
   * and does not touch Svelte `$state` so calling this never triggers UI re-renders.
   *
   * `target`에 변수 계산에 필요한 값(기본 변수, 채팅 변수 상태, 프리셋 기본 변수,
   * 전역 변수)을 모두 채워 새 객체로 돌려줌.
   * 이미 넘겨받았거나 캐시에 있는 값은 그대로 쓰고 없는 값만 DB에서 읽으며,
   * Svelte `$state`를 건드리지 않아 이 함수를 불러도 화면이 다시 그려지지 않음.
   *
   * @param target - Chat target to fill variable data into. 변수 데이터를 채워 넣을 채팅 대상.
   * @param existing - Already-loaded fields to reuse instead of querying the DB. DB를 다시 읽지 않고 재사용할 기존 값.
   * @returns New target object containing all variable data. 변수 데이터가 모두 채워진 새 대상 객체.
   */
  async loadTarget(
    target: ChatVarTarget,
    existing?: Partial<ChatVarSnapshot>,
  ): Promise<ChatVarTarget> {
    const cached = this.store.peekUntracked(target);
    const initial = this.pickInitialFields(target, existing, cached);

    const needsSql =
      initial.character === undefined ||
      initial.chat === undefined ||
      initial.templateDefaultVariables === undefined ||
      initial.globalChatVariables === undefined;

    const loaded =
      needsSql && hasSqlStorage()
        ? await this.loadMissingFromSql(target, initial)
        : {};

    return { ...target, ...this.composeFields(initial, loaded) };
  }

  /**
   * Reads a chat variable in this order: chat `scriptstate` → character/group
   * `defaultVariables` → active preset `templateDefaultVariables` → `"null"`.
   * 채팅 `scriptstate` → 캐릭터/그룹 `defaultVariables` → 활성 프리셋 `templateDefaultVariables` → `"null"`
   * 순서로 채팅 변수 값을 찾아 반환함.
   *
   * @param key - Variable name. 변수 이름.
   * @param target - Optional chat target. 선택적 채팅 대상.
   * @returns Variable value as a string, or `"null"` if not found. 문자열 값, 없으면 `"null"`.
   */
  get(key: string, target?: ChatVarTarget): string {
    const resolved = this.resolveTarget(target);
    if (!resolved) return "null";

    const state = resolved.chat.scriptstate?.["$" + key];
    if (state === undefined || state === null) {
      const fromCharacter = findKeyValue(
        resolved.character.defaultVariables ?? "",
        key,
      );
      if (fromCharacter !== undefined) return fromCharacter;
      const fromTemplate = findKeyValue(
        resolved.templateDefaultVariables ?? "",
        key,
      );
      return fromTemplate ?? "null";
    }
    return state.toString();
  }

  /**
   * Updates a chat variable in memory right away and saves it to the DB in the background.
   * 채팅 변수를 메모리에 바로 반영하고 백그라운드에서 DB에 저장함.
   *
   * @param key - Variable name. 변수 이름.
   * @param value - New value. 새 값.
   * @param target - Optional chat target. 선택적 채팅 대상.
   * @returns `true` if changed or queued to save. 값이 바뀌었거나 저장이 예약되면 `true`.
   */
  set(key: string, value: string, target?: ChatVarTarget): boolean {
    const resolved = this.resolveTarget(target);
    const chatId = target?.chatId ?? activeSelection.chatId;
    if (!resolved) {
      if (!this.store.isActive(target) || !chatId || !hasSqlStorage()) {
        return false;
      }
      this.repo.writeChatVarFallback(chatId, key, value);
      return true;
    }

    const scriptstate = { ...(resolved.chat.scriptstate ?? {}) };
    const stateKey = "$" + key;
    if (scriptstate[stateKey] === value) return false;

    scriptstate[stateKey] = value;
    resolved.chat.scriptstate = scriptstate;
    this.store.mirrorScriptstate(chatId, scriptstate);
    this.repo.persistChat(chatId, { scriptstate });
    return true;
  }

  /**
   * Reads a chat-local global variable (`GLGlobalVariables`).
   * 채팅 로컬 전역 변수(`GLGlobalVariables`)를 읽음.
   *
   * @param key - Variable key. 변수 키.
   * @param target - Optional execution target. 선택적 실행 대상.
   * @returns Local global variable value or `undefined`. 로컬 전역 변수 값 또는 `undefined`.
   */
  getLocalGlobal(key: string, target?: ChatVarTarget): string | undefined {
    return this.resolveTarget(target)?.chat.GLGlobalVariables?.[key];
  }

  /**
   * Sets a chat-local global variable (`GLGlobalVariables`) and saves it to the DB.
   * 채팅 로컬 전역 변수(`GLGlobalVariables`)를 설정하고 DB에 저장함.
   *
   * @param key - Variable name. 변수 이름.
   * @param value - New value. 새 값.
   * @param target - Optional chat target. 선택적 채팅 대상.
   * @returns `true` if changed. 값이 바뀌었으면 `true`.
   */
  setLocalGlobal(key: string, value: string, target?: ChatVarTarget): boolean {
    const chat = this.resolveTarget(target)?.chat;
    if (!chat) return false;

    const globals = { ...(chat.GLGlobalVariables ?? {}) };
    if (globals[key] === value) return false;

    globals[key] = value;
    chat.GLGlobalVariables = globals;
    const chatId = target?.chatId ?? activeSelection.chatId;
    this.store.mirrorLocalGlobals(chatId, globals);
    this.repo.persistChat(chatId, { GLGlobalVariables: globals });
    return true;
  }

  /**
   * Reads a global chat variable in this order: request-only `globalVariables` →
   * chat-local `GLGlobalVariables` → global settings `globalChatVariables` → `"null"`.
   * 요청 전용 `globalVariables` → 채팅 로컬 `GLGlobalVariables` → 전역 설정 `globalChatVariables` → `"null"`
   * 순서로 전역 채팅 변수 값을 찾아 반환함.
   *
   * @param key - Variable name. 변수 이름.
   * @param target - Optional chat target. 선택적 채팅 대상.
   * @returns Variable value, or `"null"` if not found. 변수 값, 없으면 `"null"`.
   */
  getGlobal(key: string, target?: ChatVarTarget): string {
    const requestValue = target?.globalVariables?.[key];
    if (requestValue !== undefined) return requestValue;

    const resolved = this.resolveTarget(target);
    const localValue = resolved?.chat.GLGlobalVariables?.[key];
    if (localValue !== undefined) return localValue;

    return this.lookupGlobalFallback(key, resolved?.globalChatVariables, target?.globalChatVariables);
  }

  /**
   * Resolves a global variable from resolved, target, or store fallback maps.
   * 결정된 스냅샷, 대상, 스토어 순으로 전역 변수 폴백 값을 조회함.
   *
   * @param key - Variable name. 변수 이름.
   * @param fromResolved - Resolved global variables map. 결정된 전역 변수 맵.
   * @param fromTarget - Target global variables map. 대상 전역 변수 맵.
   * @returns Variable value, or `"null"` when absent. 변수 값, 없으면 `"null"`.
   */
  private lookupGlobalFallback(
    key: string,
    fromResolved: Record<string, string> | undefined,
    fromTarget: Record<string, string> | undefined,
  ): string {
    return (
      firstOwnValue(fromResolved, key) ??
      firstOwnValue(fromTarget, key) ??
      firstOwnValue(this.store.currentGlobalChatVariables, key) ??
      "null"
    );
  }

  /**
   * Removes a local global override from the chat snapshot and persists it.
   * 채팅 스냅샷에서 로컬 전역 변수 재정의를 제거하고 저장함.
   *
   * @param chat - Chat snapshot. 채팅 스냅샷.
   * @param key - Variable key. 변수 키.
   * @param chatId - Open chat id. 열린 채팅 ID.
   */
  private dropLocalGlobalOverride(
    chat: ChatVarChatFields,
    key: string,
    chatId: string | null | undefined,
  ): void {
    if (!chat.GLGlobalVariables || !(key in chat.GLGlobalVariables)) return;
    const localGlobals = { ...chat.GLGlobalVariables };
    delete localGlobals[key];
    chat.GLGlobalVariables = localGlobals;
    this.store.mirrorLocalGlobals(chatId ?? null, localGlobals);
    this.repo.persistChat(chatId ?? null, { GLGlobalVariables: localGlobals });
  }

  /**
   * Queues the DB fallback write when no chat snapshot is available.
   * 채팅 스냅샷이 없을 때 DB 폴백 쓰기를 예약함.
   *
   * @param key - Variable name. 변수 이름.
   * @param value - New value. 새 값.
   * @param target - Optional chat target. 선택적 채팅 대상.
   * @param chatId - Open chat id. 열린 채팅 ID.
   * @returns `true` when queued. 예약되면 `true`.
   */
  private setGlobalWithoutSnapshot(
    key: string,
    value: string,
    target: ChatVarTarget | undefined,
    chatId: string | null | undefined,
  ): boolean {
    if (!this.store.isActive(target) || !chatId || !hasSqlStorage()) {
      return false;
    }
    this.repo.writeGlobalVarFallback(chatId, key, value);
    return true;
  }

  /**
   * Updates a global chat variable. If the chat uses local global variables, writes there instead.
   * 전역 채팅 변수를 수정함. 채팅에서 로컬 전역 변수 모드가 켜져 있으면 채팅 로컬에 저장함.
   *
   * @param key - Variable name. 변수 이름.
   * @param value - New value. 새 값.
   * @param target - Optional chat target. 선택적 채팅 대상.
   * @returns `true` if changed or queued to save. 값이 바뀌었거나 저장이 예약되면 `true`.
   */
  setGlobal(key: string, value: string, target?: ChatVarTarget): boolean {
    const resolved = this.resolveTarget(target);
    if (resolved?.chat.useLocallySetGlobalVariables) {
      return this.setLocalGlobal(key, value, target);
    }

    const chatId = target?.chatId ?? activeSelection.chatId;
    if (!resolved) {
      return this.setGlobalWithoutSnapshot(key, value, target, chatId);
    }

    this.dropLocalGlobalOverride(resolved.chat, key, chatId);

    const globals = {
      ...(resolved.globalChatVariables ??
        this.store.currentGlobalChatVariables),
    };
    if (globals[key] === value) return false;
    globals[key] = value;
    if (target) target.globalChatVariables = globals;
    this.store.mirrorGlobalVars(globals);
    this.repo.persistGlobalChatVariables(globals);
    return true;
  }

  /**
   * Returns whether a global variable is overridden locally on the target chat.
   * 대상 채팅에서 해당 전역 변수가 로컬로 재정의되어 있는지 반환함.
   *
   * @param key - Variable key. 변수 키.
   * @param target - Optional execution target. 선택적 실행 대상.
   * @returns `true` if locally overridden. 로컬로 재정의되어 있으면 `true`.
   */
  isLocallyHandledGlobal(key: string, target?: ChatVarTarget): boolean {
    return this.getLocalGlobal(key, target) !== undefined;
  }

  /**
   * Removes a chat-local global variable override.
   * 채팅 로컬 전역 변수 재정의를 제거함.
   *
   * @param key - Variable key. 변수 키.
   * @param target - Optional execution target. 선택적 실행 대상.
   * @returns `true` if removed or scheduled for removal. 제거되었거나 제거가 예약되면 `true`.
   */
  removeLocallyHandledGlobal(key: string, target?: ChatVarTarget): boolean {
    const chat = this.resolveTarget(target)?.chat;
    const chatId = target?.chatId ?? activeSelection.chatId;
    if (chat) {
      if (!chat.GLGlobalVariables || !(key in chat.GLGlobalVariables)) {
        return false;
      }
      const globals = { ...chat.GLGlobalVariables };
      delete globals[key];
      chat.GLGlobalVariables = globals;
      this.store.mirrorLocalGlobals(chatId, globals);
      this.repo.persistChat(chatId, { GLGlobalVariables: globals });
      return true;
    }

    if (!this.store.isActive(target) || !chatId || !hasSqlStorage()) {
      return false;
    }
    this.repo.removeLocalGlobalVarFallback(chatId, key);
    return true;
  }
}

const chatVarRepository = new SqlChatVarRepository();
const activeChatVarStore = new ActiveChatVarStore(chatVarRepository);
export const chatVarService = new ChatVarService(
  chatVarRepository,
  activeChatVarStore,
);

export const syncActiveChatVarSnapshot = () => chatVarService.syncActive();
export const loadChatVarTarget = (
  target: ChatVarTarget,
  existing?: Partial<ChatVarSnapshot>,
) => chatVarService.loadTarget(target, existing);
export const getChatVar = (key: string, target?: ChatVarTarget) =>
  chatVarService.get(key, target);
export const setChatVar = (
  key: string,
  value: string,
  target?: ChatVarTarget,
) => chatVarService.set(key, value, target);
export const getGLChatVar = (key: string, target?: ChatVarTarget) =>
  chatVarService.getLocalGlobal(key, target);
export const setGLChatVar = (
  key: string,
  value: string,
  target?: ChatVarTarget,
) => chatVarService.setLocalGlobal(key, value, target);
export const getGlobalChatVar = (key: string, target?: ChatVarTarget) =>
  chatVarService.getGlobal(key, target);
export const setGlobalChatVar = (
  key: string,
  value: string,
  target?: ChatVarTarget,
) => chatVarService.setGlobal(key, value, target);
export const isLocallyHandledGlobalChatVar = (
  key: string,
  target?: ChatVarTarget,
) => chatVarService.isLocallyHandledGlobal(key, target);
export const removeLocallyHandledGlobalChatVar = (
  key: string,
  target?: ChatVarTarget,
) => chatVarService.removeLocallyHandledGlobal(key, target);
