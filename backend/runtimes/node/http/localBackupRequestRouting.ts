function isLocalBackupImportUploadPath(path?: string): boolean {
  return /^\/api\/local-backup\/import\/jobs\/[^/]+\/(?:file|chunks)$/.test(
    path || "",
  );
}

function isLocalBackupImportFinalizePath(path?: string): boolean {
  return /^\/api\/local-backup\/import\/jobs\/[^/]+\/finalize-upload$/.test(
    path || "",
  );
}

function isLocalBackupImportControlPath(path?: string): boolean {
  const normalized: string = path || "";
  return (
    /^\/api\/local-backup\/import\/jobs\/[^/]+\/file$/.test(normalized) ||
    isLocalBackupImportFinalizePath(normalized)
  );
}

function isReadOnlyRequestMethod(method?: string): boolean {
  const normalized: string = (method || "").toUpperCase();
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