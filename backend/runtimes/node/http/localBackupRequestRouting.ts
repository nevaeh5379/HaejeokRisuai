function isLocalBackupImportUploadPath(path?: string): boolean {
  return /^\/api\/local-backup\/import\/jobs\/[^/]+\/(?:file|chunks)$/.test(
    String(path || ""),
  );
}

function isLocalBackupImportFinalizePath(path?: string): boolean {
  return /^\/api\/local-backup\/import\/jobs\/[^/]+\/finalize-upload$/.test(
    String(path || ""),
  );
}

function isLocalBackupImportControlPath(path?: string): boolean {
  const normalized: string = String(path || "");
  return (
    /^\/api\/local-backup\/import\/jobs\/[^/]+\/file$/.test(normalized) ||
    isLocalBackupImportFinalizePath(normalized)
  );
}

function isReadOnlyRequestMethod(method?: string): boolean {
  const normalized: string = String(method || "").toUpperCase();
  return (
    normalized === "GET" || normalized === "HEAD" || normalized === "OPTIONS"
  );
}

export {
  isLocalBackupImportControlPath,
  isLocalBackupImportFinalizePath,
  isLocalBackupImportUploadPath,
  isReadOnlyRequestMethod,
};