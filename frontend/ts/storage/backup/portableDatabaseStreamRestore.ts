import { Fragment, Manifest } from "@risuai/backup-core/stream/databaseBackup";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { z } from "zod";
import {
  type PortableDatabaseStreamFragment,
  type PortableDatabaseStreamManifest,
  type PortableDatabaseStreamPersistedRecord,
} from "./portableDatabaseStream";

export interface PortableDatabaseStreamRestoreProgress {
  phase?: "staging" | "applying" | "committing";
  appliedRecords: number;
  totalRecords?: number;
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

const streamRestoreCapableSchema = z.object({
  beginPortableDatabaseStreamRestore: z.unknown(),
});

export function hasPortableDatabaseStreamRestore(
  storage: unknown,
): boolean {
  const parsed = streamRestoreCapableSchema.safeParse(storage);
  return (
    parsed.success &&
    typeof parsed.data.beginPortableDatabaseStreamRestore === "function"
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

const recordTypeSchema = z.enum([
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
]);

const recordEnvelopeSchema = z.object({
  type: recordTypeSchema,
});

const metaRecordSchema = z.object({
  formatVersion: z.literal(1),
  revision: z.number(),
});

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
    const parsedRecord = recordEnvelopeSchema.safeParse(record);
    if (!parsedRecord.success) {
      throw new Error("Invalid streaming database record");
    }
    const type = parsedRecord.data.type;

    this.totalRecords++;
    increment(this.counts, type);
    if (type !== "meta") return;
    if (this.sourceRevision !== null) {
      throw new Error("Duplicate streaming database metadata");
    }

    const parsedMeta = metaRecordSchema.safeParse(record);
    if (
      !parsedMeta.success ||
      !Number.isSafeInteger(parsedMeta.data.revision) ||
      parsedMeta.data.revision < 0
    ) {
      throw new Error("Invalid streaming database metadata");
    }

    this.sourceRevision = parsedMeta.data.revision;
  }

  /**
   * Verifies that fragment indices cover the manifest contiguously.
   * 프래그먼트 인덱스가 매니페스트 범위를 빈틈없이 덮는지 확인함.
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
   * 모든 레코드 종류 개수가 매니페스트와 일치하는지 확인함.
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

/**
 * Opens a streaming portable-database restore session backed by `ISqlStorage.restore`.
 * `ISqlStorage.restore`를 사용하는 스트리밍 포터블 데이터베이스 복원 세션을 연다.
 *
 * @param storage - SQL storage exposing the durable restore queue. 영속 복원 큐를 제공하는 SQL 저장소.
 * @param onProgress - Optional progress callback invoked during staging and apply. 스테이징·적용 중 호출되는 선택적 진행률 콜백.
 * @returns Streaming restore session ready to accept fragments. 프래그먼트 수신이 가능한 스트리밍 복원 세션.
 */
export async function createSqlPortableDatabaseStreamRestoreSession(
  storage: Pick<ISqlStorage, "restore">,
  onProgress?: (progress: PortableDatabaseStreamRestoreProgress) => void,
): Promise<PortableDatabaseStreamRestoreSession> {
  await storage.restore.abort();
  await storage.restore.begin({ sourceRevision: 0, recordCount: 0 });
  const validator = new PortableDatabaseStreamValidator();
  let stagedRecords = 0;
  let closed = false;

  return {
    async writeFragment(fragment: PortableDatabaseStreamFragment): Promise<void> {
      if (closed) {
        throw new Error("Streaming database restore session is closed");
      }
      validator.acceptFragment(fragment);
      await storage.restore.append(fragment.records);
      stagedRecords += fragment.records.length;
      const lastRecord = fragment.records.at(-1);
      onProgress?.({
        phase: "staging",
        appliedRecords: stagedRecords,
        ...(lastRecord ? { recordType: lastRecord.type } : {}),
      });
    },

    async finish(manifest: PortableDatabaseStreamManifest): Promise<void> {
      if (closed) {
        throw new Error("Streaming database restore session is closed");
      }
      validator.finish(manifest);
      await storage.restore.apply({
        onProgress: (progress) => {
          onProgress?.({
            phase: progress.phase,
            appliedRecords: progress.applied,
            totalRecords: progress.total,
          });
        },
      });
      closed = true;
    },

    async abort(): Promise<void> {
      if (closed) return;
      closed = true;
      await storage.restore.abort();
    },
  };
}
