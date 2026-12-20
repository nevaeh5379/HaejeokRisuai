import type { ListObjectsV2CommandOutput } from "@aws-sdk/client-s3";
import { toEpochMillis } from "./assetConvert.ts";
import { isImageKey } from "./assetKeyPaths.ts";
import type { AssetDetailEntry } from "./assetStorageTypes.ts";

/** One bucket listing page of image keys and existing thumbnails.
 * 이미지 키와 기존 썸네일로 이루어진 하나의 버킷 목록 페이지입니다. */
export interface BucketContentsPage {
  imageKeys: string[];
  existingThumbs: Set<string>;
}

/** One page aggregate of object count and bytes. 객체 수와 바이트의 페이지 집계입니다. */
export interface ListPageAggregate {
  objects: number;
  bytes: number;
}

/**
 * Collects image keys and thumbnail keys from one listing page.
 * 하나의 목록 페이지에서 이미지 키와 썸네일 키를 수집합니다.
 */
export function collectBucketContents(
  response: ListObjectsV2CommandOutput,
  page: BucketContentsPage,
): void {
  const contents = response.Contents;
  if (!contents) return;
  for (const item of contents) {
    if (!item.Key) continue;
    if (item.Key.startsWith("thumbnails/")) page.existingThumbs.add(item.Key);
    else if (isImageKey(item.Key)) page.imageKeys.push(item.Key);
  }
}

/**
 * Collects non-thumbnail asset keys from one listing page.
 * 하나의 목록 페이지에서 썸네일이 아닌 자산 키를 수집합니다.
 */
export function collectListPageKeys(
  response: ListObjectsV2CommandOutput,
  keys: string[],
): void {
  const contents = response.Contents;
  if (!contents) return;
  for (const item of contents) {
    if (item.Key && !item.Key.startsWith("thumbnails/")) {
      keys.push(item.Key);
    }
  }
}

/**
 * Aggregates object count and bytes of one listing page.
 * 하나의 목록 페이지의 객체 수와 바이트를 집계합니다.
 */
export function sumListPage(
  response: ListObjectsV2CommandOutput,
): ListPageAggregate {
  const contents = response.Contents;
  let objects = 0;
  let bytes = 0;
  if (contents) {
    for (const item of contents) {
      objects++;
      bytes += item.Size || 0;
    }
  }
  return { objects, bytes };
}

/**
 * Collects detail entries of one listing page and returns its bytes.
 * 하나의 목록 페이지의 상세 항목을 수집하고 바이트를 반환합니다.
 */
export function collectDetailPage(
  response: ListObjectsV2CommandOutput,
  assets: AssetDetailEntry[],
): number {
  const contents = response.Contents;
  let pageBytes = 0;
  if (contents) {
    for (const item of contents) {
      if (!item.Key) continue;
      const size = item.Size || 0;
      assets.push({
        key: item.Key,
        size,
        mtime: toEpochMillis(item.LastModified),
      });
      pageBytes += size;
    }
  }
  return pageBytes;
}