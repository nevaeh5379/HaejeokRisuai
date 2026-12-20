import { NATIVE_BRANCH_GRAPHS_KEY } from "../portableBranches.ts";
import { Fragment, Manifest, type BackupRecord } from "./databaseBackup.ts";
import type { JsonObject, JsonValue } from "../../../protocol/json.ts";

type PersistedRecord = BackupRecord;
type PersistedRecordType = PersistedRecord["type"];

/** Author-note payload of a streamed record. */
type AuthorNoteRecord = Extract<
  BackupRecord,
  { type: "author-note" }
>["data"];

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

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Deep JSON-shape guard for streamed record payloads. */
function isJsonValue(value: unknown): value is JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return true;
  }
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (typeof value === "object") {
    return Object.values(value).every(isJsonValue);
  }
  return false;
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
    const candidate: unknown = record;
    if (
      !candidate ||
      typeof candidate !== "object" ||
      !("type" in candidate) ||
      typeof candidate.type !== "string" ||
      !RECORD_TYPE_STRINGS.includes(candidate.type)
    ) {
      throw new Error("Invalid streaming database record");
    }

    increment(this.counts, record.type);
    this.totalRecords++;
    switch (record.type) {
      case "meta": {
        if (this.sourceRevision !== null) {
          throw new Error("Duplicate streaming database metadata");
        }

        const recordFormatVersion: unknown = record.formatVersion;
        if (
          recordFormatVersion !== 1 ||
          !Number.isSafeInteger(record.revision) ||
          record.revision < 0
        ) {
          throw new Error("Invalid streaming database metadata");
        }

        this.sourceRevision = record.revision;
        break;
      }
      case "author-note": {
        const notes = this.database.globalAuthorNotes;
        const noteList = Array.isArray(notes) ? notes : [];
        noteList.push(record.data);
        this.database.globalAuthorNotes = noteList;
        break;
      }
      case "author-note-settings":
        this.database.globalAuthorNoteSettings = {
          allowScriptWrite: record.allowScriptWrite,
        };
        break;
      case "setting": {
        const value = record.value;
        if (!isJsonValue(value)) {
          throw new Error("Invalid streamed setting value");
        }
        this.database[record.key] = value;
        break;
      }
      case "plugin-storage": {
        const storage = this.database.pluginCustomStorage;
        const pluginStorage = isJsonObject(storage) ? storage : {};
        const value = record.value;
        if (!isJsonValue(value)) {
          throw new Error("Invalid streamed plugin storage value");
        }
        pluginStorage[record.key] = value;
        this.database.pluginCustomStorage = pluginStorage;
        break;
      }
      case "module": {
        if (!Number.isSafeInteger(record.position) || record.position < 0) {
          throw new Error("Invalid streamed module position");
        }

        const value = record.data;
        if (!isJsonValue(value)) {
          throw new Error("Invalid streamed module data");
        }
        this.moduleEntries.push({ position: record.position, value });
        break;
      }
      case "plugin": {
        if (!Number.isSafeInteger(record.position) || record.position < 0) {
          throw new Error("Invalid streamed plugin position");
        }

        const data = record.data;
        if (!isJsonObject(data)) {
          throw new Error("Invalid streamed plugin data");
        }
        this.pluginEntries.push({
          position: record.position,
          value: { ...data, script: record.script },
        });
        break;
      }
      case "preset": {
        if (!Number.isSafeInteger(record.position) || record.position < 0) {
          throw new Error("Invalid streamed preset position");
        }

        const value = record.data;
        if (!isJsonValue(value)) {
          throw new Error("Invalid streamed preset data");
        }
        this.presetEntries.push({ position: record.position, value });
        this.presetIds[record.position] = record.id;
        break;
      }
      case "character": {
        if (!Number.isSafeInteger(record.position) || record.position < 0) {
          throw new Error("Invalid streamed character position");
        }

        if (this.characters.has(record.id)) {
          throw new Error(`Duplicate streamed character ${record.id}`);
        }

        const data = record.data;
        if (!isJsonObject(data)) {
          throw new Error("Invalid streamed character data");
        }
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
        break;
      }
      case "chat": {
        if (!Number.isSafeInteger(record.position) || record.position < 0) {
          throw new Error("Invalid streamed chat position");
        }

        const owner = this.characters.get(record.characterId);
        if (!owner) {
          throw new Error(
            `Streamed chat has no character ${record.characterId}`,
          );
        }

        if (this.chats.has(record.id)) {
          throw new Error(`Duplicate streamed chat ${record.id}`);
        }

        const data = record.data;
        if (!isJsonObject(data)) {
          throw new Error("Invalid streamed chat data");
        }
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
        break;
      }
      case "branch": {
        const data = record.data;
        if (!isJsonObject(data)) {
          throw new Error("Invalid streamed branch data");
        }
        this.graph(record.chatId).branches.push(data);
        break;
      }
      case "active-branch":
        this.graph(record.chatId).activeBranchId = record.branchId;
        break;
      case "message": {
        if (!Number.isSafeInteger(record.position) || record.position < 0) {
          throw new Error("Invalid streamed message position");
        }

        const data = record.data;
        if (!isJsonObject(data)) {
          throw new Error("Invalid streamed message data");
        }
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
        break;
      }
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

  finish(): JsonObject {
    const manifest = this.manifest;
    if (!manifest) throw new Error("Streaming database manifest is missing");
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

    if (this.sourceRevision !== manifest.revision) {
      throw new Error("Streaming database revision does not match");
    }

    for (const type of RECORD_TYPES) {
      if ((manifest.counts[type] ?? 0) !== (this.counts[type] ?? 0)) {
        throw new Error(`Streaming database ${type} count does not match`);
      }
    }

    for (const chatId of this.chats) {
      const graph = this.graphs.get(chatId);
      if (!graph || graph.branches.length === 0) {
        throw new Error(`Streaming branch graph is missing for chat ${chatId}`);
      }
    }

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
    this.database.pluginCustomStorage = isJsonObject(pluginStorage)
      ? pluginStorage
      : {};
    this.database[NATIVE_BRANCH_GRAPHS_KEY] = Object.fromEntries(
      [...this.graphs].map(([chatId, graph]) => [
        chatId,
        {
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
        },
      ]),
    );
    return this.database;
  }
}
