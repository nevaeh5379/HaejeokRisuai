import type {
  RestoreApplyProgress,
  RestoreApplyResult,
  RestoreRecord,
  RestoreStagingStatus,
} from "../../../shared/storage/src/sqlStorage.ts";
import type * as restoreUtils from "../utils/restore.ts";
import { type ISqlStorageDomain, namespaceLogger } from "./shared.ts";

const restoreLog = namespaceLogger("restore");

type RestoreOps = ReturnType<typeof restoreUtils.createPostgresRestore>;

/**
 * PostgreSQL `RestoreStorage` implementation conforming to `ISqlStorage["restore"]`.
 * `ISqlStorage["restore"]` 계약을 구현하는 PostgreSQL `RestoreStorage` 클래스입니다.
 */

export class RestoreStorage implements ISqlStorageDomain<"restore"> {
  private readonly getRestoreOps: () => RestoreOps;

  constructor(getRestoreOps: () => RestoreOps) {
    this.getRestoreOps = getRestoreOps;
  }


  async begin(input: {
      sourceRevision: number;
      recordCount: number;
    }): Promise<void> {
    const startedAt = Date.now();
    restoreLog.debug("restore.begin start", {
      sourceRevision: input.sourceRevision,
      recordCount: input.recordCount,
    });
    await this.getRestoreOps().begin(input);
    restoreLog.debug("restore.begin done", {
      ms: Date.now() - startedAt,
    });
  }
  async append(records: readonly RestoreRecord[]): Promise<void> {
    // Append runs once per streamed batch, so it stays at trace level.
    // append는 스트림 배치마다 호출되므로 trace 레벨로 둡니다.
    const startedAt = Date.now();
    restoreLog.trace("restore.append start", { count: records.length });
    await this.getRestoreOps().append(records);
    restoreLog.trace("restore.append done", {
      count: records.length,
      ms: Date.now() - startedAt,
    });
  }
  async apply(options?: {
      onProgress?: (progress: RestoreApplyProgress) => void;
    }): Promise<RestoreApplyResult> {
    const startedAt = Date.now();
    restoreLog.debug("restore.apply start", {
      hasProgress: options?.onProgress !== undefined,
    });
    const result = await this.getRestoreOps().apply(options);
    restoreLog.debug("restore.apply done", {
      revision: result.revision,
      applied: result.applied,
      total: result.total,
      ms: Date.now() - startedAt,
    });
    return result;
  }
  async abort(): Promise<void> {
    const startedAt = Date.now();
    restoreLog.debug("restore.abort start");
    await this.getRestoreOps().abort();
    restoreLog.debug("restore.abort done", { ms: Date.now() - startedAt });
  }
  async status(): Promise<RestoreStagingStatus | null> {
    const startedAt = Date.now();
    restoreLog.debug("restore.status start");
    const status = await this.getRestoreOps().status();
    restoreLog.debug("restore.status done", {
      found: status !== null,
      staged: status?.staged ?? null,
      applied: status?.applied ?? null,
      total: status?.total ?? null,
      sourceRevision: status?.sourceRevision ?? null,
      ms: Date.now() - startedAt,
    });
    return status;
  }

}
