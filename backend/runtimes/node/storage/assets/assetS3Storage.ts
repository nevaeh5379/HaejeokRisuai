import fs from "node:fs";
import * as path from "path";
import * as os from "os";
import * as stream from "stream";
import { pipeline } from "stream/promises";
import { getContentType } from "./assetContentTypes.ts";
import {
  cacheThumbBufferLocally,
  createThumbnailBuffer,
  removeThumbCacheFiles,
} from "./assetThumbnails.ts";
import {
  hexToKey,
  isImageKey,
  keyToHex,
  normalizeAssetHexFilename,
  normalizeThumbnailDimension,
  resolveThumbnailCachePath,
} from "./assetKeyPaths.ts";
import { asError, errorMessage, errorName, errorStatusCode, onBoundaryError } from "./assetErrorInfo.ts";
import {
  formatConnectionFailure,
  optionalText,
  probeBucketAccess,
  resolveS3Credentials,
} from "./assetS3Connection.ts";
import {
  collectBucketContents,
  collectDetailPage,
  collectListPageKeys,
  sumListPage,
  type BucketContentsPage,
} from "./assetS3Listing.ts";
import {
  eagerGenerateS3Thumbnail,
  readCachedS3ThumbnailPath,
  tryGenerateS3Thumbnail,
} from "./assetS3Thumbnails.ts";
import {
  createHttpAgents,
  ensureS3Sdk,
  getS3BodyBuffer,
  requireS3Client,
  type S3ClientType,
  type S3Sdk,
  type S3UploadType,
} from "./assetS3Client.ts";
import {
  MIGRATE_STREAM_THRESHOLD,
  migrateLocalDirectory,
  rollbackRemoteDirectory,
  runThumbnailBackfill,
  type DirectoryMigrationResult,
  type MigrationProgressSink,
  type RollbackTransferResult,
  type ThumbnailBackfillOutcome,
  type ThumbnailBackfillResult,
  type ThumbnailProgressSink,
} from "./assetMigration.ts";
import type {
  AssetDetailsReport,
  AssetRemovalResult,
  AssetStorageStats,
  AssetWriteContent,
  AssetWriteStreamHandle,
  S3ConnectionSettings,
  S3ConnectionTestInput,
  S3ConnectionTestResult,
  StreamWriteOptions,
  ThumbnailReadOptions,
} from "./assetStorageTypes.ts";
import type { AssetReadResult } from "../../serverTypes.ts";
import type {
  GetObjectCommandOutput,
  ListObjectsV2CommandOutput,
} from "@aws-sdk/client-s3";

/** Constructor input for the S3 storage backend. S3 저장소 백엔드 생성자 입력. */
export interface S3StorageConstructorInput {
  endpoint?: string;
  bucket?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  region?: string;
  forcePathStyle?: boolean;
  autoCreateBucket?: boolean;
  savePath?: string;
}

/** Normalized input for creating an S3 client. S3 클라이언트 생성용 정규화 입력. */
export interface S3ClientCreationInput {
  endpoint?: string;
  region?: string;
  forcePathStyle?: boolean;
  accessKeyId?: string;
  secretAccessKey?: string;
}

/** Reports whether an SDK error indicates a missing object key. SDK 오류가 객체 키 누락을 뜻하는지 반환한다. */
function isMissingKeyError(err: Error): boolean {
  return errorName(err) === "NoSuchKey" || errorStatusCode(err) === 404;
}

/** S3 (AWS) asset storage backend. S3(AWS) 자산 저장소 백엔드. */
export class S3AssetStorage {
  /** Normalized connection settings. 정규화된 연결 설정. */
  config: S3ConnectionSettings;

  /** Local cache root for streamed thumbnails. 스트리밍 썸네일용 로컬 캐시 루트. */
  savePath: string;

  /** Local thumbnail cache directory. 로컬 썸네일 캐시 디렉터리. */
  thumbDir: string;

  /** Discriminant storage type identifier. 저장소 타입 식별자. */
  readonly type = "s3";

  /** Lazily initialized S3 client. 지연 초기화되는 S3 클라이언트. */
  client: S3ClientType | null = null;

  /** In-flight client creation promise. 진행 중인 클라이언트 생성 프로미스. */
  clientPromise: Promise<void> | null = null;

  /** Creates an S3 storage backend from configuration. 설정으로 S3 저장소 백엔드를 생성한다. */
  constructor(config: S3StorageConstructorInput, savePath: string = "") {
    this.config = {
      endpoint: config.endpoint || "",
      bucket: config.bucket || "risuai-assets",
      accessKeyId: config.accessKeyId || "",
      secretAccessKey: config.secretAccessKey || "",
      region: config.region || "us-east-1",
      forcePathStyle: config.forcePathStyle !== false,
      autoCreateBucket: config.autoCreateBucket !== false,
    };
    this.savePath =
      savePath || config.savePath || path.join(os.tmpdir(), "risuai-s3-cache");
    this.thumbDir = path.join(this.savePath, "__s3_thumbs");
  }

  /** Creates a configured S3 client with shared keep-alive agents. 공유 keep-alive 에이전트로 구성된 S3 클라이언트를 생성한다. */
  static async createClient(
    config: S3ClientCreationInput,
  ): Promise<S3ClientType> {
    const sdk = await ensureS3Sdk();
    const agents = createHttpAgents();
    const clientConfig: ConstructorParameters<S3Sdk["S3Client"]>[0] = {
      region: config.region || "us-east-1",
      forcePathStyle: config.forcePathStyle !== false,
      // Reuse a shared keep-alive agent pool so repeated S3 requests do
      // not pay TCP/TLS handshake cost on every call (critical for
      // 19k+ file migrations). Pass the agents directly via the handler
      // config so the SDK wires them onto every outgoing socket.
      requestHandler: new sdk.NodeHttpHandler({
        httpsAgent: agents.httpsAgent,
        httpAgent: agents.httpAgent,
        // Silence the "socket usage at capacity" warning by giving the
        // SDK more time to acquire a socket before it logs, and let
        // queued requests wait instead of warning loudly.
        socketAcquisitionWarningTimeout: 120000,
        // Hard cap on a single HTTP request; a stalled socket is
        // abandoned and the worker records an error instead of hanging.
        requestTimeout: 300000,
      }),
    };

    if (config.endpoint) clientConfig.endpoint = config.endpoint;

    const accessKeyId = (config.accessKeyId || "").trim();
    const secretAccessKey = (config.secretAccessKey || "").trim();

    if (accessKeyId && secretAccessKey) {
      clientConfig.credentials = {
        accessKeyId,
        secretAccessKey,
      };
    } else if (config.endpoint) {
      const envCredentials = resolveS3Credentials();
      if (envCredentials) clientConfig.credentials = envCredentials;
    }

    return new sdk.S3Client(clientConfig);
  }

  /** Tests an S3 configuration against its endpoint. S3 설정을 엔드포인트에 대해 테스트한다. */
  static async testConnection(
    config: S3ConnectionTestInput,
  ): Promise<S3ConnectionTestResult> {
    const accessKeyId = optionalText(config.accessKeyId).trim();
    const secretAccessKey = optionalText(config.secretAccessKey).trim();
    if (!accessKeyId || !secretAccessKey) {
      if (!process.env.AWS_ACCESS_KEY_ID && !process.env.RUSTFS_ACCESS_KEY) {
        return {
          success: false,
          bucketExists: false,
          message:
            'Access Key ID and Secret Access Key are required (e.g. "rustfsadmin" / "rustfsadmin" for RustFS).',
        };
      }
    }

    const sdk = await ensureS3Sdk();
    const client = await S3AssetStorage.createClient({
      endpoint: optionalText(config.endpoint),
      region: optionalText(config.region),
      forcePathStyle: config.forcePathStyle !== false,
      accessKeyId: optionalText(config.accessKeyId),
      secretAccessKey: optionalText(config.secretAccessKey),
    });
    const bucket = optionalText(config.bucket) || "risuai-assets";
    try {
      return await probeBucketAccess(
        client,
        sdk,
        bucket,
        config.autoCreateBucket !== false,
      );
    } catch (error) {
      return formatConnectionFailure(asError(error));
    }
  }

  /** Ensures the shared S3 client exists. 공유 S3 클라이언트가 존재하도록 보장한다. */
  async ensureClient(): Promise<void> {
    await ensureS3Sdk();
    if (this.client) return;
    let pending = this.clientPromise;
    if (!pending) {
      pending = S3AssetStorage.createClient(this.config)
        .then((client) => {
          this.client = client;
        })
        .catch(
          onBoundaryError((error) => {
            this.clientPromise = null;
            throw error;
          }),
        );
      this.clientPromise = pending;
    }
    await pending;
  }

  /** Initializes the client, thumbnail cache, and optional bucket creation. 클라이언트, 썸네일 캐시, 선택적 버킷 생성을 초기화한다. */
  async init(): Promise<void> {
    await this.ensureClient();
    const client = requireS3Client(this.client);
    const sdk = await ensureS3Sdk();
    if (!fs.existsSync(this.thumbDir)) {
      try {
        fs.mkdirSync(this.thumbDir, { recursive: true });
      } catch {
        // Directory creation is best effort. 디렉터리 생성은 최선 시도로 수행한다.
      }
    }

    await this.ensureBucketCreated(client, sdk);
  }

  /** Creates the configured bucket when missing. 설정된 버킷이 없을 때 생성한다. */
  async ensureBucketCreated(
    client: S3ClientType,
    sdk: S3Sdk,
  ): Promise<void> {
    if (!this.config.autoCreateBucket) return;
    const exists = await this.bucketExists(client, sdk);
    if (!exists) await this.createBucketOrWarn(client, sdk);
  }

  /** Reports whether the configured bucket exists. 설정된 버킷이 존재하는지 반환한다. */
  async bucketExists(client: S3ClientType, sdk: S3Sdk): Promise<boolean> {
    try {
      await client.send(
        new sdk.HeadBucketCommand({ Bucket: this.config.bucket }),
      );
      return true;
    } catch (err) {
      if (errorName(err) === "NotFound" || errorStatusCode(err) === 404) {
        return false;
      }
      return true;
    }
  }

  /** Creates the bucket, warning instead of throwing on failure. 버킷을 생성하되 실패 시 예외 대신 경고를 남긴다. */
  async createBucketOrWarn(client: S3ClientType, sdk: S3Sdk): Promise<void> {
    try {
      await client.send(
        new sdk.CreateBucketCommand({ Bucket: this.config.bucket }),
      );
      console.log(`[S3 Storage] Created bucket "${this.config.bucket}"`);
    } catch (createErr) {
      console.warn(
        `[S3 Storage] Could not auto-create bucket "${this.config.bucket}": ${errorMessage(createErr)}`,
      );
    }
  }

  /** Reads a hex asset from S3 into a buffer. S3에서 16진수 자산을 버퍼로 읽는다. */
  async read(hexPath: string): Promise<AssetReadResult> {
    await this.ensureClient();
    const client = requireS3Client(this.client);
    const sdk = await ensureS3Sdk();
    const key = hexToKey(hexPath);
    try {
      const command = new sdk.GetObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
      });
      const response = await client.send(command);
      const buffer = await getS3BodyBuffer(response.Body);
      return {
        exists: true,
        buffer: buffer ?? undefined,
        contentType: response.ContentType || getContentType(key),
        contentLength: buffer ? buffer.length : response.ContentLength,
      };
    } catch (err) {
      if (isMissingKeyError(asError(err))) {
        return { exists: false };
      }

      throw asError(err);
    }
  }

  /** Opens a hex asset from S3, streaming when the body is iterable. 본문이 반복 가능할 때 스트리밍하여 S3에서 16진수 자산을 연다. */
  async openReadStream(hexPath: string): Promise<AssetReadResult> {
    await this.ensureClient();
    const client = requireS3Client(this.client);
    const sdk = await ensureS3Sdk();
    const key = hexToKey(hexPath);
    try {
      const response = await client.send(
        new sdk.GetObjectCommand({
          Bucket: this.config.bucket,
          Key: key,
        }),
      );
      return await this.buildOpenStreamResult(response, key);
    } catch (err) {
      if (isMissingKeyError(asError(err))) {
        return { exists: false };
      }

      throw asError(err);
    }
  }

  /** Builds the open-stream result from a GetObject response. GetObject 응답에서 오픈-스트림 결과를 생성한다. */
  async buildOpenStreamResult(
    response: GetObjectCommandOutput,
    key: string,
  ): Promise<AssetReadResult> {
    const body = response.Body;
    if (body && typeof body === "object" && Symbol.asyncIterator in body) {
      const assetStream: AsyncIterable<Uint8Array> = body;
      return {
        exists: true,
        stream: assetStream,
        contentType: response.ContentType || getContentType(key),
        contentLength: response.ContentLength || 0,
      };
    }

    const buffer = await getS3BodyBuffer(body);
    return {
      exists: true,
      buffer: buffer ?? undefined,
      contentType: response.ContentType || getContentType(key),
      contentLength: buffer
        ? buffer.length
        : response.ContentLength || 0,
    };
  }

  /** Reads a cached or freshly generated WebP thumbnail for a hex asset. 16진수 자산의 캐시된 또는 새로 생성된 WebP 썸네일을 읽는다. */
  async readThumbnail(
    hexPath: string,
    options: ThumbnailReadOptions = {},
  ): Promise<AssetReadResult> {
    await this.ensureClient();
    const safeHexPath = normalizeAssetHexFilename(hexPath);
    if (!safeHexPath) return { exists: false };
    const width = normalizeThumbnailDimension(options.width);
    const height = normalizeThumbnailDimension(options.height);
    const key = hexToKey(safeHexPath);
    if (!isImageKey(key)) return this.read(hexPath);

    const localThumbPath = resolveThumbnailCachePath(
      this.thumbDir,
      safeHexPath,
      width,
      height,
    );
    if (!localThumbPath) return { exists: false };

    // Check local disk cache, then the S3 thumbnail cache.
    // 로컬 디스크 캐시를 먼저 확인하고 S3 썸네일 캐시를 확인한다.
    const thumbKey = `thumbnails/${key}_${width}x${height}.webp`;
    const cached = await readCachedS3ThumbnailPath(
      this,
      localThumbPath,
      thumbKey,
    );
    if (cached) return cached;

    // Not in any thumbnail cache: read original from S3.
    // 썸네일 캐시에 없으면 S3에서 원본을 읽는다.
    const original = await this.read(hexPath);
    if (
      !original.exists ||
      !original.buffer ||
      original.buffer.length === 0
    ) {
      return { exists: false };
    }

    // Generate thumbnail, cache locally, and upload to S3.
    // 썸네일을 생성하고 로컬에 캐시한 뒤 S3에 업로드한다.
    const generated = await tryGenerateS3Thumbnail(this, {
      originalBuffer: original.buffer,
      width,
      height,
      thumbKey,
      localThumbPath,
      key,
    });
    return generated ?? original;
  }

  /** Best-effort eagerly generates and persists a thumbnail. 최선 시도로 썸네일을 즉시 생성하고 저장한다. */
  async eagerGenerateThumbnail(
    hexPath: string,
    key: string,
    buffer: Buffer,
  ): Promise<void> {
    await eagerGenerateS3Thumbnail(this, hexPath, key, buffer);
  }

  /** Writes an asset body to S3 and queues eager thumbnail generation. 자산 본문을 S3에 기록하고 즉시 썸네일 생성을 대기시킨다. */
  async write(
    hexPath: string,
    content: AssetWriteContent,
  ): Promise<AssetRemovalResult> {
    await this.ensureClient();
    const client = requireS3Client(this.client);
    const sdk = await ensureS3Sdk();
    const key = hexToKey(hexPath);
    const contentType = getContentType(key);
    const command = new sdk.PutObjectCommand({
      Bucket: this.config.bucket,
      Key: key,
      Body: content,
      ContentType: contentType,
    });
    await client.send(command);

    if (
      isImageKey(key) &&
      (Buffer.isBuffer(content) || content instanceof Uint8Array)
    ) {
      this.eagerGenerateThumbnail(hexPath, key, Buffer.from(content)).catch(
        () => {},
      );
    }

    return { success: true };
  }

  /** Uploads a local file to S3 and removes it afterwards. 로컬 파일을 S3에 업로드한 뒤 제거한다. */
  async writeFromPath(
    hexPath: string,
    sourcePath: string,
  ): Promise<AssetRemovalResult> {
    await this.ensureClient();
    const client = requireS3Client(this.client);
    const sdk = await ensureS3Sdk();
    const key = hexToKey(hexPath);
    const contentType = getContentType(key);
    const stat = await fs.promises.stat(sourcePath);
    let fileBuffer: Buffer | null = null;
    if (isImageKey(key)) {
      try {
        fileBuffer = await fs.promises.readFile(sourcePath);
      } catch {
        // Buffer read is best effort. 버퍼 읽기는 최선 시도로 수행한다.
      }
    }

    const readStream = fs.createReadStream(sourcePath);
    const command = new sdk.PutObjectCommand({
      Bucket: this.config.bucket,
      Key: key,
      Body: readStream,
      ContentType: contentType,
      ContentLength: stat.size,
    });
    await client.send(command);
    await fs.promises.unlink(sourcePath).catch(() => {});

    if (fileBuffer) {
      this.eagerGenerateThumbnail(hexPath, key, fileBuffer).catch(() => {});
    }

    return { success: true };
  }

  /** Opens a multipart upload stream for a hex asset. 16진수 자산용 멀티파트 업로드 스트림을 연다. */
  createWriteStream(
    hexPath: string,
    options: StreamWriteOptions = {},
  ): AssetWriteStreamHandle {
    const key = hexToKey(hexPath);
    const contentType = getContentType(key);
    const passThrough = new stream.PassThrough();
    const chunks: Buffer[] | null =
      isImageKey(key) && options.generateThumbnail !== false ? [] : null;
    let upload: S3UploadType | null = null;
    const uploadState = { aborted: false };
    const donePromise = (async () => {
      await this.ensureClient();
      const client = requireS3Client(this.client);
      if (uploadState.aborted) throw new Error("Asset upload aborted");
      // Attach the thumbnail listener after loading, immediately before the
      // upload consumer. Otherwise it drains the stream while import() waits.
      if (chunks) {
        passThrough.on("data", (chunk: Buffer) => {
          if (chunks.length < 50) chunks.push(chunk);
        });
      }

      const sdk = await ensureS3Sdk();
      const uploadInstance = new sdk.Upload({
        client,
        params: {
          Bucket: this.config.bucket,
          Key: key,
          Body: passThrough,
          ContentType: contentType,
        },
        partSize: 5 * 1024 * 1024,
        leavePartsOnError: false,
      });
      upload = uploadInstance;
      await uploadInstance.done();
    })().then(() => {
      if (chunks && chunks.length > 0) {
        const fullBuffer: Buffer = Buffer.concat(chunks);
        this.eagerGenerateThumbnail(hexPath, key, fullBuffer).catch(() => {});
      }
      return { success: true };
    });
    return {
      stream: passThrough,
      done: () => donePromise,
      abort: async () => {
        uploadState.aborted = true;
        passThrough.destroy();
        try {
          await upload?.abort();
        } catch {
          // Abort is best effort. 중단은 최선 시도로 수행한다.
        }
      },
    };
  }

  /** Removes assets and their thumbnails from S3 and the local cache. S3와 로컬 캐시에서 자산과 썸네일을 제거한다. */
  async remove(hexPaths: string | string[]): Promise<AssetRemovalResult> {
    await this.ensureClient();
    const client = requireS3Client(this.client);
    const sdk = await ensureS3Sdk();
    const paths = Array.isArray(hexPaths) ? hexPaths : [hexPaths];
    if (paths.length === 0) return { success: true };

    // Clean local thumbnail cache
    await removeThumbCacheFiles(this.thumbDir, paths);

    const originalKeys = paths.map((p) => hexToKey(p));
    const thumbKeys = originalKeys.map(
      (k) => `thumbnails/${k}_128x128.webp`,
    );
    const allKeys = [...originalKeys, ...thumbKeys];

    if (allKeys.length === 1) {
      try {
        await client.send(
          new sdk.DeleteObjectCommand({
            Bucket: this.config.bucket,
            Key: allKeys[0],
          }),
        );
      } catch {
        // Ignore if not found. 찾지 못한 경우 무시한다.
      }
      return { success: true };
    }

    // Batch delete in chunks of 1000
    const objects = allKeys.map((k) => ({ Key: k }));
    for (let i = 0; i < objects.length; i += 1000) {
      const chunk = objects.slice(i, i + 1000);
      await client.send(
        new sdk.DeleteObjectsCommand({
          Bucket: this.config.bucket,
          Delete: {
            Objects: chunk,
            Quiet: true,
          },
        }),
      );
    }
    return { success: true };
  }

  /** Lists bucket contents once, splitting image keys from thumbnail keys. 버킷 내용을 한 번 나열하며 이미지 키와 썸네일 키를 분리한다. */
  async listBucketContents(): Promise<BucketContentsPage> {
    const client = requireS3Client(this.client);
    const sdk = await ensureS3Sdk();
    const page: BucketContentsPage = {
      imageKeys: [],
      existingThumbs: new Set<string>(),
    };
    let continuationToken: string | undefined = undefined;

    do {
      const response: ListObjectsV2CommandOutput = await client.send(
        new sdk.ListObjectsV2Command({
          Bucket: this.config.bucket,
          ContinuationToken: continuationToken,
        }),
      );
      collectBucketContents(response, page);

      continuationToken = response.NextContinuationToken;
    } while (continuationToken);

    return page;
  }

  /** Generates and persists missing 128x128 thumbnails across the bucket. 버킷 전체에서 누락된 128x128 썸네일을 생성하고 저장한다. */
  async generateMissingThumbnails(
    onProgress?: ThumbnailProgressSink,
  ): Promise<ThumbnailBackfillResult> {
    await this.ensureClient();
    const listing = await this.listBucketContents();
    const existingThumbs = listing.existingThumbs;
    return runThumbnailBackfill({
      imageKeys: listing.imageKeys,
      onProgress,
      hasExistingThumbnail: (key: string) =>
        existingThumbs.has(`thumbnails/${key}_128x128.webp`),
      attemptThumbnail: (key: string, hexPath: string) =>
        this.generateBackfillThumbnail(key, hexPath),
    });
  }

  /** Builds a backfill thumbnail for a key and reports its outcome. 키에 대한 백필 썸네일을 생성하고 결과를 반환한다. */
  async generateBackfillThumbnail(
    key: string,
    hexPath: string,
  ): Promise<ThumbnailBackfillOutcome> {
    const original = await this.read(hexPath);
    if (
      !original.exists ||
      !original.buffer ||
      original.buffer.length === 0
    ) {
      return "original-missing";
    }
    const thumbBuffer = await createThumbnailBuffer(original.buffer, 128, 128);
    if (!thumbBuffer || thumbBuffer.length === 0) return "generation-failed";

    const client = requireS3Client(this.client);
    const sdk = await ensureS3Sdk();
    await client.send(
      new sdk.PutObjectCommand({
        Bucket: this.config.bucket,
        Key: `thumbnails/${key}_128x128.webp`,
        Body: thumbBuffer,
        ContentType: "image/webp",
      }),
    );
    const localThumbPath = path.join(
      this.thumbDir,
      `${hexPath}_128x128.webp`,
    );
    await cacheThumbBufferLocally(this.thumbDir, localThumbPath, thumbBuffer);
    return "created";
  }

  /** Lists non-thumbnail asset keys, honoring an optional prefix. 선택적 접두사에 맞는 비썸네일 자산 키를 나열한다. */
  async list(prefix: string = ""): Promise<string[]> {
    await this.ensureClient();
    const client = requireS3Client(this.client);
    const sdk = await ensureS3Sdk();
    const keys: string[] = [];
    let continuationToken: string | undefined = undefined;

    do {
      const response: ListObjectsV2CommandOutput = await client.send(
        new sdk.ListObjectsV2Command({
          Bucket: this.config.bucket,
          ...(prefix ? { Prefix: prefix } : {}),
          ContinuationToken: continuationToken,
        }),
      );
      collectListPageKeys(response, keys);

      continuationToken = response.NextContinuationToken;
    } while (continuationToken);

    return keys;
  }

  /** Reports whether a hex asset key exists in the bucket. 16진수 자산 키가 버킷에 존재하는지 반환한다. */
  async exists(hexPath: string): Promise<boolean> {
    await this.ensureClient();
    const client = requireS3Client(this.client);
    const sdk = await ensureS3Sdk();
    const key = hexToKey(hexPath);
    try {
      await client.send(
        new sdk.HeadObjectCommand({
          Bucket: this.config.bucket,
          Key: key,
        }),
      );
      return true;
    } catch {
      return false;
    }
  }

  /** Aggregates bucket object count and total bytes. 버킷의 객체 수와 전체 바이트를 집계한다. */
  async getStats(): Promise<AssetStorageStats> {
    await this.ensureClient();
    const client = requireS3Client(this.client);
    const sdk = await ensureS3Sdk();
    let totalObjects = 0;
    let totalSizeBytes = 0;
    let continuationToken: string | undefined = undefined;

    do {
      const response: ListObjectsV2CommandOutput = await client.send(
        new sdk.ListObjectsV2Command({
          Bucket: this.config.bucket,
          ContinuationToken: continuationToken,
        }),
      );
      const page = sumListPage(response);
      totalObjects += page.objects;
      totalSizeBytes += page.bytes;

      continuationToken = response.NextContinuationToken;
    } while (continuationToken);

    return {
      storageType: "s3",
      bucketName: this.config.bucket,
      endpoint: this.config.endpoint || "AWS Standard",
      totalObjects,
      totalSizeBytes,
    };
  }

  /** Lists every bucket object with size and modification details. 모든 버킷 객체를 크기와 수정 정보와 함께 나열한다. */
  async getAssetDetails(): Promise<AssetDetailsReport> {
    await this.ensureClient();
    const client = requireS3Client(this.client);
    const sdk = await ensureS3Sdk();
    const assets: AssetDetailsReport["assets"] = [];
    let totalSizeBytes = 0;
    let continuationToken: string | undefined = undefined;

    do {
      const response: ListObjectsV2CommandOutput = await client.send(
        new sdk.ListObjectsV2Command({
          Bucket: this.config.bucket,
          ContinuationToken: continuationToken,
        }),
      );
      totalSizeBytes += collectDetailPage(response, assets);

      continuationToken = response.NextContinuationToken;
    } while (continuationToken);

    return {
      storageType: "s3",
      bucketName: this.config.bucket,
      endpoint: this.config.endpoint || "AWS Standard",
      totalObjects: assets.length,
      totalSizeBytes,
      assets,
    };
  }

  /** Uploads a local file during migration, streaming large files. 마이그레이션 중 로컬 파일을 업로드하며 큰 파일은 스트리밍한다. */
  async uploadMigratedFile(
    savePath: string,
    hexName: string,
    key: string,
    stat: fs.Stats,
  ): Promise<void> {
    const client = requireS3Client(this.client);
    const sdk = await ensureS3Sdk();
    // Upload directly with PutObjectCommand, bypassing this.write()
    // so we skip eager thumbnail generation during migration.
    // Generating thumbnails inline doubles PUT count and adds
    // sharp CPU contention; thumbnails can be generated on-demand
    // (readThumbnail) or via the dedicated "generate thumbnails" tool.
    const contentType = getContentType(key);
    const filePath = path.join(savePath, hexName);
    if (stat.size > MIGRATE_STREAM_THRESHOLD) {
      const readStream = fs.createReadStream(filePath);
      readStream.on("error", () => {});
      await client.send(
        new sdk.PutObjectCommand({
          Bucket: this.config.bucket,
          Key: key,
          Body: readStream,
          ContentType: contentType,
          ContentLength: stat.size,
        }),
      );
    } else {
      const data = await fs.promises.readFile(filePath);
      await client.send(
        new sdk.PutObjectCommand({
          Bucket: this.config.bucket,
          Key: key,
          Body: data,
          ContentType: contentType,
        }),
      );
    }
  }

  /** Migrates a local directory of hex files into the bucket. 16진수 파일의 로컬 디렉터리를 버킷으로 마이그레이션한다. */
  async migrateFromLocal(
    savePath: string,
    onProgress?: MigrationProgressSink,
  ): Promise<DirectoryMigrationResult> {
    await this.ensureClient();
    return migrateLocalDirectory({
      savePath,
      onProgress,
      listExistingKeys: () => this.list(),
      uploadFile: (hexName: string, key: string, stat: fs.Stats) =>
        this.uploadMigratedFile(savePath, hexName, key, stat),
    });
  }

  /** Downloads a migrated key back into the local directory. 마이그레이션된 키를 로컬 디렉터리로 다시 다운로드한다. */
  async downloadMigratedKey(savePath: string, key: string): Promise<boolean> {
    const hexName = keyToHex(key);
    const localFilePath = path.join(savePath, hexName);
    const result = await this.read(hexName);
    if (!result.exists) return false;
    if (result.stream) {
      // Stream to disk to avoid buffering the whole body in memory.
      // 전체 본문을 메모리에 버퍼링하지 않도록 디스크로 스트리밍한다.
      const writeStream = fs.createWriteStream(localFilePath);
      writeStream.on("error", () => {});
      await pipeline(result.stream, writeStream);
    } else if (result.buffer) {
      await fs.promises.writeFile(localFilePath, result.buffer);
    }
    return true;
  }

  /** Rolls the bucket listing back into a local directory. 버킷 목록을 로컬 디렉터리로 롤백한다. */
  async rollbackToLocal(
    savePath: string,
    onProgress?: MigrationProgressSink,
  ): Promise<RollbackTransferResult> {
    await this.ensureClient();
    return rollbackRemoteDirectory({
      savePath,
      onProgress,
      listKeys: () => this.list(),
      downloadKey: (key: string) => this.downloadMigratedKey(savePath, key),
    });
  }
}