import type { PresetFields } from "../../../protocol/domain/preset.ts";
import type {
  CompatibilityOptions,
  ColdStorageValueMap,
} from "./compatibility.ts";
import { makeLegacyCompatibleDatabase } from "./compatibility.ts";
import { expandPortableDatabaseBranchGraphsForCompatibility } from "./portableBranches.ts";
import type { LocalBackupMode } from "../protocol/api.ts";

/** Backup modes that produce a full portable database (never "partial"). */
export type PortableBackupMode = Exclude<LocalBackupMode, "partial">;

export interface PortableBackupDatabaseOptions {
  /**
   * Compatibility wiring (clone/idFactory/coldStorageHeader). Hosts with a
   * custom safe-clone or id factory pass it here; core falls back to
   * structuredClone + crypto.randomUUID.
   */
  compatibility?: CompatibilityOptions;
}

/**
 * Mutable draft view of a portable backup database used by the preparation
 * helpers below. The index signature keeps arbitrary database keys copyable;
 * `characters` is typed narrowly so compatibility expansion stays sound.
 */
interface PortableBackupPersonaDraft {
  name?: string;
  icon?: string;
  personaPrompt?: string;
  note?: string;
  largePortrait?: boolean;
}

interface PortableBackupDatabaseDraft {
  pluginCustomStorage?: object;
  personas?: PortableBackupPersonaDraft[];
  selectedPersona?: number;
  botPresetsId?: number;
  characters?: Array<{ chats?: Array<{ id?: string }> }>;
}

/** Narrow mutable view of a snapshot used by normalizePortableBackupSnapshot. */
interface PortableBackupSnapshotDraft {
  pluginCustomStorage?: object;
  personas?: PortableBackupPersonaDraft[];
  selectedPersona?: number;
  botPresets?: Partial<PresetFields>[];
  botPresetsId?: number;
  username?: string;
  userIcon?: string;
  userNote?: string;
  personaPrompt?: string;
}

/**
 * Prepares a loaded portable database snapshot for a local backup export.
 *
 * Performs a shallow top-level copy: nested values are shared by reference,
 * so nothing beyond the top level is copied eagerly. The source object is
 * never mutated. In "compatible" mode the database is expanded into the
 * legacy single-chat format (branch graphs flattened, cold storage
 * materialized) using the shared compatibility helpers.
 */
export function buildPortableLocalBackupDatabase(
  db: PortableBackupDatabaseDraft,
  mode: PortableBackupMode,
  coldStorageValues?: ColdStorageValueMap,
  options: PortableBackupDatabaseOptions = {},
): PortableBackupDatabaseDraft {
  const entries: Array<[string, unknown]> = [];
  for (const [key, value] of Object.entries(db)) {
    if (
      key === "account" ||
      typeof value === "function" ||
      (mode === "compatible" && key === "moduleFolders")
    ) {
      continue;
    }
    entries.push([key, value]);
  }
  const cleanDb: PortableBackupDatabaseDraft = Object.fromEntries(entries);
  cleanDb.pluginCustomStorage ??= {};
  if (mode !== "compatible") return cleanDb;
  const expanded = expandPortableDatabaseBranchGraphsForCompatibility(cleanDb);
  return makeLegacyCompatibleDatabase(
    expanded,
    coldStorageValues,
    options.compatibility,
  );
}

function ensureSnapshotPersonas(
  draft: PortableBackupSnapshotDraft,
): NonNullable<PortableBackupSnapshotDraft["personas"]> {
  const personas = draft.personas;
  if (personas && personas.length > 0) {
    for (const persona of personas) {
      persona.largePortrait ??= false;
    }
    return personas;
  }
  const created: NonNullable<PortableBackupSnapshotDraft["personas"]> = [
    {
      name: draft.username ?? "User",
      icon: draft.userIcon ?? "",
      personaPrompt: draft.personaPrompt ?? "",
      note: draft.userNote ?? "",
      largePortrait: false,
    },
  ];
  draft.personas = created;
  return created;
}

function clampSnapshotSelectedPersona(
  draft: PortableBackupSnapshotDraft,
  personas: NonNullable<PortableBackupSnapshotDraft["personas"]>,
): void {
  if (
    typeof draft.selectedPersona !== "number" ||
    !Number.isInteger(draft.selectedPersona) ||
    !personas[draft.selectedPersona]
  ) {
    draft.selectedPersona = 0;
  }
}

function mirrorActiveSnapshotPersona(
  draft: PortableBackupSnapshotDraft,
  personas: NonNullable<PortableBackupSnapshotDraft["personas"]>,
): void {
  const activePersona = personas[draft.selectedPersona ?? 0];
  draft.username = activePersona.name;
  draft.userIcon = activePersona.icon;
  draft.userNote = activePersona.note ?? "";
  draft.personaPrompt = activePersona.personaPrompt;
}

/**
 * Normalizes a freshly decoded/loaded portable database snapshot in place
 * and returns the same object (mutation semantics are preserved: callers
 * own the freshly decoded snapshot, so no copy is made). Restores the
 * legacy persona mirror fields from the selected persona and applies
 * required defaults.
 */
export function normalizePortableBackupSnapshot<
  T extends PortableBackupSnapshotDraft,
>(db: T): T {
  db.pluginCustomStorage ??= {};
  const personas = ensureSnapshotPersonas(db);
  clampSnapshotSelectedPersona(db, personas);
  mirrorActiveSnapshotPersona(db, personas);
  db.botPresets ??= [];
  db.botPresetsId ??= 0;
  return db;
}
