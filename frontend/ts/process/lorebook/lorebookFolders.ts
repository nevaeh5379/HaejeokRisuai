import type { loreBook } from "@risuai/protocol/domain/database.ts";

/**
 * Collects a lorebook item and, when it is a folder, all nested descendant folders and entries.
 * 로어북 항목과 폴더인 경우 모든 중첩 하위 폴더 및 항목을 수집합니다.
 *
 * @param lore - Full lorebook array. 전체 로어북 배열.
 * @param book - Root lorebook entry or folder to remove. 제거할 루트 로어북 항목 또는 폴더.
 * @returns Set of all lorebook items in the subtree. 하위 트리에 속한 모든 로어북 항목 집합.
 */
export function getLoreBookSubtree(
  lore: readonly loreBook[],
  book: loreBook,
): Set<loreBook> {
  const removed = new Set<loreBook>([book]);
  if (book.mode !== "folder" || !book.key) {
    return removed;
  }

  const visitedFolders = new Set<string>([book.key]);
  const folders: string[] = [book.key];

  while (folders.length > 0) {
    const folderKey = folders.pop();
    if (folderKey === undefined) continue;
    for (const item of lore) {
      if (item.folder !== folderKey || removed.has(item)) continue;
      removed.add(item);
      if (item.mode === "folder" && item.key && !visitedFolders.has(item.key)) {
        visitedFolders.add(item.key);
        folders.push(item.key);
      }
    }
  }

  return removed;
}
