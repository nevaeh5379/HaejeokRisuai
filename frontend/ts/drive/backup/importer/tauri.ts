import {
  BaseDirectory,
  mkdir,
  open as openFile,
} from "@tauri-apps/plugin-fs";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  createSequentialFileBackupSource,
  type LocalBackupSource,
} from "@risuai/backup-core/container/importSource";
import {
  LocalBackupImporter,
  type LocalBackupLocalRestorer,
  type PreparedLocalBackup,
} from "./index";

const TAURI_CHUNK_SIZE = 4 * 1024 * 1024;

/**
 * Ensures the Tauri AppData `assets` directory exists.
 * Tauri AppData `assets` 디렉터리 존재 보장.
 *
 * @param mkdirFn - Optional `mkdir` implementation override for testing. 테스트용 선택적 `mkdir` 구현.
 */
export async function ensureTauriBackupAssetsDirectory(
  mkdirFn: typeof mkdir = mkdir,
) {
  await mkdirFn("assets", {
    baseDir: BaseDirectory.AppData,
    recursive: true,
  });
}

/**
 * Reads the byte size of an open Tauri file handle and closes it.
 * 열린 Tauri 파일 핸들의 바이트 크기를 읽고 닫음.
 *
 * @param handle - Open Tauri file handle. 열린 Tauri 파일 핸들.
 * @returns Non-negative file size in bytes. 비음수 파일 크기(바이트).
 */
async function readTauriFileSize(
  handle: Awaited<ReturnType<typeof openFile>>,
): Promise<number> {
  try {
    return Math.max(0, Number((await handle.stat()).size) || 0);
  } finally {
    await handle.close();
  }
}

/**
 * Opens a Tauri backup path as a sequential pull-based source.
 * Tauri 백업 경로를 순차 풀 기반 소스로 오픈.
 *
 * @param path - Absolute path selected from the Tauri file dialog. Tauri 대화상자에서 선택한 절대 경로.
 * @returns Sequential file-backed backup source. 순차 파일 기반 백업 소스.
 */
async function openTauriSource(path: string): Promise<LocalBackupSource> {
  const metadataHandle: Awaited<ReturnType<typeof openFile>> = await openFile(
    path,
    { read: true },
  );
  const size = await readTauriFileSize(metadataHandle);
  return createSequentialFileBackupSource(
    size,
    async (): Promise<Awaited<ReturnType<typeof openFile>>> =>
      await openFile(path, { read: true }),
    {
      chunkSize: TAURI_CHUNK_SIZE,
      importerLabel: "Tauri backup importer",
    },
  );
}

/**
 * Extracts a single non-empty file path from a Tauri dialog result.
 * Tauri 대화상자 결과에서 비어 있지 않은 단일 파일 경로 추출.
 *
 * @param value - Return value from `openDialog`. `openDialog` 반환 값.
 * @returns Selected file path, or `null` when cancelled or empty. 선택한 파일 경로, 취소·빈 값이면 `null`.
 */
function readDialogSelectedPath(
  value: string | string[] | null,
): string | null {
  if (typeof value === "string") return value.length > 0 ? value : null;
  if (!Array.isArray(value)) return null;
  const first = value[0];
  if (typeof first !== "string" || first.length === 0) return null;
  return first;
}

/**
 * Coordinates picking a backup file via Tauri dialogs and running restore.
 * Tauri 파일 대화상자 선택 및 복원 실행.
 */
export class TauriImporter extends LocalBackupImporter {
  /**
   * Creates a Tauri backup importer for the current restore target.
   * 현재 복원 대상에 맞는 Tauri 백업 가져오기 객체 생성.
   *
   * @param remote - Whether to restore through a remote Node server. 원격 Node 서버 복원 여부.
   * @param restoreLocal - Local archive restore implementation. 로컬 아카이브 복원 구현.
   */
  constructor(remote: boolean, restoreLocal: LocalBackupLocalRestorer) {
    super(remote, restoreLocal);
  }

  /**
   * Opens the Tauri file dialog and stages the selected archive as a source.
   * Tauri 파일 대화상자를 열고 선택 아카이브를 소스로 스테이징.
   *
   * @returns Prepared backup source, or `null` when cancelled. 준비된 백업 소스, 취소 시 `null`.
   */
  protected async selectBackup(): Promise<PreparedLocalBackup | null> {
    const selected = await openDialog({
      multiple: false,
      filters: [
        {
          name: "RisuAI local backup",
          extensions: ["bin", "risubackup"],
        },
      ],
    });
    const path = readDialogSelectedPath(selected);
    if (path === null) return null;
    const source = await openTauriSource(path);
    return { source };
  }
}
