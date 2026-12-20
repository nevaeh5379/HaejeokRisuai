/**
 * Tracks blob URLs created for chat assets so stale URLs can be detected
 * after cache eviction revokes them. Eviction is the main failure mode on
 * low-spec devices: the parser's HTML cache can outlive the blob behind a
 * `src` it already embedded.
 */
const liveBlobUrls = new Set<string>();
let blobUrlRev = 0;
const blobUrlRevokedListeners = new Set<(rev: number) => void>();

export function trackObjectUrl(url: string) {
  if (url.startsWith("blob:")) liveBlobUrls.add(url);
}

export function untrackObjectUrl(url: string) {
  liveBlobUrls.delete(url);
}

export function isLiveObjectUrl(url: string) {
  return !url.startsWith("blob:") || liveBlobUrls.has(url);
}

/** Monotonic counter; bumped whenever a tracked blob URL is revoked. */
export function getBlobUrlRev() {
  return blobUrlRev;
}

/** Subscribe to blob URL revocations; returns an unsubscribe function. */
export function onBlobUrlsRevoked(listener: (rev: number) => void) {
  blobUrlRevokedListeners.add(listener);
  return () => blobUrlRevokedListeners.delete(listener);
}

/**
 * Revokes a blob object URL, removes it from the live set, and notifies revocation listeners.
 * 블롭 오브젝트 URL을 해제하고 활성 집합에서 제거한 뒤 해제 리스너에 알립니다.
 *
 * @param url - Object URL to revoke. / 해제할 오브젝트 URL입니다.
 */
export function revokeObjectUrl(url: string) {
  if (url.startsWith("blob:")) {
    if (liveBlobUrls.delete(url)) {
      blobUrlRev++;
      for (const listener of blobUrlRevokedListeners) listener(blobUrlRev);
    }
    URL.revokeObjectURL(url);
  }
}
