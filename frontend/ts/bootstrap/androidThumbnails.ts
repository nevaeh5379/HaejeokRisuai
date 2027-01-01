import { isCapacitor } from "../core/platform";
import { LoadingStatusState } from "../core/stores.svelte";
import {
  getPreparedNativeThumbnailSrc,
  prepareNativeThumbnails,
} from "../core/globalApi.svelte";
import type { SqlCharacterListItem } from "@risuai/storage-core/sqlStorage";
import type { folder } from "@risuai/protocol/domain/database.ts";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { addImageThumbnailKey } from "../boundaries/android";

const startupThumbnailWarmers: HTMLImageElement[] = [];
const IMAGE_EXTENSION_PATTERN = /\.(?:png|jpe?g|webp|avif|heic|heif|bmp)$/i;
const THUMBNAIL_BATCH_SIZE = 64;
const THUMBNAIL_WARMUP_COUNT = 16;

/**
 * Collects every image path referenced by the character list and the
 * character order folders, keeping only known image extensions.
 * 캐릭터 목록과 캐릭터 순서 폴더가 참조하는 모든 이미지 경로를 수집하며,
 * 알려진 이미지 확장자만 유지함.
 */
function collectThumbnailKeys(
  characters: SqlCharacterListItem[],
  characterOrder: (string | folder)[],
): Set<string> {
  const keys = new Set<string>();
  const addImage = (value: string | null | undefined) => {
    addImageThumbnailKey(keys, IMAGE_EXTENSION_PATTERN, value ?? undefined);
  };

  const imageByCharacterId = new Map(
    characters.map((character) => [character.chaId, character.image] as const),
  );
  for (const item of characterOrder) {
    if (typeof item === "string") {
      addImage(imageByCharacterId.get(item));
    } else {
      addImage(item.imgFile);
      for (const id of item.data) {
        addImage(imageByCharacterId.get(id));
      }
    }
  }

  for (const character of characters) {
    addImage(character.image);
  }
  return keys;
}

interface ThumbnailBatchStats {
  created: number;
  cached: number;
  missing: number;
  failed: number;
}

/**
 * Prepares native thumbnails for every image in fixed-size batches,
 * aggregating the per-batch result counters.
 * 모든 이미지의 네이티브 썸네일을 고정 크기의 배치로 준비하며 배치별
 * 결과 카운터를 집계함.
 */
async function prepareThumbnailBatches(
  images: string[],
): Promise<ThumbnailBatchStats> {
  const stats: ThumbnailBatchStats = {
    created: 0,
    cached: 0,
    missing: 0,
    failed: 0,
  };
  for (let offset = 0; offset < images.length; offset += THUMBNAIL_BATCH_SIZE) {
    const batch = images.slice(offset, offset + THUMBNAIL_BATCH_SIZE);
    LoadingStatusState.text = `Preparing Character Thumbnails... ${offset}/${images.length}`;
    try {
      const result = await prepareNativeThumbnails(batch, 128, 128);
      stats.created += result.created;
      stats.cached += result.cached;
      stats.missing += result.missing;
      stats.failed += result.failed;
    } catch (error) {
      console.warn("[Startup] Failed to prepare native thumbnail batch", error);
      stats.failed += batch.length;
    }
  }
  LoadingStatusState.text = `Preparing Character Thumbnails... ${images.length}/${images.length}`;
  return stats;
}

/**
 * Decodes the first thumbnails ahead of time so opening the sidebar never
 * waits for decode work.
 * 사이드바를 열 때 디코드 대기 없이 열릴 수 있도록 앞부분의 썸네일을
 * 미리 디코드함.
 */
async function warmupCharacterIcons(images: string[]): Promise<void> {
  LoadingStatusState.text = "Warming Character Icons...";
  startupThumbnailWarmers.length = 0;
  await Promise.all(
    images.slice(0, THUMBNAIL_WARMUP_COUNT).map(async (loc) => {
      const src = getPreparedNativeThumbnailSrc(loc);
      if (!src) return;
      const image = new Image();
      image.decoding = "async";
      image.src = src;
      startupThumbnailWarmers.push(image);
      try {
        await image.decode();
      } catch {
        // A missing/corrupt icon falls back through the normal lazy path later.
      }
    }),
  );
}

/**
 * Android sidebar icons use persistent 128px native thumbnails. Build any
 * missing ones while the startup screen is still visible so opening the
 * sidebar never has to compete with decode/resize/WebP work.
 * Android 사이드바 아이콘은 지속적인 128px 네이티브 썸네일을 사용한다. 시작
 * 화면이 아직 보이는 동안 없는 썸네일을 만들어 사이드바를 열 때
 * 디코드/리사이즈/WebP 작업과 경쟁하지 않도록 한다.
 */
export async function prepareAndroidCharacterThumbnails() {
  if (!isCapacitor) return;

  const sql = await getSqlStorage();
  const [characterCount, storedOrder] = await Promise.all([
    sql.character.count(),
    sql.setting.get("characterOrder"),
  ]);
  const characterOrder = storedOrder ?? [];
  const characters: SqlCharacterListItem[] =
    characterCount > 0
      ? await sql.character.list({ offset: 0, limit: characterCount })
      : [];

  const images = [...collectThumbnailKeys(characters, characterOrder)];
  if (images.length === 0) return;

  const stats = await prepareThumbnailBatches(images);

  if (typeof Image !== "undefined") {
    await warmupCharacterIcons(images);
  }

  console.info("[Startup] Android character thumbnails ready", {
    total: images.length,
    ...stats,
  });
}