import { Fragment, MANIFEST_NAME } from "../stream/databaseBackup.ts";
import type {
  StagedBackupContainer,
  StagedBackupEntry,
} from "./importStagingStore.ts";

export type BackupImportDatabaseMode = "legacy" | "stream";

export interface BackupImportPlan {
  databaseMode: BackupImportDatabaseMode;
  legacyDatabase?: StagedBackupEntry;
  streamFragments: StagedBackupEntry[];
  streamManifest?: StagedBackupEntry;
  coldStorage: StagedBackupEntry[];
  assets: StagedBackupEntry[];
  inlays: StagedBackupEntry[];
  ignoredExtensionEntries: number;
  bytesRead: number;
}

export class BackupImportPlanError extends Error {
  readonly code:
    | "missing_database"
    | "mixed_database_formats"
    | "duplicate_entry"
    | "missing_stream_manifest"
    | "duplicate_stream_manifest"
    | "invalid_stream_fragment_order";
  constructor(
    message: string,
    code:
      | "missing_database"
      | "mixed_database_formats"
      | "duplicate_entry"
      | "missing_stream_manifest"
      | "duplicate_stream_manifest"
      | "invalid_stream_fragment_order" = "missing_database",
  ) {
    super(message);
    this.code = code;
    this.name = "BackupImportPlanError";
  }
}

interface PlanCollections {
  legacy: StagedBackupEntry[];
  fragments: Array<{ index: number; entry: StagedBackupEntry }>;
  manifests: StagedBackupEntry[];
  coldStorage: StagedBackupEntry[];
  assets: StagedBackupEntry[];
  inlays: StagedBackupEntry[];
}

function createPlanCollections(): PlanCollections {
  return {
    legacy: [],
    fragments: [],
    manifests: [],
    coldStorage: [],
    assets: [],
    inlays: [],
  };
}

function requireUniqueEntryName(
  names: Set<string>,
  entry: StagedBackupEntry,
): void {
  if (names.has(entry.name)) {
    throw new BackupImportPlanError(
      `Backup contains duplicate entry '${entry.name}'`,
      "duplicate_entry",
    );
  }

  names.add(entry.name);
}

function addStreamEntry(
  entry: StagedBackupEntry,
  collections: PlanCollections,
): void {
  if (entry.name === MANIFEST_NAME) {
    collections.manifests.push(entry);
    return;
  }
  const index = Fragment.parseName(entry.name);
  if (index === null) {
    throw new BackupImportPlanError(
      `Invalid database stream fragment '${entry.name}'`,
      "invalid_stream_fragment_order",
    );
  }

  collections.fragments.push({ index, entry });
}

function classifyPlanEntry(
  entry: StagedBackupEntry,
  collections: PlanCollections,
): void {
  switch (entry.kind) {
    case "database":
      collections.legacy.push(entry);
      break;
    case "databaseStream":
      addStreamEntry(entry, collections);
      break;
    case "coldStorage":
      collections.coldStorage.push(entry);
      break;
    case "asset":
      collections.assets.push(entry);
      break;
    case "inlay":
      collections.inlays.push(entry);
      break;
  }
}

function requireSingleDatabaseMode(collections: PlanCollections): void {
  const { legacy, fragments, manifests } = collections;
  if (legacy.length > 1) {
    throw new BackupImportPlanError(
      "Backup contains more than one legacy database entry",
      "duplicate_entry",
    );
  }

  if (legacy.length > 0 && (fragments.length > 0 || manifests.length > 0)) {
    throw new BackupImportPlanError(
      "Backup mixes legacy and streaming database formats",
      "mixed_database_formats",
    );
  }

  if (legacy.length === 0 && fragments.length === 0 && manifests.length === 0) {
    throw new BackupImportPlanError(
      "Backup does not contain a database entry",
      "missing_database",
    );
  }
}

function requireSingleStreamManifest(manifests: StagedBackupEntry[]): void {
  if (manifests.length === 0) {
    throw new BackupImportPlanError(
      "Streaming backup manifest is missing",
      "missing_stream_manifest",
    );
  }

  if (manifests.length > 1) {
    throw new BackupImportPlanError(
      "Backup contains more than one streaming manifest",
      "duplicate_stream_manifest",
    );
  }
}

function buildStreamFragments(
  fragments: Array<{ index: number; entry: StagedBackupEntry }>,
): StagedBackupEntry[] {
  fragments.sort((a, b) => a.index - b.index);
  const streamFragments = new Array<StagedBackupEntry>(fragments.length);
  for (let position = 0; position < fragments.length; position++) {
    const expected = position + 1;
    const fragment = fragments[position];
    if (fragment.index !== expected) {
      throw new BackupImportPlanError(
        `Streaming backup fragment order is incomplete; expected ${expected}, got ${fragment.index}`,
        "invalid_stream_fragment_order",
      );
    }

    streamFragments[position] = fragment.entry;
  }
  return streamFragments;
}

export function buildBackupImportPlan(
  staged: StagedBackupContainer,
): BackupImportPlan {
  const names = new Set<string>();
  const collections = createPlanCollections();

  for (const entry of staged.entries) {
    requireUniqueEntryName(names, entry);
    classifyPlanEntry(entry, collections);
  }

  requireSingleDatabaseMode(collections);
  const { legacy, coldStorage, assets, inlays } = collections;
  const shared = {
    coldStorage,
    assets,
    inlays,
    ignoredExtensionEntries: staged.ignoredExtensionEntries,
    bytesRead: staged.bytesRead,
  };

  if (legacy.length > 0) {
    return {
      databaseMode: "legacy",
      legacyDatabase: legacy[0],
      streamFragments: [],
      ...shared,
    };
  }

  requireSingleStreamManifest(collections.manifests);
  const streamFragments = buildStreamFragments(collections.fragments);

  return {
    databaseMode: "stream",
    streamFragments,
    streamManifest: collections.manifests[0],
    ...shared,
  };
}
