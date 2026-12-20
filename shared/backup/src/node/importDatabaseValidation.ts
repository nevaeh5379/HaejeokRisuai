import type { Manifest } from "../stream/databaseBackup.ts";
import type { LocalBackupImportPreparedState } from "./importService.ts";
import {
  parseBackupRecordType,
  type DatabaseImportState,
} from "./importRecordValidation.ts";

function preparedState(
  sourceRevision: number,
  recordCount: number,
): LocalBackupImportPreparedState {
  return { sourceRevision, databaseRecordCount: recordCount };
}

function requireManifestCountMatches(
  manifest: Manifest,
  state: DatabaseImportState,
): void {
  for (const [type, count] of Object.entries(manifest.counts)) {
    const stateCount = Object.hasOwn(state.counts, type)
      ? state.counts[type]
      : 0;
    if (stateCount !== Number(count)) {
      throw new Error(
        `Portable database stream ${type} count does not match`,
      );
    }
  }
}

function requireStateCountMatches(
  manifest: Manifest,
  state: DatabaseImportState,
): void {
  for (const [type, count] of Object.entries(state.counts)) {
    const recordType = parseBackupRecordType(type);
    const manifestCount =
      recordType === null ? undefined : manifest.counts[recordType];
    if (manifestCount !== count) {
      throw new Error(
        `Portable database stream ${type} count does not match`,
      );
    }
  }
}

function validateStreamDatabase(
  state: DatabaseImportState,
  sourceRevision: number,
): LocalBackupImportPreparedState {
  const manifest = state.manifest;
  if (!manifest) throw new Error("Streaming backup manifest is missing");
  const fragments = state.expectedFragmentIndex - 1;
  if (
    manifest.totalFragments !== fragments ||
    manifest.totalRecords !== state.recordCount ||
    manifest.revision !== sourceRevision
  ) {
    throw new Error(
      "Portable database stream manifest does not match its fragments",
    );
  }

  requireManifestCountMatches(manifest, state);
  requireStateCountMatches(manifest, state);

  return preparedState(sourceRevision, state.recordCount);
}

export function validateDatabase(
  state: DatabaseImportState,
): LocalBackupImportPreparedState {
  if (state.mode === "unknown" || state.recordCount === 0) {
    throw new Error("Backup does not contain a database entry");
  }

  if (state.sourceRevision === null) {
    throw new Error("Backup database metadata is missing");
  }
  const sourceRevision = state.sourceRevision;

  if (state.mode === "legacy") {
    return preparedState(sourceRevision, state.recordCount);
  }

  return validateStreamDatabase(state, sourceRevision);
}