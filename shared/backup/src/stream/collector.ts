import type { DatabaseSettings } from "../../../protocol/domain/database.ts";
import type {
  SqlCharacterData,
  SqlChatData,
  SqlMessageData,
  SqlPluginData,
} from "../../../protocol/src/sqlCommitPayloadSchemas.ts";
import {
  NATIVE_BRANCH_GRAPHS_KEY,
  type PortableBranchGraph,
} from "../format/portableBranches.ts";
import {
  Fragment,
  Manifest,
  readParsedFragment,
  type BackupAuthorNoteData,
  type BackupModuleData,
  type BackupPresetData,
  type ParsedBackupRecord,
  type ParsedFragment,
} from "./databaseBackup.ts";

/**
 * Ensures an opaque setting or plugin-storage value can be serialized as JSON.
 * 불투명한 설정·플러그인 저장소 값이 JSON으로 직렬화 가능한지 검증한다.
 */
function requireSerializableValue(value: unknown, message: string): unknown {
  if (
    value === undefined ||
    typeof value === "function" ||
    typeof value === "symbol" ||
    typeof value === "bigint" ||
    (typeof value === "number" && !Number.isFinite(value))
  ) {
    throw new Error(message);
  }
  return value;
}

type PersistedRecordType = ParsedBackupRecord["type"];

type MetaRecord = Extract<ParsedBackupRecord, { type: "meta" }>;
type AuthorNoteEntry = Extract<ParsedBackupRecord, { type: "author-note" }>;
type SettingEntry = Extract<ParsedBackupRecord, { type: "setting" }>;
type PluginStorageEntry = Extract<ParsedBackupRecord, { type: "plugin-storage" }>;
type ModuleEntry = Extract<ParsedBackupRecord, { type: "module" }>;
type PluginEntry = Extract<ParsedBackupRecord, { type: "plugin" }>;
type PresetEntry = Extract<ParsedBackupRecord, { type: "preset" }>;
type CharacterEntry = Extract<ParsedBackupRecord, { type: "character" }>;
type ChatEntry = Extract<ParsedBackupRecord, { type: "chat" }>;
type BranchEntry = Extract<ParsedBackupRecord, { type: "branch" }>;
type MessageEntry = Extract<ParsedBackupRecord, { type: "message" }>;

/** Positioned entry buffered before sorting by its stream index. */
interface PositionedEntry<T> {
  position: number;
  value: T;
}

/** Message document assembled while collecting streamed message records. */
export type CollectedMessage = SqlMessageData & {
  chatId: string;
};

/** Plugin document assembled from streamed plugin metadata and script. */
export type CollectedPlugin = SqlPluginData & {
  script: string;
};

/** Chat draft assembled while collecting streamed chat records. */
export type CollectedChatDraft = SqlChatData & {
  id: string;
  message: CollectedMessage[];
  messageOffset: number;
  messageTotal: number;
  messagesLoaded: boolean;
  messagesFullyLoaded: boolean;
  detailsLoaded: boolean;
};

/** Character draft assembled while collecting streamed character records. */
export type CollectedCharacterDraft = SqlCharacterData & {
  chaId: string;
  chats: CollectedChatDraft[];
  detailsLoaded: boolean;
};

/** Branch link entry emitted in a collected portable branch graph. */
export interface CollectedBranchLink {
  messageId: string;
  position: number;
  parentMessageId: string | null;
  originBranchId: string;
}

/** Portable branch graph materialized for one collected chat. */
export interface CollectedBranchGraph extends PortableBranchGraph {
  branches: PortableBranchGraph["branches"];
  activeBranchId: string | null;
  messages: CollectedMessage[];
  links: CollectedBranchLink[];
}

/** Portable branch graphs keyed by chat ID. */
export type CollectedBranchGraphMap = Record<string, CollectedBranchGraph>;

/** Materialized portable database snapshot returned by the collector. */
export interface CollectedPortableDatabase {
  characters: CollectedCharacterDraft[];
  modules: BackupModuleData[];
  plugins?: CollectedPlugin[];
  botPresets: BackupPresetData[];
  botPresetsId: number;
  globalAuthorNotes?: BackupAuthorNoteData[];
  globalAuthorNoteSettings?: { allowScriptWrite: boolean };
  pluginCustomStorage: DatabaseSettings["pluginCustomStorage"];
  [NATIVE_BRANCH_GRAPHS_KEY]: CollectedBranchGraphMap;
}

/** Link payload buffered for a chat's branch graph. */
interface PendingGraphLink {
  messageId: string;
  position: number;
  parentMessageId?: string;
  originBranchId: string;
}

interface PendingCharacter {
  position: number;
  value: CollectedCharacterDraft;
  chats: PositionedEntry<CollectedChatDraft>[];
}

interface PendingGraph {
  branches: PortableBranchGraph["branches"];
  activeBranchId?: string;
  messages: PositionedEntry<CollectedMessage>[];
  links: PositionedEntry<PendingGraphLink>[];
}

/** Insertion-ordered key/value table supporting O(1) overwrite without copying. */
class KeyValueEntries {
  private readonly indexByKey = new Map<string, number>();
  private readonly entries: Array<[string, unknown]> = [];

  set(key: string, value: unknown): void {
    const existing = this.indexByKey.get(key);
    if (existing !== undefined) {
      this.entries[existing] = [key, value];
      return;
    }
    this.indexByKey.set(key, this.entries.length);
    this.entries.push([key, value]);
  }

  get(key: string): unknown {
    const index = this.indexByKey.get(key);
    return index === undefined ? undefined : this.entries[index][1];
  }

  toObject(): DatabaseSettings["pluginCustomStorage"] {
    return Object.fromEntries(this.entries);
  }
}

const RECORD_TYPES: PersistedRecordType[] = [
  "meta",
  "author-note",
  "author-note-settings",
  "setting",
  "plugin-storage",
  "plugin",
  "module",
  "preset",
  "character",
  "chat",
  "branch",
  "active-branch",
  "message",
];

function increment(
  counts: Partial<Record<PersistedRecordType, number>>,
  type: PersistedRecordType,
): void {
  counts[type] = (counts[type] ?? 0) + 1;
}

function requireNonNegativePosition(position: number, label: string): void {
  if (!Number.isSafeInteger(position) || position < 0) {
    throw new Error(`Invalid streamed ${label} position`);
  }
}

/**
 * Returns entries sorted by their numeric stream position.
 * 숫자 스트림 위치 순으로 정렬된 엔트리 값을 반환한다.
 */
function sortPositionedEntries<T>(entries: PositionedEntry<T>[]): T[] {
  return [...entries]
    .sort((left, right) => left.position - right.position)
    .map((entry) => entry.value);
}

/**
 * Aggregate fallback collector for streamed portable-database backups.
 *
 * Validates bounded fragments/manifest and reconstructs the full portable
 * database in memory. This deliberately materializes the reconstructed
 * database — use it only on hosts without a bounded streaming-restore
 * session; SQL backends that implement `beginPortableDatabaseStreamRestore`
 * consume fragments through that bounded path instead. No payload copies
 * beyond the reconstructed aggregate itself are made.
 */
export class PortableDatabaseStreamCollector {
  private readonly settings = new KeyValueEntries();
  private readonly pluginStorage = new KeyValueEntries();
  private readonly characters = new Map<string, PendingCharacter>();
  private readonly chats = new Set<string>();
  private readonly graphs = new Map<string, PendingGraph>();
  private readonly fragments = new Set<number>();
  private readonly counts: Partial<Record<PersistedRecordType, number>> = {};
  private readonly presetIds: string[] = [];
  private readonly authorNotes: BackupAuthorNoteData[] = [];
  private readonly moduleEntries: PositionedEntry<BackupModuleData>[] = [];
  private readonly pluginEntries: PositionedEntry<CollectedPlugin>[] = [];
  private readonly presetEntries: PositionedEntry<BackupPresetData>[] = [];
  private authorNoteSettings: { allowScriptWrite: boolean } | null = null;
  private totalRecords = 0;
  private sourceRevision: number | null = null;
  private manifest: Manifest | null = null;

  private graph(chatId: string): PendingGraph {
    if (!this.chats.has(chatId)) {
      throw new Error(`Streamed branch graph has no chat ${chatId}`);
    }

    let graph = this.graphs.get(chatId);
    if (!graph) {
      graph = { branches: [], messages: [], links: [] };
      this.graphs.set(chatId, graph);
    }
    return graph;
  }

  private addRecord(record: ParsedBackupRecord): void {
    increment(this.counts, record.type);
    this.totalRecords++;
    this.addDatabaseRecord(record);
  }

  private addMetaRecord(record: MetaRecord): void {
    if (this.sourceRevision !== null) {
      throw new Error("Duplicate streaming database metadata");
    }

    if (!Number.isSafeInteger(record.revision) || record.revision < 0) {
      throw new Error("Invalid streaming database metadata");
    }

    this.sourceRevision = record.revision;
  }

  private addAuthorNoteRecord(record: AuthorNoteEntry): void {
    this.authorNotes.push(record.data);
  }

  private addSettingRecord(record: SettingEntry): void {
    const value = requireSerializableValue(
      record.value,
      "Invalid streamed setting value",
    );
    this.settings.set(record.key, value);
  }

  private addPluginStorageRecord(record: PluginStorageEntry): void {
    const value = requireSerializableValue(
      record.value,
      "Invalid streamed plugin storage value",
    );
    this.pluginStorage.set(record.key, value);
  }

  private addModuleRecord(record: ModuleEntry): void {
    requireNonNegativePosition(record.position, "module");
    this.moduleEntries.push({ position: record.position, value: record.data });
  }

  private addPluginRecord(record: PluginEntry): void {
    requireNonNegativePosition(record.position, "plugin");
    this.pluginEntries.push({
      position: record.position,
      value: { ...record.data, script: record.script },
    });
  }

  private addPresetRecord(record: PresetEntry): void {
    requireNonNegativePosition(record.position, "preset");
    this.presetEntries.push({ position: record.position, value: record.data });
    this.presetIds[record.position] = record.id;
  }

  private addCharacterRecord(record: CharacterEntry): void {
    requireNonNegativePosition(record.position, "character");
    if (this.characters.has(record.id)) {
      throw new Error(`Duplicate streamed character ${record.id}`);
    }

    this.characters.set(record.id, {
      position: record.position,
      value: {
        ...record.data,
        chaId: record.id,
        chats: [],
        detailsLoaded: true,
      },
      chats: [],
    });
  }

  private addChatRecord(record: ChatEntry): void {
    requireNonNegativePosition(record.position, "chat");
    const owner = this.characters.get(record.characterId);
    if (!owner) {
      throw new Error(`Streamed chat has no character ${record.characterId}`);
    }

    if (this.chats.has(record.id)) {
      throw new Error(`Duplicate streamed chat ${record.id}`);
    }

    this.chats.add(record.id);
    owner.chats.push({
      position: record.position,
      value: {
        ...record.data,
        id: record.id,
        message: [],
        messageOffset: 0,
        messageTotal: 0,
        messagesLoaded: true,
        messagesFullyLoaded: true,
        detailsLoaded: true,
      },
    });
  }

  private addBranchRecord(record: BranchEntry): void {
    this.graph(record.chatId).branches.push({
      ...record.data,
      createdAt: record.data.createdAt ?? 0,
    });
  }

  private addMessageRecord(record: MessageEntry): void {
    requireNonNegativePosition(record.position, "message");
    const graph = this.graph(record.chatId);
    graph.messages.push({
      position: record.position,
      value: { ...record.data, chatId: record.id },
    });
    graph.links.push({
      position: record.position,
      value: {
        messageId: record.id,
        position: record.position,
        parentMessageId: record.parentMessageId,
        originBranchId: record.originBranchId,
      },
    });
  }

  private addDatabaseRecord(record: ParsedBackupRecord): void {
    switch (record.type) {
      case "meta":
        this.addMetaRecord(record);
        break;
      case "author-note":
        this.addAuthorNoteRecord(record);
        break;
      case "author-note-settings":
        this.authorNoteSettings = {
          allowScriptWrite: record.allowScriptWrite,
        };
        break;
      case "setting":
        this.addSettingRecord(record);
        break;
      case "plugin-storage":
        this.addPluginStorageRecord(record);
        break;
      case "module":
        this.addModuleRecord(record);
        break;
      case "plugin":
        this.addPluginRecord(record);
        break;
      default:
        this.addGraphRecord(record);
    }
  }

  private addGraphRecord(record: ParsedBackupRecord): void {
    switch (record.type) {
      case "preset":
        this.addPresetRecord(record);
        break;
      case "character":
        this.addCharacterRecord(record);
        break;
      case "chat":
        this.addChatRecord(record);
        break;
      case "branch":
        this.addBranchRecord(record);
        break;
      case "active-branch":
        this.graph(record.chatId).activeBranchId = record.branchId;
        break;
      case "message":
        this.addMessageRecord(record);
        break;
    }
  }

  addFragment(fragment: Fragment): void {
    const parsed: ParsedFragment | null = readParsedFragment(fragment);
    if (!parsed) throw new Error("Invalid streaming database fragment");
    if (this.fragments.has(parsed.index)) {
      throw new Error(`Duplicate streaming database fragment ${parsed.index}`);
    }

    this.fragments.add(parsed.index);
    for (const record of parsed.records) this.addRecord(record);
  }

  setManifest(manifest: Manifest): void {
    if (this.manifest) throw new Error("Duplicate streaming database manifest");
    const parsed: Manifest | null = Manifest.read(manifest);
    if (!parsed) throw new Error("Unsupported streaming database manifest");
    this.manifest = parsed;
  }

  private requireManifestCompleteness(manifest: Manifest): void {
    if (
      manifest.totalFragments !== this.fragments.size ||
      manifest.totalRecords !== this.totalRecords
    ) {
      throw new Error(
        `Streaming database is incomplete (${this.fragments.size}/${manifest.totalFragments} fragments, ${this.totalRecords}/${manifest.totalRecords} records)`,
      );
    }

    for (let index = 1; index <= manifest.totalFragments; index++) {
      if (!this.fragments.has(index)) {
        throw new Error(`Streaming database fragment ${index} is missing`);
      }
    }
  }

  private requireRecordCounts(manifest: Manifest): void {
    for (const type of RECORD_TYPES) {
      if ((manifest.counts[type] ?? 0) !== (this.counts[type] ?? 0)) {
        throw new Error(`Streaming database ${type} count does not match`);
      }
    }
  }

  private requireGraphsPresent(): void {
    for (const chatId of this.chats) {
      const graph = this.graphs.get(chatId);
      if (!graph || graph.branches.length === 0) {
        throw new Error(`Streaming branch graph is missing for chat ${chatId}`);
      }
    }
  }

  private serializeGraph(graph: PendingGraph): CollectedBranchGraph {
    return {
      branches: graph.branches,
      activeBranchId: graph.activeBranchId ?? null,
      messages: sortPositionedEntries(graph.messages),
      links: sortPositionedEntries(graph.links).map((link) => ({
        messageId: link.messageId,
        position: link.position,
        parentMessageId: link.parentMessageId ?? null,
        originBranchId: link.originBranchId,
      })),
    };
  }

  private buildCharacters(): CollectedCharacterDraft[] {
    return [...this.characters.values()]
      .sort((left, right) => left.position - right.position)
      .map((entry) => {
        entry.value.chats = sortPositionedEntries(entry.chats);
        return entry.value;
      });
  }

  private buildBranchGraphs(): CollectedBranchGraphMap {
    const branchGraphs: CollectedBranchGraphMap = {};
    for (const [chatId, graph] of this.graphs) {
      branchGraphs[chatId] = this.serializeGraph(graph);
    }
    return branchGraphs;
  }

  private materializeDatabase(): CollectedPortableDatabase {
    const activePresetId = this.settings.get("activeBotPresetId");
    const botPresetsId =
      typeof activePresetId === "string"
        ? Math.max(0, this.presetIds.indexOf(activePresetId))
        : 0;
    const snapshot: CollectedPortableDatabase = {
      ...this.settings.toObject(),
      characters: this.buildCharacters(),
      modules: sortPositionedEntries(this.moduleEntries),
      botPresets: sortPositionedEntries(this.presetEntries),
      botPresetsId,
      pluginCustomStorage: this.pluginStorage.toObject(),
      [NATIVE_BRANCH_GRAPHS_KEY]: this.buildBranchGraphs(),
    };
    if (this.authorNotes.length > 0) {
      snapshot.globalAuthorNotes = this.authorNotes;
    }
    if (this.authorNoteSettings !== null) {
      snapshot.globalAuthorNoteSettings = this.authorNoteSettings;
    }
    if (this.counts.plugin) {
      snapshot.plugins = sortPositionedEntries(this.pluginEntries);
    }
    return snapshot;
  }

  finish(): CollectedPortableDatabase {
    const manifest = this.manifest;
    if (!manifest) throw new Error("Streaming database manifest is missing");
    this.requireManifestCompleteness(manifest);

    if (this.sourceRevision !== manifest.revision) {
      throw new Error("Streaming database revision does not match");
    }

    this.requireRecordCounts(manifest);
    this.requireGraphsPresent();
    return this.materializeDatabase();
  }
}
