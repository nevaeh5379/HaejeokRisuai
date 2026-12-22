import { registerPlugin } from "@capacitor/core";
import { Buffer } from "buffer";
import * as m from "src/paraglide/messages";
import { isCapacitor } from "../../../core/platform";
import type { NodeStorage } from "../../../storage/files/nodeStorage";
import type { LocalBackupImportJobCompletion } from "@risuai/backup-core/protocol/api";
import {
  createEncodedBackupSource,
  createImportCommit,
  type LocalBackupSource,
} from "@risuai/backup-core/container/importSource";
import {
  type ImportJob,
  type UploadProgress,
  type UploadTransport,
} from "../../backuplocalNodeRestore";
import { reportLocalBackupRestoreProgress } from "../../localBackupShared";
import { formatBackupBytes } from "../../localBackupProgress";
import {
  LocalBackupImporter,
  type LocalBackupLocalRestorer,
  type PreparedLocalBackup,
} from "./index";

interface AndroidBackupPlugin {
  openImport(options?: { raw?: boolean; direct?: boolean }): Promise<{
    cancelled?: boolean;
    id?: string;
    size?: number;
    assetsWritten?: number;
    ignoredEntries?: number;
    raw?: boolean;
  }>;
  readImportChunk(options: {
    id: string;
    offset: number;
    length: number;
  }): Promise<{ data: string; bytesRead: number; eof: boolean }>;
  uploadImportFile(options: {
    id: string;
    url: string;
    headers: Record<string, string>;
  }): Promise<{ status: number; body: string }>;
  commitImport(options: { id: string }): Promise<void>;
  closeImport(options: { id: string }): Promise<void>;
  addListener(
    eventName: "importProgress",
    listener: (event: AndroidImportProgress) => void,
  ): Promise<{ remove(): Promise<void> }>;
}

interface AndroidImportProgress {
  stage:
    | "extracting"
    | "committing"
    | "fallback"
    | "staging"
    | "uploading"
    | "complete";
  bytesRead?: number;
  totalBytes?: number;
  assetsProcessed?: number;
  totalAssets?: number;
}

const ANDROID_CHUNK_SIZE = 512 * 1024;

export const androidBackupPlugin = isCapacitor
  ? registerPlugin<AndroidBackupPlugin>("NativeBackup")
  : undefined;

/**
 * Builds a once-only Android asset commit callback for one import session.
 * A successful commit is remembered, so repeated calls are no-ops and the
 * staged assets are never double-committed. Until it succeeds, the next
 * call retries the commit, because a failed commit must not permanently
 * block the restore.
 * 단일 가져오기 세션용 1회성 Android 에셋 커밋 콜백 생성.
 * 성공 후 재호출은 무시되며, 실패 시 복원을 막지 않도록 다음 호출에서 재시도.
 * @param plugin - Android plugin exposing `commitImport`. `commitImport` 제공 Android 플러그인.
 * @param id - Android import session identifier. Android 가져오기 세션 ID.
 * @returns Idempotent commit callback that retries only after failure. 실패 시에만 재시도하는 멱등 커밋 콜백.
 *
 * @example
 * ```ts
 * // Pass once-only commit callback into restore / 1회성 커밋 콜백을 복원 훅으로 전달
 * const commitAssets = createAndroidAssetCommit(androidPlugin, importId);
 * const session = new LocalRestoreSession(source, { start: 50, end: 90 }, {
 *   beforeDatabaseApply: commitAssets,
 * });
 * await session.run();
 * ```
 */
export function createAndroidAssetCommit(
  plugin: Pick<AndroidBackupPlugin, "commitImport">,
  id: string,
): () => Promise<void> {
  return createImportCommit(plugin, id);
}

/**
 * Exposes the Android import staging file as a pull-based stream. Keeping the
 * data in Android's cache directory avoids retaining a second complete backup
 * in the WebView as Base64 strings, ArrayBuffers, and Blob parts.
 * Android 스테이징 파일을 풀 기반 스트림으로 노출.
 * Android 캐시에 데이터를 유지해 WebView 내 중복 백업 점유 방지.
 * @param plugin - Android plugin exposing `readImportChunk`. `readImportChunk` 제공 Android 플러그인.
 * @param id - Android import session identifier. Android 가져오기 세션 ID.
 * @param size - Declared backup file size in bytes. 선언된 백업 파일 크기(바이트).
 * @returns Pull-based backup source backed by Android cache reads. Android 캐시 읽기 기반 풀 소스.
 *
 * @example
 * ```ts
 * // Stream staged Android cache bytes without copying whole backup / 전체 복사 없이 Android 캐시 스트리밍
 * const source = createAndroidImportSource(androidPlugin, importId, fileSize);
 * const restorer = new NodeRestorer({ file: source });
 * await restorer.restore();
 * ```
 */
export function createAndroidImportSource(
  plugin: Pick<AndroidBackupPlugin, "readImportChunk">,
  id: string,
  size: number,
): LocalBackupSource {
  return createEncodedBackupSource(plugin, id, size, {
    chunkSize: ANDROID_CHUNK_SIZE,
    decode(data: string): Uint8Array {
      return new Uint8Array(Buffer.from(data, "base64"));
    },
    importerLabel: "Android backup importer",
  });
}

interface ProgressView {
  percent: number;
  detail: string;
}

/**
 * Formats byte counts into a compact upload progress label.
 * 바이트 수를 간결한 업로드 진행률 라벨로 포맷.
 *
 * @param bytesRead - Bytes transferred so far. 현재까지 전송된 바이트 수.
 * @param totalBytes - Total expected byte size. 예상 전체 바이트 크기.
 * @returns Formatted progress detail string. 포맷된 진행률 상세 문자열.
 */
function formatUploadDetail(bytesRead: number, totalBytes: number): string {
  if (totalBytes > 0) {
    return `${formatBackupBytes(bytesRead)} / ${formatBackupBytes(totalBytes)}`;
  }
  if (bytesRead > 0) return formatBackupBytes(bytesRead);
  return "";
}

/**
 * Maps Android asset commit progress to a UI progress view.
 * Android 에셋 커밋 진행 이벤트를 UI 진행률 뷰로 매핑.
 *
 * @param event - Android import progress event payload. Android 가져오기 진행 이벤트.
 * @returns UI percent and localized detail text. UI 퍼센트·지역화 상세 문구.
 */
function commitProgress(event: AndroidImportProgress): ProgressView {
  const processed: number = Math.max(0, event.assetsProcessed ?? 0);
  const total: number = Math.max(0, event.totalAssets ?? 0);
  const percent: number =
    total > 0 ? 45 + Math.floor((processed / total) * 4) : 47;
  const detail: string =
    total > 0
      ? `${processed} / ${total} · ${m.localBackupRestoreReadingAssets()}`
      : m.localBackupRestoreReadingAssets();
  return { percent, detail };
}

/**
 * Maps Android import progress events to a UI progress view.
 * Android 가져오기 진행 이벤트를 UI 진행률 뷰로 매핑.
 *
 * @param event - Android import progress event. Android 가져오기 진행 이벤트.
 * @param remote - Whether restoring to a remote Node server. 원격 Node 서버 복원 여부.
 * @param bytesRead - Non-negative bytes read so far. 현재까지 읽은 비음수 바이트 수.
 * @param totalBytes - Non-negative total expected bytes. 비음수 예상 전체 바이트 수.
 * @returns Mapped percent and detail string. 매핑된 퍼센트·상세 문자열.
 */
function importProgress(
  event: AndroidImportProgress,
  remote: boolean,
  bytesRead: number,
  totalBytes: number,
): ProgressView {
  if (!remote && event.stage === "committing") {
    return commitProgress(event);
  }

  const copySpan: number = remote ? 18 : 43;
  const percent: number =
    totalBytes > 0
      ? 2 + Math.min(copySpan, Math.floor((bytesRead / totalBytes) * copySpan))
      : 2;
  const detail: string = formatUploadDetail(bytesRead, totalBytes);

  if (event.stage === "complete") {
    return { percent: remote ? 20 : 50, detail };
  }
  return { percent, detail };
}

/**
 * Node upload transport that delegates the HTTP upload to the Android Capacitor plugin.
 * HTTP 업로드를 Android Capacitor 플러그인에 위임하는 업로드 전략.
 */
class AndroidUploadTransport implements UploadTransport {
  private readonly session: AndroidImporter;
  private readonly importId: string;

  /**
   * Creates a transport bound to an Android backup importer and import id.
   * Android 백업 가져오기 객체와 가져오기 ID에 바인딩된 전송 전략 생성.
   *
   * @param session - Owning Android backup importer. 소유 Android 백업 가져오기 객체.
   * @param importId - Android plugin import identifier. Android 플러그인 가져오기 ID.
   */
  constructor(session: AndroidImporter, importId: string) {
    this.session = session;
    this.importId = importId;
  }

  /**
   * Executes the Android direct upload while binding progress events to the importer.
   * 진행 이벤트를 가져오기 객체에 바인딩해 Android 직접 업로드 실행.
   *
   * @param nodeStorage - Node storage API client. Node 스토리지 API 클라이언트.
   * @param job - Created import job descriptor. 생성된 가져오기 작업 정보.
   * @param progress - Upload byte progress sink. 업로드 바이트 진행률 싱크.
   * @returns Server import completion payload. 서버 가져오기 완료 페이로드.
   */
  upload(
    nodeStorage: NodeStorage,
    job: ImportJob,
    progress: UploadProgress,
  ): Promise<LocalBackupImportJobCompletion> {
    return this.session.uploadDirect(this.importId, nodeStorage, job, progress);
  }
}

/**
 * Manages one Android Capacitor backup import session and its progress listener.
 * Android Capacitor 백업 가져오기 세션 및 진행 리스너 관리.
 */
export class AndroidImporter extends LocalBackupImporter {
  private readonly plugin: AndroidBackupPlugin;
  private activeUploadProgress: UploadProgress | null = null;

  /**
   * Creates an Android backup importer with a Capacitor plugin and restore target.
   * Capacitor 플러그인과 복원 대상으로 Android 백업 가져오기 객체 생성.
   *
   * @param plugin - Android backup Capacitor plugin instance. Android 백업 Capacitor 플러그인 인스턴스.
   * @param remote - Whether to upload directly to a remote Node server. 원격 Node 서버 직접 업로드 여부.
   * @param restoreLocal - Local archive restore implementation. 로컬 아카이브 복원 구현.
   */
  constructor(
    plugin: AndroidBackupPlugin,
    remote: boolean,
    restoreLocal: LocalBackupLocalRestorer,
  ) {
    super(remote, restoreLocal);
    this.plugin = plugin;
  }

  /**
   * Runs the Android backup picker under an active progress listener and always
   * releases the listener afterward.
   * 진행 리스너를 등록한 상태로 Android 백업 선택기를 실행하고 종료 시 항상 리스너 해제.
   */
  async run(): Promise<void> {
    const progressListener = await this.plugin.addListener(
      "importProgress",
      (event: AndroidImportProgress): void => this.handleProgress(event),
    );
    try {
      await super.run();
    } finally {
      await progressListener.remove().catch(() => {});
    }
  }

  /**
   * Performs a direct Android plugin upload while forwarding Android progress events.
   * Android 진행 이벤트 전달과 함께 Android 플러그인 직접 업로드 수행.
   *
   * @param importId - Android plugin import identifier. Android 플러그인 가져오기 ID.
   * @param nodeStorage - Node storage API client. Node 스토리지 API 클라이언트.
   * @param job - Created import job descriptor. 생성된 가져오기 작업 정보.
   * @param progress - Upload byte progress sink. 업로드 바이트 진행률 싱크.
   * @returns Server import completion payload. 서버 가져오기 완료 페이로드.
   */
  async uploadDirect(
    importId: string,
    nodeStorage: NodeStorage,
    job: ImportJob,
    progress: UploadProgress,
  ): Promise<LocalBackupImportJobCompletion> {
    this.activeUploadProgress = progress;
    try {
      const target = nodeStorage.backup.getDirectUploadTarget(
        job.id,
        job.uploadToken,
      );
      const response = await this.plugin.uploadImportFile({
        id: importId,
        url: target.url,
        headers: target.headers,
      });
      return nodeStorage.backup.parseImportCompletionResponse(
        response.status,
        response.body,
      );
    } finally {
      this.activeUploadProgress = null;
    }
  }

  /**
   * Opens the Android backup picker and stages the selected backup with its commit hook.
   * Android 백업 선택기를 열고 선택된 백업을 커밋 훅과 함께 스테이징.
   *
   * @returns Prepared Android backup data, or `null` when cancelled. 준비된 Android 백업 데이터, 취소 시 `null`.
   */
  protected async selectBackup(): Promise<PreparedLocalBackup | null> {
    const selected = await this.plugin.openImport(
      this.remote ? { direct: true } : undefined,
    );
    if (selected.cancelled) return null;
    if (!selected.id) {
      throw new Error("Android backup import session was not created");
    }
    const id = selected.id;
    const release = async (): Promise<void> => {
      await this.plugin.closeImport({ id }).catch(() => {});
    };
    try {
      const source = createAndroidImportSource(
        this.plugin,
        id,
        Math.max(0, selected.size ?? 0),
      );
      const commitAndroidAssets = createAndroidAssetCommit(this.plugin, id);
      return {
        source,
        localProgress: { start: 50, end: 90 },
        localRestoreOptions: { beforeDatabaseApply: commitAndroidAssets },
        uploadStart: 2,
        transport: new AndroidUploadTransport(this, id),
        release,
      };
    } catch (error) {
      await release();
      throw error;
    }
  }

  private handleProgress(event: AndroidImportProgress): void {
    const bytesRead: number = Math.max(0, event.bytesRead ?? 0);
    const totalBytes: number = Math.max(0, event.totalBytes ?? 0);
    if (this.remote && event.stage === "uploading") {
      this.activeUploadProgress?.updateUpload(bytesRead, totalBytes);
      return;
    }
    const view = importProgress(event, this.remote, bytesRead, totalBytes);
    reportLocalBackupRestoreProgress("reading", {
      percent: view.percent,
      detail: view.detail,
    });
  }
}
