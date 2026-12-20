import type { ChatFields } from "../../protocol/domain/chat.ts";
import type { botPreset, Message } from "../../protocol/domain/database.ts";
import type { Database } from "../../protocol/domain/legacy/database.ts";
import type { LegacyBackupSqlRecord } from "../../backup/src/legacyRecords.ts";

export type SqlBackendKind =
  "node" | "web-sqlite" | "tauri-sqlite" | "capacitor-sqlite";

/** Lightweight metadata only; reading this must not enumerate domain records. */
export interface State {
  revision: number;
  initialized: boolean;
}

export interface SqlDatabaseSnapshotResult {
  revision: number;
  /** Legacy aggregate export for compatibility; persona mirrors may be absent. */
  database: Database | null;
}

export interface SqlStorageSyncSummary {
  revision: number;
  initialized: boolean;
  records: {
    settings: number;
    characters: number;
    chats: number;
    messages: number;
    total: number;
  };
}

export interface SqlMessagePage {
  messages: Message[];
  offset: number;
  total: number;
  hasMore: boolean;
}

export type SqlChatBranchReason = "root" | "manual" | "reroll";

/** Lightweight branch metadata. Branch messages are loaded separately. */
export interface SqlChatBranchSummary {
  id: string;
  chatId: string;
  parentBranchId?: string;
  forkMessageId?: string;
  headMessageId?: string;
  reason: SqlChatBranchReason;
  createdAt: number;
}

export interface SqlChatBranchGraphLink {
  messageId: string;
  position?: number;
  parentMessageId?: string;
  originBranchId: string;
}

export interface SqlChatBranchGraphData {
  branches: SqlChatBranchSummary[];
  activeBranchId?: string;
  messages: Message[];
  links: SqlChatBranchGraphLink[];
}

export interface SqlChatBranchGraphPage extends SqlChatBranchGraphData {
  offset: number;
  total: number;
  hasMore: boolean;
}

export interface SqlCreateChatBranchInput {
  id: string;
  chatId: string;
  parentBranchId?: string;
  forkMessageId?: string;
  reason: Exclude<SqlChatBranchReason, "root">;
  createdAt: number;
}

/** Lightweight list row; image is an asset reference, never loaded image data. */
export interface SqlCharacterListItem {
  chaId: string;
  position: number;
  name: string;
  image: string | null;
  type: "character" | "group";
  /** Soft-delete timestamp; absent or null when the character is not trashed. */
  trashTime?: number | null;
  /** Last interaction timestamp; used for recency sorting. */
  lastInteraction?: number | null;
}

/**
 * Chat list row: identity, order and the light metadata the chat sidebars
 * render. Never carries messages or other large {@link ChatFields} values.
 */
export type SqlChatListItem = Pick<
  ChatFields,
  "id" | "position" | "name" | "folderId" | "lastDate"
>;

export interface RecentChat {
  characterId: string;
  characterName: string;
  characterImage: string | null;
  characterType: "character" | "group";
  chatId: string;
  chatPosition: number;
  chatName: string;
  folderId: string | null;
  lastDate: number | null;
  lastMessage: string;
}

export type StoredBotPreset = botPreset & { id: string };

export interface BotPresetSummary {
  id: string;
  position: number;
  name: string;
  image: string;
  apiType: string;
  aiModel: string;
  hash: string;
}

/**
 * One record of a portable backup restore queue.
 *
 * Records are self-describing: each one names its own kind and carries the data
 * needed to write it, so the storage backend can apply them without the original
 * backup file.
 * 포터블 백업 복원 큐의 레코드 하나입니다. 레코드는 자기 서술적이어서 각자 종류를
 * 밝히고 기록에 필요한 데이터를 함께 담습니다. 따라서 저장소 백엔드는 원본 백업
 * 파일 없이도 레코드를 적용할 수 있습니다.
 */
export type RestoreRecord =
  LegacyBackupSqlRecord | { type: "cold-storage"; key: string; value: string };

/**
 * Progress reported while staged restore records are applied.
 * 스테이징된 복원 레코드를 적용하는 동안 보고되는 진행 상황입니다.
 */
export interface RestoreApplyProgress {
  /** `applying` writes records; `committing` is the final revision bump. */
  phase: "applying" | "committing";
  applied: number;
  total: number;
}

/** Outcome of one restore apply run. 복원 적용 실행 한 번의 결과입니다. */
export interface RestoreApplyResult {
  /** Revision after the last applied batch. 마지막 배치 적용 이후의 리비전입니다. */
  revision: number;
  applied: number;
  total: number;
}

/** Remaining work of a restore queue. 복원 큐의 남은 작업량입니다. */
export interface RestoreStagingStatus {
  /** Records still waiting to be applied. 아직 적용되지 않은 레코드 수입니다. */
  staged: number;
  /** Records applied by earlier runs. 이전 실행에서 적용된 레코드 수입니다. */
  applied: number;
  /** Records appended since `begin()`. `begin()` 이후 추가된 레코드 수입니다. */
  total: number;
  /** Source revision declared by the backup. 백업이 선언한 원본 리비전입니다. */
  sourceRevision: number;
}

/**
 * One entry handed to the catalog when the external blob store is indexed.
 * 외부 블롭 저장소를 색인할 때 카탈로그에 넘기는 항목 하나입니다.
 */
export interface AssetCatalogInput {
  /** Blob key, for example `assets/thumbnail/uuid.webp`. */
  key: string;
  /**
   * Byte size reported by the blob store. Omit when the backend cannot report it.
   * 블롭 저장소가 보고한 바이트 크기입니다. 백엔드가 알 수 없으면 생략합니다.
   */
  size?: number | null;
  /**
   * Opaque version tag from the blob store. Omit when the backend cannot report it.
   * 블롭 저장소의 불투명한 버전 태그입니다. 백엔드가 알 수 없으면 생략합니다.
   */
  etag?: string | null;
}

/**
 * One catalog row as read back from SQL.
 * SQL에서 읽어온 카탈로그 행 하나입니다.
 */
export interface AssetCatalogEntry {
  key: string;
  size: number | null;
  etag: string | null;
  /** Epoch milliseconds of the last catalog write for this key, or null when unrecorded. */
  updatedAt: number | null;
}

/**
 * Bounded slice of the catalog. The full key list is never materialized.
 * 카탈로그의 범위가 제한된 구간입니다. 전체 키 목록은 만들어지지 않습니다.
 */
export interface AssetCatalogPage {
  entries: AssetCatalogEntry[];
  offset: number;
  total: number;
  hasMore: boolean;
}

/**
 * Whether the catalog mirrors the whole blob store, and which store it mirrors.
 * 카탈로그가 블롭 저장소 전체를 반영하는지, 그리고 어느 저장소인지를 나타냅니다.
 */
export interface AssetCatalogState {
  initialized: boolean;
  /**
   * Identity of the mirrored blob store (vendor, endpoint, bucket, scope).
   * 미러링한 블롭 저장소의 식별자입니다(벤더, 엔드포인트, 버킷, 범위).
   */
  sourceId: string | null;
  /** Epoch milliseconds of the last full mirror, or null when never mirrored. */
  syncedAt: number | null;
}

/**
 * Aggregate catalog counters used by the storage explorer.
 * 저장소 탐색기가 사용하는 카탈로그 집계 값입니다.
 */
export interface AssetCatalogStats {
  totalObjects: number;
  totalSizeBytes: number;
}


// Internal re-export hub: keeps the sibling contract/admin modules free of
// direct protocol imports while preserving the public surface of sqlStorage.
export type {
  Chat,
  ChatFields,
  ChatFolder,
  ChatFolderUpdate,
  ExactChatUpdate,
} from "../../protocol/domain/chat.ts";
export type { Message, botPreset, customscript } from "../../protocol/domain/database.ts";
export type { Database } from "../../protocol/domain/legacy/database.ts";
export type {
  GroupChat,
  GroupChatFields,
  GroupChatUpdate,
} from "../../protocol/domain/groupChat.ts";
export type {
  AuthorNote,
  AuthorNoteFields,
  AuthorNoteUpdate,
} from "../../protocol/domain/authorNote.ts";
export type {
  Persona,
  PersonaFields,
  PersonaUpdate,
} from "../../protocol/domain/persona.ts";
export type {
  Preset,
  PresetFields,
  PresetUpdate,
} from "../../protocol/domain/preset.ts";
export type { LorebookFields, LorebookUpdate } from "../../protocol/domain/lorebook.ts";
export type { Module, ModuleFields, ModuleUpdate } from "../../protocol/domain/module.ts";
export type { PromptFields, PromptUpdate } from "../../protocol/domain/prompt.ts";
export type { SettingFields } from "../../protocol/domain/setting.ts";
export type { PluginStorageValue } from "../../protocol/domain/pluginTypes.ts";
export type { IPluginStorage } from "../../protocol/domain/pluginStorage.ts";
export type { SqlCommit, SqlCommitResult } from "../../protocol/src/sqlCommit.ts";
export type { LegacyBackupSqlRecord } from "../../backup/src/legacyRecords.ts";
export type {
  NodePostgresRevision,
  NodePostgresRevisionDetails,
  NodePostgresRevisionDiff,
  NodePostgresRestorePreview,
  NodePostgresMessageSearchResult,
  NodePostgresTokenUsage,
  NodePostgresCharacterSearchResult,
  NodePostgresBotChatStats,
  NodePostgresTableInfo,
  NodePostgresTableData,
} from "../../protocol/databaseApi.ts";
export type {
  NodePostgresServerConfig,
  NodePostgresServerConfigUpdate,
  SqlVendorConnectionParams,
} from "../../protocol/storageConfig.ts";
export type {
  Character,
  CharacterFields,
  CharacterUpdate,
} from "../../protocol/domain/character.ts";
