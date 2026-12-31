import type { CharacterCreate, GroupCreate, ChatCreate, MessageCreate, MessageWrite, MessageRemoval, BranchGraphWrite, BranchLink, StorageEntry } from "../../protocol/domain/storageWrites.ts";
import type { AuthorNote, AuthorNoteFields, AuthorNoteUpdate, Chat, ChatFields, ChatFolder, ChatFolderUpdate, ExactChatUpdate, GroupChat, GroupChatFields, GroupChatUpdate, Message, MessageFields, MessageUpdate, customscript, Database, Persona, PersonaFields, PersonaUpdate, Preset, PresetFields, PresetUpdate, LorebookFields, LorebookUpdate, Module, ModuleFields, ModuleUpdate, PromptFields, PromptUpdate, SettingFields, IPluginStorage, Character, CharacterFields, CharacterUpdate, NodePostgresTableInfo, NodePostgresTableData, NodePostgresTokenUsage, NodePostgresBotChatStats, NodePostgresRevision, NodePostgresRevisionDetails, NodePostgresRevisionDiff, NodePostgresRestorePreview, NodePostgresMessageSearchResult, NodePostgresCharacterSearchResult, SqlBackendKind, State, SqlDatabaseSnapshotResult, SqlStorageSyncSummary, SqlMessagePage, SqlChatBranchSummary, SqlChatBranchGraphData, SqlChatBranchGraphPage, SqlCreateChatBranchInput, SqlCharacterListItem, SqlChatListItem, RecentChat, RestoreRecord, RestoreApplyProgress, RestoreApplyResult, RestoreStagingStatus, AssetCatalogInput, AssetCatalogPage, AssetCatalogState, AssetCatalogStats } from "./sqlStorageTypes.ts";

/**
 * Core SQL storage interface that every backend (Node server, web SQLite WASM,
 * Tauri SQLite) must implement. This is the single contract the rest of the
 * app talks to — no more database.bin / localForage / OPFS branching at the
 * call sites.
 *
 * Domain loading contract:
 *  - Domain mutations share the revision-guarded write path. Partial updates preserve omitted fields.
 *  - Collection moves update affected ordering atomically. Positions address the current order,
 *    not stable identities; resolve them again after reordering or a write conflict.
 *  - Initial loading is composed by the app from state, settings and character count APIs.
 *  - `exportDatabaseSnapshot()` is the only aggregate Database read boundary.
 *  - `chat.load(id)` returns a stateless handle; messages use the message APIs.
 *  - Domain loaders (`persona.list`, `preset.list`/`preset.load`, …) fetch one domain at
 *    a time, allowing the adapter to keep unloaded domains out of memory.
 */
export interface ISqlStorage {
  table: {
    list(): Promise<NodePostgresTableInfo[]>;
    data(
      table: string,
      options?: {
        offset?: number;
        limit?: number;
        sortColumn?: string;
        sortOrder?: "asc" | "desc";
        search?: string;
        columns?: string[];
      },
    ): Promise<NodePostgresTableData>;
  };

  stats: {
    tokenUsage(): Promise<NodePostgresTokenUsage[]>;
    botChats(): Promise<NodePostgresBotChatStats[]>;
  };

  revision: {
    list(limit?: number): Promise<NodePostgresRevision[]>;
    details(revisionId: number): Promise<NodePostgresRevisionDetails | null>;
    diff(
      baseId: number,
      targetId: number,
    ): Promise<NodePostgresRevisionDiff | null>;
    previewRestore(
      revisionId: number,
    ): Promise<NodePostgresRestorePreview | null>;
    restore(
      revisionId: number,
    ): Promise<{ revision: number; revisionId: number }>;
  };

  chat: {
    ref(id: string): Chat;
    load(id: string): Promise<Chat>;
    read<K extends keyof ChatFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<ChatFields, K>>;
    /**
     * Reads requested fields for multiple chats in a batched query; missing IDs are omitted.
     * 여러 채팅의 요청 필드를 배치 쿼리로 조회하며 존재하지 않는 ID는 생략한다.
     */
    readMany<K extends keyof ChatFields>(
      ids: readonly string[],
      keys: readonly [K, ...K[]],
    ): Promise<Array<Pick<ChatFields, K> & { id: string }>>;
    update<T extends ExactChatUpdate<T>>(id: string, patch: T): Promise<void>;
    count(characterId: string): Promise<number>;
    list(
      characterId: string,
      options?: { offset?: number; limit?: number },
    ): Promise<SqlChatListItem[]>;
    create(characterId: string, name: string, initial?: ChatCreate | number): Promise<Chat>;
    /** Creates records atomically. 레코드를 원자적으로 일괄 생성한다. */
    createMany(rows: readonly (ChatCreate & { characterId: string } & { name: string })[]): Promise<void>;
    delete(id: string): Promise<void>;
    move(id: string, position: number): Promise<void>;
    listRecent(limit?: number, activeChatId?: string): Promise<RecentChat[]>;

    position: {
      /**
       * Returns the maximum chat position for a character.
       * 캐릭터의 최대 채팅 위치 값을 반환함.
       * @param id - Character ID. 캐릭터 ID.
       */
      max(id: string): Promise<number>;
    };

    folder: {
      /**
       * Lists chat folders belonging to a character in position order.
       * 캐릭터에 속한 채팅 폴더 목록을 위치 순으로 조회한다.
       */
      list(characterId: string): Promise<ChatFolder[]>;
      /**
       * Creates a chat folder for a character and returns it.
       * 캐릭터의 채팅 폴더를 생성하고 반환한다.
       */
      create(
        characterId: string,
        name: string,
        position?: number,
      ): Promise<ChatFolder>;
      /**
       * Updates fields on an existing chat folder.
       * 기존 채팅 폴더의 필드를 수정한다.
       */
      update(
        characterId: string,
        folderId: string,
        patch: ChatFolderUpdate,
      ): Promise<void>;
      /**
       * Deletes a chat folder and clears `folderId` on chats belonging to it.
       * 채팅 폴더를 삭제하고 해당 폴더에 속한 채팅의 `folderId`를 비운다.
       */
      delete(characterId: string, folderId: string): Promise<void>;
      /**
       * Moves a chat folder to a new zero-based position within the character.
       * 캐릭터 내에서 채팅 폴더를 새 0-기반 위치로 이동한다.
       */
      move(characterId: string, folderId: string, position: number): Promise<void>;
    };
  };

  message: {
    /** Creates a positioned message on the active branch. 활성 분기의 지정 위치에 메시지를 생성한다. */
    create(
      chatId: string,
      message: MessageCreate,
    ): Promise<Message>;

    /** Saves positioned messages and removes obsolete IDs atomically. 위치가 지정된 메시지 저장과 기존 ID 삭제를 원자적으로 수행한다. */
    createMany(rows: readonly MessageWrite[], removals?: readonly MessageRemoval[]): Promise<void>;
    delete(id: string): Promise<void>;

    /**
     * chatId로 메시지 목록 id를 가져옵니다.
     * @param chatId - Owning chat identifier.
     */
    list(
      chatId: string,
    ): Promise<string[]>;

    read<K extends keyof MessageFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<MessageFields, K>>;
    /**
     * Reads requested fields for multiple chats in a batched query; missing IDs are omitted.
     * 여러 채팅의 요청 필드를 배치 쿼리로 조회하며 존재하지 않는 ID는 생략한다.
     */
    readMany<K extends keyof MessageFields>(
      ids: readonly string[],
      keys: readonly [K, ...K[]],
    ): Promise<Array<Pick<MessageFields, K>>>;
    update<T extends MessageUpdate<T>>(id: string, patch: T, expectedRevision?: number): Promise<void>;

    page(
      chatId: string,
      before: number | undefined,
      limit: number,
    ): Promise<SqlMessagePage>;
    search(
      query: string,
      scope?: "all" | "active" | "cold",
      limit?: number,
    ): Promise<NodePostgresMessageSearchResult[]>;
  };

  /** Persistent chat branch operations. */
  branch: {
    list(chatId: string): Promise<SqlChatBranchSummary[]>;
    graph(chatId: string): Promise<SqlChatBranchGraphData>;
    graphPage(
      chatId: string,
      offset: number,
      limit: number,
    ): Promise<SqlChatBranchGraphPage>;
    messages(
      chatId: string,
      branchId: string,
      options?: {
        messageLimit?: number;
        mode?: "full" | "generation" | "graph";
      },
    ): Promise<Message[]>;
    create(input: SqlCreateChatBranchInput): Promise<SqlChatBranchSummary>;
    /** Replaces branch metadata and active pointers. 분기 메타데이터와 활성 포인터를 교체한다. */
    replaceGraphs(input: BranchGraphWrite): Promise<void>;
    /** Writes message ancestry in batches. 메시지의 상위 관계를 일괄 저장한다. */
    upsertLinks(links: readonly BranchLink[]): Promise<void>;
    activate(chatId: string, branchId: string): Promise<void>;
  };

  readonly backendKind: SqlBackendKind;
  readonly plugin: IPluginStorage;

  isEnabled(): boolean;
  getRevision(): number;
  /** Reads authoritative metadata for initial loading and cross-query consistency checks. */
  getState(): Promise<State>;

  // ── Lifecycle / config ──────────────────────────────────────────────

  /**
   * Initialise the backend (open DB, apply schema, connect to remote, …).
   * Must be idempotent. Resolves to `true` when the storage is ready to
   * serve reads/writes.
   */
  init(): Promise<boolean>;
  /** Release backend resources before a page reload or application shutdown. */
  close(): Promise<void>;

  // ── Startup / snapshot / save ───────────────────────────────────────

  getStorageSyncSummary(): Promise<SqlStorageSyncSummary | null>;
  exportSnapshot(): Promise<SqlDatabaseSnapshotResult | null>;

  /** Clears application data while retaining staging and audit history. 스테이징과 감사 기록을 보존하고 앱 데이터를 비운다. */
  reset(): Promise<void>;

  replace(
    database: Database,
    onProgress?: (status: string, progress?: number) => void,
  ): Promise<boolean>;

  character: {
    /** Number of stored character and group rows, without hydrating documents. */
    count(): Promise<number>;
    /** Bounded range ordered by position, then ID; no chats or detailed fields. */
    list(options: {
      offset: number;
      limit: number;
    }): Promise<SqlCharacterListItem[]>;
    searchByTag(
      tag: string,
      limit?: number,
    ): Promise<NodePostgresCharacterSearchResult[]>;
    searchByName(
      name: string,
      limit?: number,
    ): Promise<NodePostgresCharacterSearchResult[]>;
    /** Creates a reference without querying or checking whether the character exists. */
    ref(id: string): Character;
    /** Loads the canonical handle for the id; rejects if the ID is not a character. */
    load(id: string): Promise<Character>;
    create(name: string, initial?: CharacterCreate | string): Promise<Character>;
    /** Creates records atomically. 레코드를 원자적으로 일괄 생성한다. */
    createMany(rows: readonly (CharacterCreate & { name: string })[]): Promise<void>;
    /** Reads exactly the requested fields in one SQL statement (or zero on cache hit). */
    read<K extends keyof CharacterFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<CharacterFields, K>>;
    /** One statement; missing IDs and non-character IDs are omitted. */
    readMany<K extends keyof CharacterFields>(
      ids: readonly string[],
      keys: readonly K[],
    ): Promise<Array<Pick<CharacterFields, K> & { chaId: string }>>;
    update(id: string, patch: CharacterUpdate): Promise<void>;
    /**
     * Permanently deletes a character and its cascading child records.
     * 캐릭터와 종속된 하위 레코드를 영구 삭제한다.
     */
    delete(id: string): Promise<void>;
    position: { max(): Promise<number> };
  };

  group: {
    /**
     * Creates a reference without querying or checking existence.
     * 존재 여부를 확인하지 않고 참조 핸들을 생성한다.
     */
    ref(id: string): GroupChat;
    /**
     * Loads the canonical handle; rejects if the ID is not a group chat.
     * 정규 핸들을 로드하며 그룹 채팅이 아니면 거부한다.
     */
    load(id: string): Promise<GroupChat>;
    /**
     * Creates a new group chat row (`kind = 'group'`) and returns its handle.
     * 새 그룹 채팅 행(`kind = 'group'`)을 생성하고 핸들을 반환한다.
     */
    create(name: string, initial?: GroupCreate | string): Promise<GroupChat>;
    /** Creates records atomically. 레코드를 원자적으로 일괄 생성한다. */
    createMany(rows: readonly (GroupCreate & { name: string })[]): Promise<void>;
    /**
     * Reads only the requested fields of a group chat in one query.
     * 단일 쿼리로 그룹 채팅의 요청된 필드만 읽는다.
     */
    read<K extends keyof GroupChatFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<GroupChatFields, K>>;
    /**
     * Batch-reads requested fields for multiple group chats; missing and non-group IDs are omitted.
     * 여러 그룹 채팅의 요청 필드를 일괄 조회하며 없거나 그룹이 아닌 ID는 제외한다.
     */
    readMany<K extends keyof GroupChatFields>(
      ids: readonly string[],
      keys: readonly K[],
    ): Promise<Array<Pick<GroupChatFields, K> & { chaId: string }>>;
    /**
     * Partially updates a group chat atomically.
     * 그룹 채팅을 원자적으로 부분 수정한다.
     */
    update(id: string, patch: GroupChatUpdate): Promise<void>;
    /**
     * Permanently deletes a group chat and its cascading child records.
     * 그룹 채팅과 종속된 하위 레코드를 영구 삭제한다.
     */
    delete(id: string): Promise<void>;
  };

  authorNote: {
    /** Creates a handle without querying or checking existence. */
    ref(id: string): AuthorNote;
    /** Checks existence and returns a handle; rejects with AuthorNoteError("missing"). */
    load(id: string): Promise<AuthorNote>;
    /** Reads all note fields, including content. */
    read(id: string): Promise<AuthorNoteFields>;
    /** Atomic patch; unspecified fields are preserved. Uses the shared revision-guarded write path. */
    update(id: string, patch: AuthorNoteUpdate): Promise<void>;
    create(name: string, initial?: AuthorNoteUpdate | string): Promise<AuthorNote>;
    /** Creates records atomically. 레코드를 원자적으로 일괄 생성한다. */
    createMany(rows: readonly (AuthorNoteUpdate & { name: string })[]): Promise<void>;
    /** Reserved NO_AUTHOR_NOTE cannot be modified or deleted. */
    delete(id: string): Promise<void>;
    count(): Promise<number>;
    /** Bounded range ordered by name then ID; never loads content. */
    list<K extends "name" | "updatedAt" = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<AuthorNoteFields, K> & { id: string }>>;
    scriptWrite: {
      get(): Promise<boolean>;
      set(enabled: boolean): Promise<void>;
    };
  };

  persona: {
    ref(id: string): Persona;
    /** Checks existence; rejects if missing. */
    load(id: string): Promise<Persona>;
    read(id: string): Promise<PersonaFields>;
    update(id: string, patch: PersonaUpdate): Promise<void>;
    create(name: string, initial?: PersonaUpdate): Promise<Persona>;
    delete(id: string): Promise<void>;
    count(): Promise<number>;
    /** Ordered by position then ID. No icon or embedded module is read unless requested. */
    list<K extends keyof PersonaFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<
      Array<Pick<PersonaFields, K> & { id: string; position: number }>
    >;
    move(id: string, position: number): Promise<void>;
    /** Persists selection by ID; converting legacy selectedPersona indices belongs to the adapter. */
    active: {
      get(): Promise<Persona | null>;
      set(id: string): Promise<void>;
    };
  };

  preset: {
    ref(id: string): Preset;
    /** Checks existence; rejects if missing. */
    load(id: string): Promise<Preset>;
    /** Reads only requested fields, excluding unrelated prompts and model settings. */
    read<K extends keyof PresetFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<PresetFields, K>>;
    update(id: string, patch: PresetUpdate): Promise<void>;
    create(name: string, initial?: PresetUpdate): Promise<Preset>;
    /** Creates records atomically. 레코드를 원자적으로 일괄 생성한다. */
    createMany(rows: readonly (PresetUpdate & { name: string })[]): Promise<void>;
    delete(id: string): Promise<void>;
    count(): Promise<number>;
    /** Ordered by position then ID; always includes identity and ordering. */
    list<K extends keyof PresetFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<PresetFields, K> & { id: string; position: number }>>;
    move(id: string, position: number): Promise<void>;
    /** Persists the selected ID only. Applying preset values is app orchestration. */
    active: {
      get(): Promise<Preset | null>;
      set(id: string): Promise<void>;
    };
  };

  /** Global books have positional addresses, not stable IDs. Positions change after reordering. */
  lorebook: {
    count(): Promise<number>;
    /** Book names only; entries remain unloaded. Ordered by position. */
    list(options: {
      offset: number;
      limit: number;
    }): Promise<Array<Pick<LorebookFields, "position" | "name">>>;
    read(position: number): Promise<LorebookFields>;
    update(position: number, patch: LorebookUpdate): Promise<void>;
    /** Appends an empty book and returns its position. */
    create(name: string): Promise<number>;
    delete(position: number): Promise<void>;
    move(position: number, to: number): Promise<void>;
  };

  module: {
    ref(id: string): Module;
    /** Checks existence; rejects if missing. */
    load(id: string): Promise<Module>;
    read(id: string): Promise<ModuleFields>;
    /**
     * Batch-reads full module fields for multiple IDs in one query, omitting missing IDs and preserving order.
     * 여러 ID의 전체 모듈 필드를 단일 쿼리로 일괄 조회하며 누락된 ID는 제외하고 요청 순서를 유지한다.
     */
    readMany(ids: readonly string[]): Promise<ModuleFields[]>;
    update(id: string, patch: ModuleUpdate): Promise<void>;
    create(name: string, initial?: ModuleUpdate): Promise<Module>;
    /** Creates records atomically. 레코드를 원자적으로 일괄 생성한다. */
    createMany(rows: readonly (ModuleUpdate & { name: string })[]): Promise<void>;
    delete(id: string): Promise<void>;
    count(): Promise<number>;
    /** Ordered by position then ID. Scripts, lore and assets are read only if requested. */
    list<K extends keyof ModuleFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<ModuleFields, K> & { id: string; position: number }>>;
    move(id: string, position: number): Promise<void>;
  };

  /** Typed view of the existing root prompt settings, not a second copy or a saved preset. */
  prompt: {
    read(): Promise<PromptFields>;
    update(patch: PromptUpdate): Promise<void>;
  };

  /** Global regex rules; positions refer to the current order, not stable identities. */
  script: {
    count(): Promise<number>;
    /** Ordered by position; rule input/output text is loaded only through read(). */
    list(options: { offset: number; limit: number }): Promise<
      Array<
        Pick<customscript, "comment" | "type" | "ableFlag"> & {
          position: number;
        }
      >
    >;
    read(position: number): Promise<customscript>;
    update(position: number, patch: Partial<customscript>): Promise<void>;
    /** Appends when position is omitted and returns the inserted position. */
    create(value: customscript, position?: number): Promise<number>;
    delete(position: number): Promise<void>;
    move(position: number, to: number): Promise<void>;
  };

  /** Arbitrary plugin-owned values; no aggregate load and no per-key handle objects. */
  pluginCustomStorage: {
    count(): Promise<number>;
    /** Keys only, ordered lexically. */
    keys(options: { offset: number; limit: number }): Promise<string[]>;
    /** Missing keys return undefined. */
    get(key: string): Promise<string | undefined>;
    set(key: string, value: string): Promise<void>;
    /** Stores a batch in one transaction. 단일 트랜잭션으로 항목을 일괄 저장한다. */
    setMany(entries: readonly StorageEntry[]): Promise<void>;
    /** Missing keys are a no-op. */
    delete(key: string): Promise<void>;
    clear(): Promise<void>;
  };

  /** Root setting values keyed by {@link SettingFields}. {@link SettingFields} 키로 저장되는 루트 설정 값. */
  setting: {
    /**
     * Missing keys return `undefined`.
     * 없는 키는 `undefined`를 반환한다.
     */
    get<K extends keyof SettingFields>(
      key: K,
    ): Promise<SettingFields[K] | undefined>;
    /**
     * Writes one root setting value.
     * 루트 설정 값 하나를 저장한다.
     */
    set<K extends keyof SettingFields>(
      key: K,
      value: SettingFields[K],
    ): Promise<void>;
    /**
     * Writes multiple root setting values from a partial patch.
     * 부분 패치로부터 여러 루트 설정 값을 저장한다.
     */
    setMany(patch: Partial<SettingFields>): Promise<void>;
    /**
     * Deletes one root setting value; missing keys are a no-op.
     * 루트 설정 값 하나를 삭제한다. 없는 키는 무시한다.
     */
    delete<K extends keyof SettingFields>(key: K): Promise<void>;
    /**
     * Enumerates persisted root setting keys without reading values.
     * 값을 읽지 않고 저장된 루트 설정 키를 열거한다.
     */
    keys(): Promise<Array<keyof SettingFields>>;
    /**
     * Reads only requested keys; absent keys are omitted.
     * 요청한 키만 읽으며 없는 키는 결과에서 생략한다.
     */
    getMany<K extends keyof SettingFields>(
      keys: readonly K[],
    ): Promise<Partial<Pick<SettingFields, K>>>;
  };

  /** Archive payloads are read one key at a time, never through an aggregate loader. */
  coldStorage: {
    count(): Promise<number>;
    /** Keys only, ordered lexically. */
    keys(options: { offset: number; limit: number }): Promise<string[]>;
    /** Missing archives return null. */
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    /** Stores a batch in one transaction. 단일 트랜잭션으로 항목을 일괄 저장한다. */
    setMany(entries: readonly StorageEntry[]): Promise<void>;
    /** Deletes specified archives and returns the number removed; duplicate keys count once. */
    delete(keys: readonly string[]): Promise<number>;
    prune(retainedKeys: readonly string[]): Promise<number>;
  };

  /**
   * Durable queue for portable backup restore.
   * Records are staged before applying via the ordinary domain write path.
   * 포터블 백업 복원을 위한 영속 큐.
   * 레코드는 스테이징 후 일반 도메인 쓰기 경로로 적용한다.
   */
  restore: {
    /**
     * Clears any previous queue and declares the incoming restore.
     * 이전 큐를 비우고 새 복원을 선언한다.
     */
    begin(input: {
      sourceRevision: number;
      recordCount: number;
    }): Promise<void>;

    /**
     * Appends self-describing records to the queue in arrival order.
     * 도착 순서대로 자기 서술적 레코드를 큐에 추가한다.
     */
    append(records: readonly RestoreRecord[]): Promise<void>;

    /**
     * Applies staged records in batches (first batch clears the previous DB) and returns the resulting revision.
     * 스테이징된 레코드를 배치 단위로 적용하고(첫 배치가 기존 DB를 비움) 결과 리비전을 반환한다.
     */
    apply(options?: {
      onProgress?: (progress: RestoreApplyProgress) => void;
    }): Promise<RestoreApplyResult>;

    /** Discards the remaining queue without applying it. 남은 큐를 적용하지 않고 버린다. */
    abort(): Promise<void>;

    /** Reads the queue state, or `null` when no restore was declared. 큐 상태를 읽으며 선언된 복원이 없으면 `null`을 반환한다. */
    status(): Promise<RestoreStagingStatus | null>;
  };

  /**
   * SQL index of the external blob store (keys, sizes, version tags).
   * Exposes `page()` instead of `keys()` to avoid materializing the full key list.
   * 외부 블롭 저장소의 SQL 색인(키, 크기, 버전 태그).
   * 전체 키 목록을 메모리에 올리지 않도록 `keys()` 대신 `page()`를 제공한다.
   */
  assetCatalog: {
    /**
     * Reads catalog mirror state without scanning rows.
     * 행을 스캔하지 않고 카탈로그 미러 상태를 읽는다.
     */
    state(): Promise<AssetCatalogState>;

    /**
     * Reads one ordered slice of the catalog under `prefix`.
     * `prefix` 아래 카탈로그의 정렬된 구간을 읽는다.
     *
     * @param prefix - Key prefix; empty means the whole catalog. 키 접두사(빈 문자열이면 전체).
     */
    page(
      prefix: string,
      options: { offset: number; limit: number },
    ): Promise<AssetCatalogPage>;

    /**
     * Counts catalog rows under `prefix` without reading them.
     * 행을 읽지 않고 `prefix` 아래 카탈로그 행 수를 센다.
     */
    count(prefix?: string): Promise<number>;

    /**
     * Reports aggregate object count and total byte size.
     * 카탈로그의 전체 객체 수와 총 바이트 크기를 반환한다.
     */
    stats(): Promise<AssetCatalogStats>;

    /**
     * Writes entries, overwriting existing rows with the same key.
     * 엔트리를 기록하며 같은 키의 기존 행은 덮어쓴다.
     */
    upsert(entries: readonly AssetCatalogInput[]): Promise<number>;

    /**
     * Deletes the given keys; missing keys are a no-op.
     * 지정한 키를 삭제한다. 없는 키는 무시한다.
     */
    remove(keys: readonly string[]): Promise<number>;

    /**
     * Replaces every catalog row inside non-empty `prefix` in one transaction.
     * Use {@link ISqlStorage.assetCatalog.replaceAll} for full replacement.
     * 단일 트랜잭션에서 비어 있지 않은 `prefix` 범위의 카탈로그 행을 교체한다.
     * 전체 교체에는 {@link ISqlStorage.assetCatalog.replaceAll}을 사용한다.
     *
     * @throws RangeError when `prefix` is empty. `prefix`가 비어 있으면 발생한다.
     */
    replace(
      prefix: string,
      entries: readonly AssetCatalogInput[],
    ): Promise<number>;

    /**
     * Replaces the whole catalog in batches and records mirror state.
     * 카탈로그 전체를 배치 단위로 교체하고 미러 상태를 기록한다.
     */
    replaceAll(
      entries: readonly AssetCatalogInput[],
      sourceId?: string | null,
    ): Promise<number>;
  };
}

/**
 * Node-server-only operations (external PostgreSQL/Oracle/Azure config,
 * backup DB management, DB explorer table inspection). These are not part of
 * the core {@link ISqlStorage} contract because the browser/Tauri SQLite
 * backends are always "enabled" and have no external connection to configure.
 */
