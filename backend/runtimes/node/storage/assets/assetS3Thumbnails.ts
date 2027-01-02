import { onBoundaryError } from "./assetErrorInfo.ts";
import { resolveThumbnailCachePath } from "./assetKeyPaths.ts";
import {
  cacheThumbBufferLocally,
  createThumbnailBuffer,
  readLocalThumbCache,
} from "./assetThumbnails.ts";
import { ensureS3Sdk, getS3BodyBuffer, requireS3Client } from "./assetS3Client.ts";
import type { S3ClientType } from "./assetS3Client.ts";
import type {
  S3ConnectionSettings,
} from "./assetStorageTypes.ts";
import type { AssetReadResult } from "../../serverTypes.ts";

/** Storage surface borrowed by the S3 thumbnail helpers. S3 썸네일 도우미가 사용하는 저장소 표면. */
export interface S3ThumbnailHost {
  client: S3ClientType | null;
  config: S3ConnectionSettings;
  thumbDir: string;
  ensureClient(): Promise<void>;
  read(hexPath: string): Promise<AssetReadResult>;
}

/** Inputs required to generate and cache an S3 thumbnail. S3 썸네일 생성 및 캐시에 필요한 정보. */
export interface S3ThumbnailRequest {
  originalBuffer: Buffer;
  width: number;
  height: number;
  thumbKey: string;
  localThumbPath: string;
  key: string;
}

/** Checks the local disk cache and then the S3 thumbnail cache. 로컬 디스크 캐시 다음 S3 썸네일 캐시를 확인한다. */
export async function readCachedS3ThumbnailPath(
  host: S3ThumbnailHost,
  localThumbPath: string,
  thumbKey: string,
): Promise<AssetReadResult | null> {
  const localHit = await readLocalThumbCache(host.thumbDir, localThumbPath);
  if (localHit) return localHit;
  return readCachedS3Thumbnail(host, thumbKey, localThumbPath);
}

/** Reads a cached thumbnail object from the S3 bucket. S3 버킷에서 캐시된 썸네일 객체를 읽는다. */
export async function readCachedS3Thumbnail(
  host: S3ThumbnailHost,
  thumbKey: string,
  localThumbPath: string,
): Promise<AssetReadResult | null> {
  const client = requireS3Client(host.client);
  const sdk = await ensureS3Sdk();
  try {
    const command = new sdk.GetObjectCommand({
      Bucket: host.config.bucket,
      Key: thumbKey,
    });
    const response = await client.send(command);
    const buffer = await getS3BodyBuffer(response.Body);
    if (!buffer || buffer.length === 0) return null;
    await cacheThumbBufferLocally(host.thumbDir, localThumbPath, buffer);
    return {
      exists: true,
      filePath: localThumbPath,
      buffer: buffer,
      contentType: "image/webp",
      contentLength: buffer.length,
    };
  } catch {
    // If not found in S3, proceed to generate from original.
    // S3에서 찾을 수 없으면 원본에서 생성한다.
    return null;
  }
}

/** Generates a thumbnail, caches it locally, and queues the S3 upload. 썸네일을 생성하고 로컬에 캐시한 뒤 S3 업로드를 대기시킨다. */
export async function tryGenerateS3Thumbnail(
  host: S3ThumbnailHost,
  request: S3ThumbnailRequest,
): Promise<AssetReadResult | null> {
  try {
    const thumbBuffer = await createThumbnailBuffer(
      request.originalBuffer,
      request.width,
      request.height,
    );
    if (!thumbBuffer || thumbBuffer.length === 0) return null;
    await cacheThumbBufferLocally(
      host.thumbDir,
      request.localThumbPath,
      thumbBuffer,
    );

    const client = requireS3Client(host.client);
    const sdk = await ensureS3Sdk();
    client
      .send(
        new sdk.PutObjectCommand({
          Bucket: host.config.bucket,
          Key: request.thumbKey,
          Body: thumbBuffer,
          ContentType: "image/webp",
        }),
      )
      .catch(
        onBoundaryError((err) => {
          console.warn(
            `[S3 Storage] Failed to cache thumbnail "${request.thumbKey}": ${err.message}`,
          );
        }),
      );

    return {
      exists: true,
      filePath: request.localThumbPath,
      buffer: thumbBuffer,
      contentLength: thumbBuffer.length,
      contentType: "image/webp",
    };
  } catch (err) {
    console.warn(
      '[S3 Storage] Thumbnail generation error for "%s":',
      request.key,
      err,
    );
    return null;
  }
}

/** Best-effort eagerly generates and persists a 128x128 thumbnail. 최선 시도로 128x128 썸네일을 즉시 생성하고 저장한다. */
export async function eagerGenerateS3Thumbnail(
  host: S3ThumbnailHost,
  hexPath: string,
  key: string,
  buffer: Buffer,
): Promise<void> {
  await host.ensureClient();
  const width = 128;
  const height = 128;
  try {
    const thumbBuffer = await createThumbnailBuffer(buffer, width, height);
    if (!thumbBuffer || thumbBuffer.length === 0) return;
    const thumbKey = `thumbnails/${key}_${width}x${height}.webp`;
    const localThumbPath = resolveThumbnailCachePath(
      host.thumbDir,
      hexPath,
      width,
      height,
    );
    if (!localThumbPath) return;
    await cacheThumbBufferLocally(host.thumbDir, localThumbPath, thumbBuffer);

    const client = requireS3Client(host.client);
    const sdk = await ensureS3Sdk();
    await client.send(
      new sdk.PutObjectCommand({
        Bucket: host.config.bucket,
        Key: thumbKey,
        Body: thumbBuffer,
        ContentType: "image/webp",
      }),
    );
  } catch {
    // Eager thumbnail generation is best effort.
    // 즉시 썸네일 생성은 최선 시도로 수행한다.
  }
}