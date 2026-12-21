import { Fragment, Manifest } from "@risuai/backup-core/stream/databaseBackup";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import {
  type PortableDatabaseStreamFragment,
  type PortableDatabaseStreamManifest,
  type PortableDatabaseStreamPersistedRecord,
} from "./portableDatabaseStream";

export interface PortableDatabaseStreamRestoreProgress {
  appliedRecords: number;
  recordType?: PortableDatabaseStreamPersistedRecord["type"];
}

export interface PortableDatabaseStreamRestoreSession {
  writeFragment(fragment: PortableDatabaseStreamFragment): Promise<void>;
  finish(manifest: PortableDatabaseStreamManifest): Promise<void>;
  abort(): Promise<void>;
}

export interface PortableDatabaseStreamRestoreCapable {
  beginPortableDatabaseStreamRestore(
    onProgress?: (progress: PortableDatabaseStreamRestoreProgress) => void,
  ): Promise<PortableDatabaseStreamRestoreSession>;
}

export function hasPortableDatabaseStreamRestore(
  storage: unknown,
): boolean {
  if (!storage || typeof storage !== "object") return false;
  return (
    typeof objectProperty(storage, "beginPortableDatabaseStreamRestore") ===
    "function"
  );
}

const RECORD_TYPES: PortableDatabaseStreamPersistedRecord["type"][] = [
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

type RecordType = PortableDatabaseStreamPersistedRecord["type"];

/**
 * Validates and returns a supported streamed record type.
 * 지원되는 스트림 레코드 종류를 검증하고 반환합니다.
 */
function parseRecordType(record: object): RecordType | null {
  const type = objectProperty(record, "type");
  if (typeof type !== "string") return null;
  for (const candidate of RECORD_TYPES) {
    if (candidate === type) return candidate;
  }
  return null;
}

function increment(
  counts: Partial<Record<RecordType, number>>,
  type: RecordType,
) {
  counts[type] = (counts[type] ?? 0) + 1;
}

export class PortableDatabaseStreamValidator {
  private readonly fragments = new Set<number>();
  private readonly counts: Partial<Record<RecordType, number>> = {};
  private totalRecords = 0;
  private sourceRevision: number | null = null;

  acceptFragment(fragment: PortableDatabaseStreamFragment): void {
    const parsed: PortableDatabaseStreamFragment | null =
      Fragment.read(fragment);
    if (!parsed) throw new Error("Invalid streaming database fragment");
    if (this.fragments.has(parsed.index)) {
      throw new Error(`Duplicate streaming database fragment ${parsed.index}`);
    }

    this.fragments.add(parsed.index);
    for (const record of parsed.records) this.acceptRecord(record);
  }

  private acceptRecord(record: unknown): void {
    if (!record || typeof record !== "object") {
      throw new Error("Invalid streaming database record");
    }
    const type = parseRecordType(record);
    if (type === null) {
      throw new Error("Invalid streaming database record");
    }

    this.totalRecords++;
    increment(this.counts, type);
    if (type !== "meta") return;
    if (this.sourceRevision !== null) {
      throw new Error("Duplicate streaming database metadata");
    }

    const formatVersion = objectProperty(record, "formatVersion");
    const revision = objectProperty(record, "revision");
    if (
      formatVersion !== 1 ||
      typeof revision !== "number" ||
      !Number.isSafeInteger(revision) ||
      revision < 0
    ) {
      throw new Error("Invalid streaming database metadata");
    }

    this.sourceRevision = revision;
  }

  /**
   * Verifies that fragment indices cover the manifest contiguously.
   * 프래그먼트 인덱스가 매니페스트 범위를 빈틈없이 덮는지 확인합니다.
   */
  private validateFragmentIndices(
    manifest: PortableDatabaseStreamManifest,
  ): void {
    for (let index = 1; index <= manifest.totalFragments; index++) {
      if (!this.fragments.has(index)) {
        throw new Error(`Streaming database fragment ${index} is missing`);
      }
    }
  }

  /**
   * Verifies that all record type counts match the manifest.
   * 모든 레코드 종류 개수가 매니페스트와 일치하는지 확인합니다.
   */
  private validateRecordCounts(
    manifest: PortableDatabaseStreamManifest,
  ): void {
    for (const type of RECORD_TYPES) {
      if ((manifest.counts[type] ?? 0) !== (this.counts[type] ?? 0)) {
        throw new Error(`Streaming database ${type} count does not match`);
      }
    }
  }

  finish(value: PortableDatabaseStreamManifest): void {
    const manifest = Manifest.read(value);
    if (!manifest) throw new Error("Unsupported streaming database manifest");
    if (
      manifest.totalFragments !== this.fragments.size ||
      manifest.totalRecords !== this.totalRecords
    ) {
      throw new Error(
        `Streaming database is incomplete (${this.fragments.size}/${manifest.totalFragments} fragments, ${this.totalRecords}/${manifest.totalRecords} records)`,
      );
    }

    this.validateFragmentIndices(manifest);
    if (this.sourceRevision !== manifest.revision) {
      throw new Error("Streaming database revision does not match");
    }
    this.validateRecordCounts(manifest);
  }
}
