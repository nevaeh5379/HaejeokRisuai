import { NodeRestorer, type UploadTransport } from "../../backuplocalNodeRestore";
import type { RestoreOptions } from "../../backuplocalArchiveRestore";
import type { LocalBackupSource } from "@risuai/backup-core/container/importSource";
import { alertClear } from "../../../gui/alert";
import { reportLocalBackupRestoreProgress } from "../../localBackupShared";

/**
 * Prepared backup source and restore settings returned by a platform picker.
 * 플랫폼 선택기가 준비한 백업 소스·복원 설정.
 */
export interface PreparedLocalBackup {
  /** Backup archive source to restore. 복원할 백업 아카이브 소스. */
  source: LocalBackupSource;
  /** Optional progress percentage range for local archive restore. 로컬 아카이브 복원용 선택적 진행률 구간. */
  localProgress?: { start: number; end: number };
  /** Optional pre-apply hooks for local archive restore. 로컬 아카이브 복원용 선택적 DB 적용 전 훅. */
  localRestoreOptions?: RestoreOptions;
  /** Optional upload start percentage for remote Node restore. 원격 Node 복원용 선택적 업로드 시작 퍼센트. */
  uploadStart?: number;
  /** Optional upload transport override for remote Node restore. 원격 Node 복원용 선택적 업로드 전송 전략. */
  transport?: UploadTransport;
  /** Optional cleanup invoked after restore completes or fails. 복원 완료·실패 후 호출할 선택적 정리 작업. */
  release?: () => Promise<void>;
}

/**
 * Performs the local archive restore for a prepared backup.
 * 준비된 백업에 대해 로컬 아카이브 복원을 수행.
 */
export type LocalBackupLocalRestorer = (
  prepared: PreparedLocalBackup,
) => Promise<void>;

/**
 * Shared flow for platform-specific local backup importers. Subclasses only
 * implement how a backup is picked and staged; this class owns progress
 * reporting, remote/local routing, and post-restore cleanup.
 * 플랫폼별 로컬 백업 가져오기의 공통 흐름. 하위 클래스는 백업 선택·스테이징만 구현하고,
 * 진행률 보고·원격/로컬 분기·복원 후 정리를 담당.
 */
export abstract class LocalBackupImporter {
  protected readonly remote: boolean;
  private readonly restoreLocal: LocalBackupLocalRestorer;

  /**
   * Creates an importer configured for the current restore target.
   * 현재 복원 대상에 맞게 설정된 가져오기 객체 생성.
   *
   * @param remote - Whether to restore through a remote Node server. 원격 Node 서버 복원 여부.
   * @param restoreLocal - Local archive restore implementation. 로컬 아카이브 복원 구현.
   */
  constructor(remote: boolean, restoreLocal: LocalBackupLocalRestorer) {
    this.remote = remote;
    this.restoreLocal = restoreLocal;
  }

  /**
   * Runs the importer: reports selection progress, asks the subclass to pick
   * and stage a backup, then routes it to remote or local restore.
   * 가져오기 실행: 선택 진행률 보고, 하위 클래스의 백업 선택·스테이징 후 원격·로컬 복원 분기.
   */
  async run(): Promise<void> {
    reportLocalBackupRestoreProgress("selectingSource", { percent: 0 });
    const prepared = await this.selectBackup();
    if (prepared === null) {
      alertClear();
      return;
    }
    try {
      await this.restorePrepared(prepared);
    } finally {
      await prepared.release?.();
    }
  }

  /**
   * Picks a backup archive from the platform picker and stages its source.
   * Returns `null` when the user cancels.
   * 플랫폼 선택기에서 백업 아카이브를 선택하고 소스를 스테이징. 취소 시 `null` 반환.
   *
   * @returns Prepared restore data, or `null` when cancelled. 준비된 복원 데이터, 취소 시 `null`.
   */
  protected abstract selectBackup(): Promise<PreparedLocalBackup | null>;

  /**
   * Restores a prepared backup through the remote Node API or local restore.
   * 원격 Node API 또는 로컬 복원으로 준비된 백업 복원.
   *
   * @param prepared - Prepared backup source and restore settings. 준비된 백업 소스·복원 설정.
   */
  private async restorePrepared(prepared: PreparedLocalBackup): Promise<void> {
    if (this.remote) {
      const uploadStart = prepared.uploadStart ?? 2;
      reportLocalBackupRestoreProgress("reading", { percent: uploadStart });
      await new NodeRestorer({
        file: prepared.source,
        uploadStart,
        transport: prepared.transport,
      }).restore();
      return;
    }
    await this.restoreLocal(prepared);
  }
}
