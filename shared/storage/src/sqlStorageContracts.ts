import type { AuthorNote, AuthorNoteFields, AuthorNoteUpdate, Chat, ChatFields, ChatFolder, ChatFolderUpdate, ExactChatUpdate, GroupChat, GroupChatFields, GroupChatUpdate, Message, customscript, Database, Persona, PersonaFields, PersonaUpdate, Preset, PresetFields, PresetUpdate, LorebookFields, LorebookUpdate, Module, ModuleFields, ModuleUpdate, PromptFields, PromptUpdate, SettingFields, PluginStorageValue, IPluginStorage, SqlCommit, SqlCommitResult, Character, CharacterFields, CharacterUpdate, NodePostgresTableInfo, NodePostgresTableData, NodePostgresTokenUsage, NodePostgresBotChatStats, NodePostgresRevision, NodePostgresRevisionDetails, NodePostgresRevisionDiff, NodePostgresRestorePreview, NodePostgresMessageSearchResult, NodePostgresCharacterSearchResult, SqlBackendKind, State, SqlDatabaseSnapshotResult, SqlStorageSyncSummary, SqlMessagePage, SqlChatBranchSummary, SqlChatBranchGraphData, SqlChatBranchGraphPage, SqlCreateChatBranchInput, SqlCharacterListItem, SqlChatListItem, RecentChat, RestoreRecord, RestoreApplyProgress, RestoreApplyResult, RestoreStagingStatus, AssetCatalogInput, AssetCatalogPage, AssetCatalogState, AssetCatalogStats } from "./sqlStorageTypes.ts";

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
     * Reads the requested fields for multiple chats in a batched query; missing IDs are omitted.
     * 여러 채팅의 요청 필드를 배치 쿼리로 한 번에 조회합니다. 존재하지 않는 ID는 생략됩니다.
     *
     * @param ids - Chat IDs to read. 조회할 채팅 ID 목록입니다.
     * @param keys - Chat fields to project. 조회할 채팅 필드 키 목록입니다.
     * @returns Projected chat records ordered by requested IDs. 요청 ID 순서로 정렬된 채팅 필드 목록입니다.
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
    create(characterId: string, name: string, position?: number): Promise<Chat>;
    delete(id: string): Promise<void>;
    move(id: string, position: number): Promise<void>;
    listRecent(limit?: number, activeChatId?: string): Promise<RecentChat[]>;

    position: {
      /**
       *
       * @param id character id
       */
      max(id: string): Promise<number>;
    };

    folder: {
      /**
       * Lists chat folders belonging to a character in position order.
       * 캐릭터에 속한 채팅 폴더 목록을 위치 순으로 조회합니다.
       *
       * @param characterId - Owning character ID. 소유 캐릭터 ID입니다.
       * @returns Ordered chat folders. 정렬된 채팅 폴더 목록입니다.
       */
      list(characterId: string): Promise<ChatFolder[]>;
      /**
       * Creates a chat folder for a character and returns it.
       * 캐릭터의 채팅 폴더를 생성하고 반환합니다.
       *
       * @param characterId - Owning character ID. 소유 캐릭터 ID입니다.
       * @param name - Display name of the folder. 폴더 표시 이름입니다.
       * @param position - Optional zero-based insertion index. 선택적 0-기반 삽입 위치입니다.
       * @returns Created chat folder. 생성된 채팅 폴더입니다.
       */
      create(
        characterId: string,
        name: string,
        position?: number,
      ): Promise<ChatFolder>;
      /**
       * Updates fields on an existing chat folder.
       * 기존 채팅 폴더의 필드를 수정합니다.
       *
       * @param characterId - Owning character ID. 소유 캐릭터 ID입니다.
       * @param folderId - Target folder ID. 대상 폴더 ID입니다.
       * @param patch - Partial folder fields to update. 수정할 폴더 필드입니다.
       */
      update(
        characterId: string,
        folderId: string,
        patch: ChatFolderUpdate,
      ): Promise<void>;
      /**
       * Deletes a chat folder and clears `folderId` on chats belonging to it.
       * 채팅 폴더를 삭제하고 해당 폴더에 속한 채팅의 `folderId`를 비웁니다.
       *
       * @param characterId - Owning character ID. 소유 캐릭터 ID입니다.
       * @param folderId - Target folder ID. 대상 폴더 ID입니다.
       */
      delete(characterId: string, folderId: string): Promise<void>;
      /**
       * Moves a chat folder to a new zero-based position within the character.
       * 캐릭터 내에서 채팅 폴더를 새 0-기반 위치로 이동합니다.
       *
       * @param characterId - Owning character ID. 소유 캐릭터 ID입니다.
       * @param folderId - Target folder ID. 대상 폴더 ID입니다.
       * @param position - Target zero-based position. 목표 0-기반 위치입니다.
       */
      move(characterId: string, folderId: string, position: number): Promise<void>;
    };
  };

  message: {
    /** Saves one message through the revision-guarded commit path. */
    save(
      chatId: string,
      message: Message & { position: number },
    ): Promise<SqlCommitResult>;
    delete(chatId: string, messageId: string): Promise<SqlCommitResult>;
    list(
      chatId: string,
      options?: { mode?: "full" | "generation" },
    ): Promise<Message[]>;
    /**
     * Lists active-branch messages for multiple chats in a single batched call.
     * 여러 채팅의 활성 브랜치 메시지를 단일 배치 호출로 한 번에 조회합니다.
     *
     * @param chatIds - Chat IDs to load messages for. 메시지를 불러올 채팅 ID 목록입니다.
     * @param options - Optional message hydration mode. 선택적 메시지 하이드레이션 모드입니다.
     * @returns Map of chat ID to ordered messages on its active branch. 채팅 ID별 활성 브랜치 메시지 배열 맵입니다.
     */
    listMany(
      chatIds: readonly string[],
      options?: { mode?: "full" | "generation" },
    ): Promise<Record<string, Message[]>>;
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

  commit(commit: SqlCommit): Promise<SqlCommitResult>;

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
    create(name: string, chaId?: string): Promise<Character>;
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
    position: { max(): Promise<number> };
  };

  group: {
    /**
     * Creates a reference without querying or checking whether the group chat exists.
     * 그룹 채팅 존재 여부를 조회하거나 확인하지 않고 참조 핸들을 생성합니다.
     */
    ref(id: string): GroupChat;
    /**
     * Loads the canonical handle for the id; rejects if the ID is not a group chat.
     * 해당 ID의 정규 핸들을 로드하며, 그룹 채팅이 아니면 거부합니다.
     */
    load(id: string): Promise<GroupChat>;
    /**
     * Creates a new group chat row (`kind = 'group'`) and returns its handle.
     * 새 그룹 채팅 행(`kind = 'group'`)을 생성하고 핸들을 반환합니다.
     */
    create(name: string, chaId?: string): Promise<GroupChat>;
    /**
     * Reads exactly the requested fields of a group chat in one query.
     * 단일 쿼리로 그룹 채팅의 요청된 필드만 정확히 읽습니다.
     */
    read<K extends keyof GroupChatFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<GroupChatFields, K>>;
    /**
     * Batch-reads requested fields for multiple group chats; missing and non-group IDs are omitted.
     * 여러 그룹 채팅의 요청된 필드를 일괄 조회하며, 없거나 그룹이 아닌 ID는 제외됩니다.
     */
    readMany<K extends keyof GroupChatFields>(
      ids: readonly string[],
      keys: readonly K[],
    ): Promise<Array<Pick<GroupChatFields, K> & { chaId: string }>>;
    /**
     * Partially updates a group chat atomically.
     * 그룹 채팅을 원자적으로 부분 수정합니다.
     */
    update(id: string, patch: GroupChatUpdate): Promise<void>;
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
    create(name: string, content?: string): Promise<AuthorNote>;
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
    create(name: string): Promise<Persona>;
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
    create(name: string): Promise<Preset>;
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
     * Batch-reads full module fields for multiple IDs in one query; missing IDs are omitted
     * and the requested order is preserved.
     * 여러 ID의 전체 모듈 필드를 단일 쿼리로 일괄 조회하며, 누락된 ID는 제외되고 요청 순서가 유지됩니다.
     */
    readMany(ids: readonly string[]): Promise<ModuleFields[]>;
    update(id: string, patch: ModuleUpdate): Promise<void>;
    create(name: string): Promise<Module>;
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
    get(key: string): Promise<PluginStorageValue>;
    set(key: string, value: PluginStorageValue): Promise<void>;
    /** Missing keys are a no-op. */
    delete(key: string): Promise<void>;
    clear(): Promise<void>;
  };

  /** Root setting values keyed by {@link SettingFields}. {@link SettingFields} 키로 저장되는 루트 설정 값입니다. */
  setting: {
    /**
     * Missing keys return undefined.
     * 없는 키는 undefined를 반환합니다.
     *
     * @param key - Setting key. 설정 키입니다.
     * @returns Stored value, or undefined when absent. 저장된 값 또는 없는 경우 undefined입니다.
     */
    get<K extends keyof SettingFields>(
      key: K,
    ): Promise<SettingFields[K] | undefined>;
    /**
     * Writes one root setting value.
     * 루트 설정 값 하나를 저장합니다.
     *
     * @param key - Setting key. 설정 키입니다.
     * @param value - Value to persist. 저장할 값입니다.
     */
    set<K extends keyof SettingFields>(
      key: K,
      value: SettingFields[K],
    ): Promise<void>;
    /**
     * Deletes one root setting value; missing keys are a no-op.
     * 루트 설정 값 하나를 삭제합니다. 없는 키는 아무 동작도 하지 않습니다.
     *
     * @param key - Setting key. 설정 키입니다.
     */
    delete<K extends keyof SettingFields>(key: K): Promise<void>;
    /**
     * Enumerates persisted root setting keys without hydrating values.
     * 값을 읽지 않고 저장된 루트 설정 키를 열거합니다.
     *
     * @returns Persisted setting keys. 저장된 설정 키입니다.
     */
    keys(): Promise<Array<keyof SettingFields>>;
    /**
     * Reads only requested keys; absent keys are omitted from the result.
     * 요청한 키만 읽으며 없는 키는 결과에서 생략됩니다.
     *
     * @param keys - Keys to read. 읽을 키입니다.
     * @returns Partial record of found keys to their values. 찾은 키와 값을 매핑한 부분 레코드입니다.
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
    get(key: string): Promise<unknown | null>;
    set(key: string, value: unknown): Promise<void>;
    /** Deletes specified archives and returns the number removed; duplicate keys count once. */
    delete(keys: readonly string[]): Promise<number>;
    prune(retainedKeys: readonly string[]): Promise<number>;
  };

  /**
   * Durable queue for a portable backup restore.
   *
   * A restore arrives as a stream of self-describing records that is far larger
   * than memory, so the records are staged first and applied afterwards. The
   * queue survives a process restart: applying resumes from the oldest record
   * that is still staged.
   * 포터블 백업 복원을 위한 영속 큐입니다. 복원은 메모리보다 큰 자기 서술적 레코드
   * 스트림으로 도착하므로, 먼저 스테이징한 뒤 적용합니다. 큐는 프로세스 재시작을
   * 견디며, 적용은 아직 남아 있는 가장 오래된 레코드부터 재개됩니다.
   *
   * Application uses the ordinary domain write path (`commit()`, `branch.create`,
   * `branch.activate`, `coldStorage.set`), so a driver needs no third write
   * implementation for restores.
   * 적용은 일반 도메인 쓰기 경로(`commit()`, `branch.create`,
   * `branch.activate`, `coldStorage.set`)를 사용하므로, 드라이버가 복원을 위한
   * 세 번째 쓰기 구현을 가질 필요가 없습니다.
   */
  restore: {
    /**
     * Clears any previous queue and declares the incoming restore.
     * 이전 큐를 비우고 들어오는 복원을 선언합니다.
     *
     * @param input - Source revision and expected record count.
     *   원본 리비전과 예상 레코드 수입니다.
     */
    begin(input: {
      sourceRevision: number;
      recordCount: number;
    }): Promise<void>;

    /**
     * Appends self-describing records to the queue in arrival order.
     * 도착 순서대로 자기 서술적 레코드를 큐에 추가합니다.
     *
     * @param records - Records to stage. 스테이징할 레코드입니다.
     */
    append(records: readonly RestoreRecord[]): Promise<void>;

    /**
     * Applies every staged record in order, then reports the resulting revision.
     *
     * Records are applied in batches: the first batch clears the previous
     * database, so a restore always replaces rather than merges. Batches are
     * removed from the queue as they succeed, which makes a failed run resumable
     * without re-uploading the backup.
     * 스테이징된 모든 레코드를 순서대로 적용한 뒤 결과 리비전을 보고합니다.
     * 레코드는 배치 단위로 적용되며, 첫 배치가 이전 데이터베이스를 비우므로 복원은
     * 항상 병합이 아니라 교체입니다. 성공한 배치는 큐에서 제거되므로, 실패한 실행은
     * 백업을 다시 업로드하지 않고 재개할 수 있습니다.
     *
     * @param options - Optional progress reporter. 선택적 진행률 보고 함수입니다.
     * @returns Applied count and the resulting revision. 적용된 개수와 결과 리비전입니다.
     */
    apply(options?: {
      onProgress?: (progress: RestoreApplyProgress) => void;
    }): Promise<RestoreApplyResult>;

    /** Discards the remaining queue without applying it. 남은 큐를 적용 없이 버립니다. */
    abort(): Promise<void>;

    /** Reads the queue state, or null when no restore was declared. 큐 상태를 읽거나, 선언된 복원이 없으면 null입니다. */
    status(): Promise<RestoreStagingStatus | null>;
  };

  /**
   * SQL index of the external blob store (S3/RustFS, OPFS, Tauri, Capacitor or
   * local files). The blob bytes are owned by the asset storage layer; this
   * domain only records which keys exist, with their size and version tag, so
   * a remote store does not have to be enumerated on every startup.
   * 외부 블롭 저장소(S3/RustFS, OPFS, Tauri, Capacitor 또는 로컬 파일)의 SQL
   * 색인입니다. 블롭 바이트는 자산 저장소 계층이 소유하며, 이 도메인은 어떤 키가
   * 존재하는지와 그 크기·버전 태그만 기록합니다. 그래야 매 시작마다 원격
   * 저장소를 열거하지 않아도 됩니다.
   *
   * `keys()` is intentionally absent: callers page through `page()` and map the
   * entries, so the whole key list is never materialized.
   * `keys()`는 의도적으로 두지 않았습니다. 호출자는 `page()`를 페어징한 뒤
   * 엔트리를 매핑하므로 전체 키 목록이 메모리에 만들어지지 않습니다.
   */
  assetCatalog: {
    /**
     * Reads the catalog state without touching catalog rows.
     * 카탈로그 행을 읽지 않고 카탈로그 상태만 읽습니다.
     *
     * @returns Mirror state of the blob store. 블롭 저장소의 미러 상태입니다.
     */
    state(): Promise<AssetCatalogState>;

    /**
     * Reads one ordered slice of the catalog under `prefix`.
     * `prefix` 아래 카탈로그의 정렬된 구간 하나를 읽습니다.
     *
     * @param prefix - Key prefix to filter by. Empty means the whole catalog.
     *   필터로 사용할 키 접두사입니다. 비어 있으면 카탈로그 전체입니다.
     * @param options - Offset and page size. 시작 위치와 페이지 크기입니다.
     * @returns The requested page with its total count. 요청한 페이지와 전체 개수입니다.
     */
    page(
      prefix: string,
      options: { offset: number; limit: number },
    ): Promise<AssetCatalogPage>;

    /**
     * Counts catalog rows under `prefix` without reading them.
     * `prefix` 아래 카탈로그 행을 읽지 않고 셉니다.
     *
     * @param prefix - Key prefix to filter by. Empty or omitted means the whole catalog.
     *   필터로 사용할 키 접두사입니다. 비어 있거나 생략되면 카탈로그 전체입니다.
     * @returns Number of matching rows. 조건에 맞는 행 수입니다.
     */
    count(prefix?: string): Promise<number>;

    /**
     * Reports aggregate object count and byte size of the catalog.
     * 카탈로그의 전체 객체 수와 총 바이트 크기를 보고합니다.
     *
     * @returns Totals across the whole catalog. 카탈로그 전체의 집계 값입니다.
     */
    stats(): Promise<AssetCatalogStats>;

    /**
     * Writes entries, overwriting existing rows with the same key.
     * 엔트리를 기록하며, 같은 키의 기존 행은 덮어씁니다.
     *
     * @param entries - Entries to write. 기록할 엔트리입니다.
     * @returns Number of written entries. 기록한 엔트리 수입니다.
     */
    upsert(entries: readonly AssetCatalogInput[]): Promise<number>;

    /**
     * Deletes the given keys. Missing keys are a no-op.
     * 주어진 키를 삭제합니다. 없는 키는 아무 동작도 하지 않습니다.
     *
     * @param keys - Keys to delete. 삭제할 키입니다.
     * @returns Number of removed rows; duplicate keys count once.
     *   삭제한 행 수입니다. 중복 키는 한 번만 셉니다.
     */
    remove(keys: readonly string[]): Promise<number>;

    /**
     * Replaces every catalog row inside `prefix` in one transaction.
     * `prefix` 범위의 카탈로그 행을 한 트랜잭션에서 교체합니다.
     *
     * The prefix is required and must not be empty. An empty prefix would delete
     * the whole catalog while leaving the mirror state behind, so full
     * replacement is exposed as {@link ISqlStorage.assetCatalog.replaceAll}
     * instead.
     * 접두사는 필수이며 비어 있을 수 없습니다. 빈 접두사는 미러 상태를 남긴 채
     * 카탈로그 전체를 삭제하므로, 전체 교체는
     * {@link ISqlStorage.assetCatalog.replaceAll}로 분리했습니다.
     *
     * @param prefix - Non-empty key prefix whose rows are replaced.
     *   행을 교체할 비어 있지 않은 키 접두사입니다.
     * @param entries - Entries to write after the prefix is cleared.
     *   접두사 구간을 비운 뒤 기록할 엔트리입니다.
     * @returns Number of written entries. 기록한 엔트리 수입니다.
     * @throws RangeError when `prefix` is empty. `prefix`가 비어 있으면 발생합니다.
     */
    replace(
      prefix: string,
      entries: readonly AssetCatalogInput[],
    ): Promise<number>;

    /**
     * Replaces the whole catalog with the given entries and records the mirror
     * state in the same operation.
     * 주어진 엔트리로 카탈로그 전체를 교체하고, 같은 작업에서 미러 상태를 기록합니다.
     *
     * Entries are written in batches rather than one transaction, so a large
     * bucket does not hold a pooled connection for the whole mirror.
     * 엔트리는 한 트랜잭션이 아니라 배치 단위로 기록되므로, 큰 버킷을
     * 미러링할 때 커넥션 풀을 오래 점유하지 않습니다.
     *
     * @param entries - Entries that should mirror the blob store exactly.
     *   블롭 저장소를 그대로 반영해야 하는 엔트리입니다.
     * @param sourceId - Identity of the mirrored blob store. Defaults to null.
     *   미러링한 블롭 저장소의 식별자입니다. 기본값은 null입니다.
     * @returns Number of written entries. 기록한 엔트리 수입니다.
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
