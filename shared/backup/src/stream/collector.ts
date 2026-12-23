import { NATIVE_BRANCH_GRAPHS_KEY } from "../format/portableBranches.ts";
import { parseJsonShape, parsePlainObject } from "../format/jsonShape.ts";
import { Fragment, Manifest, type BackupRecord } from "./databaseBackup.ts";
import type { JsonObject, JsonValue } from "../../../protocol/json.ts";

type PersistedRecord = BackupRecord;
type PersistedRecordType = PersistedRecord["type"];

type MetaRecord = Extract<PersistedRecord, { type: "meta" }>;
type AuthorNoteEntry = Extract<PersistedRecord, { type: "author-note" }>;
type SettingEntry = Extract<PersistedRecord, { type: "setting" }>;
type PluginStorageEntry = Extract<PersistedRecord, { type: "plugin-storage" }>;
type ModuleEntry = Extract<PersistedRecord, { type: "module" }>;
type PluginEntry = Extract<PersistedRecord, { type: "plugin" }>;
type PresetEntry = Extract<PersistedRecord, { type: "preset" }>;
type CharacterEntry = Extract<PersistedRecord, { type: "character" }>;
type ChatEntry = Extract<PersistedRecord, { type: "chat" }>;
type BranchEntry = Extract<PersistedRecord, { type: "branch" }>;
type MessageEntry = Extract<PersistedRecord, { type: "message" }>;

/** Position/value pair buffered before sorting. */
type PendingValueEntry = { position: number; value: JsonValue };

/** Chat draft assembled while collecting streamed chat records. */
type CollectedChatDraft = {
  id: string;
  message: JsonValue[];
  messageOffset: number;
  messageTotal: number;
  messagesLoaded: boolean;
  messagesFullyLoaded: boolean;
  detailsLoaded: boolean;
};

/** Character draft assembled while collecting streamed character records. */
type CollectedCharacterDraft = {
  chaId: string;
  chats: CollectedChatDraft[];
  detailsLoaded: boolean;
};

/** Link payload buffered for a chat's branch graph. */
type PendingGraphLink = {
  messageId: string;
  position: number;
  parentMessageId?: string;
  originBranchId: string;
};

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
) {
  counts[type] = (counts[type] ?? 0) + 1;
}

const RECORD_TYPE_STRINGS: readonly string[] = RECORD_TYPES;

function requireSupportedRecord(record: unknown): void {
  if (
    !record ||
    typeof record !== "object" ||
    !("type" in record) ||
    typeof record.type !== "string" ||
    !RECORD_TYPE_STRINGS.includes(record.type)
  ) {
    throw new Error("Invalid streaming database record");
  }
}

function requireNonNegativePosition(position: number, label: string): void {
  if (!Number.isSafeInteger(position) || position < 0) {
    throw new Error(`Invalid streamed ${label} position`);
  }
}

/** Deep JSON validation; a JSON null payload stays valid. */
function parseJsonValueOrThrow(value: unknown, message: string): JsonValue {
  const parsed = parseJsonShape(value);
  if (parsed === null && value !== null) throw new Error(message);
  return parsed;
}

/** Deep JSON-object validation, or null when the value is not an object. */
function parseJsonObjectValue(value: unknown): JsonObject | null {
  const plain = parsePlainObject(value);
  if (!plain) return null;
  const parsed = parseJsonShape(plain);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  return parsed;
}

interface PendingCharacter {
  position: number;
  value: CollectedCharacterDraft;
  chats: Array<{ position: number; value: CollectedChatDraft }>;
}

interface PendingGraph {
  branches: JsonObject[];
  activeBranchId?: string;
  messages: Array<{ position: number; value: JsonObject }>;
  links: Array<{ position: number; value: PendingGraphLink }>;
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
  private readonly database: JsonObject = {};
  private readonly characters = new Map<string, PendingCharacter>();
  private readonly chats = new Set<string>();
  private readonly graphs = new Map<string, PendingGraph>();
  private readonly fragments = new Set<number>();
  private readonly counts: Partial<Record<PersistedRecordType, number>> = {};
  private readonly presetIds: string[] = [];
  private readonly moduleEntries: PendingValueEntry[] = [];
  private readonly pluginEntries: PendingValueEntry[] = [];
  private readonly presetEntries: PendingValueEntry[] = [];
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

  private addRecord(record: PersistedRecord): void {
    requireSupportedRecord(record);
    increment(this.counts, record.type);
    this.totalRecords++;
    this.addDatabaseRecord(record);
  }

  private addMetaRecord(record: MetaRecord): void {
    if (this.sourceRevision !== null) {
      throw new Error("Duplicate streaming database metadata");
    }

    const formatVersion: unknown = record.formatVersion;
    if (
      formatVersion !== 1 ||
      !Number.isSafeInteger(record.revision) ||
      record.revision < 0
    ) {
      throw new Error("Invalid streaming database metadata");
    }

    this.sourceRevision = record.revision;
  }

  private addAuthorNoteRecord(record: AuthorNoteEntry): void {
    const notes = this.database.globalAuthorNotes;
    const noteList = Array.isArray(notes) ? notes : [];
    noteList.push(record.data);
    this.database.globalAuthorNotes = noteList;
  }

  private addSettingRecord(record: SettingEntry): void {
    const value = parseJsonValueOrThrow(record.value, "Invalid streamed setting value");
    this.database[record.key] = value;
  }

  private addPluginStorageRecord(record: PluginStorageEntry): void {
    const storage = this.database.pluginCustomStorage;
    const pluginStorage = parseJsonObjectValue(storage) ?? {};
    const value = parseJsonValueOrThrow(
      record.value,
      "Invalid streamed plugin storage value",
    );
    pluginStorage[record.key] = value;
    this.database.pluginCustomStorage = pluginStorage;
  }

  private addModuleRecord(record: ModuleEntry): void {
    requireNonNegativePosition(record.position, "module");
    const value = parseJsonValueOrThrow(record.data, "Invalid streamed module data");
    this.moduleEntries.push({ position: record.position, value });
  }

  private addPluginRecord(record: PluginEntry): void {
    requireNonNegativePosition(record.position, "plugin");
    const data = parseJsonObjectValue(record.data);
    if (data === null) throw new Error("Invalid streamed plugin data");
    this.pluginEntries.push({
      position: record.position,
      value: { ...data, script: record.script },
    });
  }

  private addPresetRecord(record: PresetEntry): void {
    requireNonNegativePosition(record.position, "preset");
    const value = parseJsonValueOrThrow(record.data, "Invalid streamed preset data");
    this.presetEntries.push({ position: record.position, value });
    this.presetIds[record.position] = record.id;
  }

  private addCharacterRecord(record: CharacterEntry): void {
    requireNonNegativePosition(record.position, "character");
    if (this.characters.has(record.id)) {
      throw new Error(`Duplicate streamed character ${record.id}`);
    }

    const data = parseJsonObjectValue(record.data);
    if (data === null) throw new Error("Invalid streamed character data");
    this.characters.set(record.id, {
      position: record.position,
      value: {
        ...data,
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

    const data = parseJsonObjectValue(record.data);
    if (data === null) throw new Error("Invalid streamed chat data");
    this.chats.add(record.id);
    owner.chats.push({
      position: record.position,
      value: {
        ...data,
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
    const data = parseJsonObjectValue(record.data);
    if (data === null) throw new Error("Invalid streamed branch data");
    this.graph(record.chatId).branches.push(data);
  }

  private addMessageRecord(record: MessageEntry): void {
    requireNonNegativePosition(record.position, "message");
    const data = parseJsonObjectValue(record.data);
    if (data === null) throw new Error("Invalid streamed message data");
    const graph = this.graph(record.chatId);
    graph.messages.push({
      position: record.position,
      value: { ...data, chatId: record.id },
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

  private addDatabaseRecord(record: PersistedRecord): void {
    switch (record.type) {
      case "meta":
        this.addMetaRecord(record);
        break;
      case "author-note":
        this.addAuthorNoteRecord(record);
        break;
      case "author-note-settings":
        this.database.globalAuthorNoteSettings = {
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

  private addGraphRecord(record: PersistedRecord): void {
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
    const parsed: Fragment | null = Fragment.read(fragment);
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

  private serializeGraph(graph: PendingGraph): JsonObject {
    return {
      branches: graph.branches,
      activeBranchId: graph.activeBranchId ?? null,
      messages: graph.messages
        .sort((left, right) => left.position - right.position)
        .map((entry) => entry.value),
      links: graph.links
        .sort((left, right) => left.position - right.position)
        .map((entry) => ({
          messageId: entry.value.messageId,
          position: entry.value.position,
          parentMessageId: entry.value.parentMessageId ?? null,
          originBranchId: entry.value.originBranchId,
        })),
    };
  }

  private materializeDatabase(): void {
    this.database.characters = [...this.characters.values()]
      .sort((left, right) => left.position - right.position)
      .map((entry) => {
        entry.value.chats = entry.chats
          .sort((left, right) => left.position - right.position)
          .map((chat) => chat.value);
        return entry.value;
      });
    const sortEntries = (entries: PendingValueEntry[]): JsonValue[] =>
      [...entries]
        .sort((left, right) => left.position - right.position)
        .map((entry) => entry.value);
    this.database.modules = sortEntries(this.moduleEntries);
    if (this.counts.plugin) {
      this.database.plugins = sortEntries(this.pluginEntries);
    }

    this.database.botPresets = sortEntries(this.presetEntries);
    const activePresetId = this.database.activeBotPresetId;
    this.database.botPresetsId =
      typeof activePresetId === "string"
        ? Math.max(0, this.presetIds.indexOf(activePresetId))
        : 0;
    const pluginStorage = this.database.pluginCustomStorage;
    this.database.pluginCustomStorage = parseJsonObjectValue(pluginStorage) ?? {};
    this.database[NATIVE_BRANCH_GRAPHS_KEY] = Object.fromEntries(
      [...this.graphs].map(([chatId, graph]) => [
        chatId,
        this.serializeGraph(graph),
      ]),
    );
  }

  finish(): JsonObject {
    const manifest = this.manifest;
    if (!manifest) throw new Error("Streaming database manifest is missing");
    this.requireManifestCompleteness(manifest);

    if (this.sourceRevision !== manifest.revision) {
      throw new Error("Streaming database revision does not match");
    }

    this.requireRecordCounts(manifest);
    this.requireGraphsPresent();
    this.materializeDatabase();
    return this.database;
  }
}