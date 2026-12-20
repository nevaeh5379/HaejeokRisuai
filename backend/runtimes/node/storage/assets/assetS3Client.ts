import * as http from "http";
import * as https from "https";
import type { GetObjectCommandOutput, S3Client } from "@aws-sdk/client-s3";
import type { Upload } from "@aws-sdk/lib-storage";
import { loadS3 } from "../../util/runtimeModules.ts";
import { objectProperty } from "../../../../../shared/protocol/objectProperty.ts";
import { MIGRATE_CONCURRENCY } from "./assetMigration.ts";

/** Loaded S3 SDK module surface. 로드된 S3 SDK 모듈 표면입니다. */
export type S3Sdk = Awaited<ReturnType<typeof loadS3>>;

/** Typed S3 client instance. 타입 지정된 S3 클라이언트 인스턴스입니다. */
export type S3ClientType = S3Client;

/** Typed multipart upload manager. 타입 지정된 멀티파트 업로드 관리자입니다. */
export type S3UploadType = Upload;

/** Body payload of one S3 GetObject response. 하나의 S3 GetObject 응답 바이트 본문입니다. */
export type S3ResponseBody = GetObjectCommandOutput["Body"];

/** Cached SDK module so 19k+ requests reuse one lazy import. 19k+ 요청이 하나의 지연 임포트를 재사용하도록 캐시된 SDK 모듈입니다. */
let cachedS3Sdk: S3Sdk | null = null;

/**
 * Lazily loads (once) the S3 SDK module bundle.
 * S3 SDK 모듈 번들을 (한 번만) 지연 로딩합니다.
 */
export async function ensureS3Sdk(): Promise<S3Sdk> {
  if (!cachedS3Sdk) cachedS3Sdk = await loadS3();
  return cachedS3Sdk;
}

/**
 * Returns the given client or throws when the S3 client is not ready.
 * S3 클라이언트가 준비되지 않으면 예외를 던지며 주어진 클라이언트를 반환합니다.
 */
export function requireS3Client(client: S3ClientType | null): S3ClientType {
  if (!client) throw new Error("S3 client is not initialized");
  return client;
}

/**
 * Creates shared keep-alive agents so many S3 requests reuse TCP/TLS
 * connections instead of paying handshake cost per request.
 * 많은 S3 요청이 요청별 핸드셰이크 비용 대신 TCP/TLS 연결을 재사용하도록
 * 공유 keep-alive 에이전트를 만듭니다.
 */
export function createHttpAgents(): {
  httpAgent: http.Agent;
  httpsAgent: https.Agent;
} {
  const keepAlive: boolean = true;
  const keepAliveMsecs: number = 30000;
  // maxSockets should be at least migration concurrency so workers don't
  // queue on the socket pool. Default to 2x concurrency for headroom.
  const concurrency = Math.max(MIGRATE_CONCURRENCY, 1);
  const defaultMaxSockets = Math.max(16, concurrency * 2);
  const maxSockets = Math.max(
    defaultMaxSockets,
    parseInt(
      process.env.RISUAI_S3_MAX_SOCKETS || String(defaultMaxSockets),
      10,
    ) || defaultMaxSockets,
  );
  const agentOpts = {
    keepAlive,
    keepAliveMsecs,
    maxSockets,
    maxFreeSockets: 8,
  };
  const httpAgent = new http.Agent(agentOpts);
  const httpsAgent = new https.Agent(agentOpts);
  // Swallow socket-level errors (EPIPE, ECONNRESET, etc.) so an abrupt peer
  // close does not crash the process via an unhandled 'error' event. The
  // SDK call that owns the socket surfaces the failure through its own
  // rejection; the agent only needs to stop Node from throwing here.
  const swallow = (err?: Error): void => {
    if (!err) return;
    const code = objectProperty(err, "code");
    if (code === "ECONNRESET" || code === "EPIPE" || code === "ECONNABORTED") {
      return;
    }
    console.warn("[S3 Storage] socket error:", err.message);
  };
  httpAgent.on("error", swallow);
  httpsAgent.on("error", swallow);
  return { httpAgent, httpsAgent };
}

/**
 * Converts one S3 response body into a Buffer when it is fully readable.
 * 완전히 읽을 수 있는 S3 응답 본문을 Buffer로 변환합니다.
 */
export async function getS3BodyBuffer(
  body: S3ResponseBody,
): Promise<Buffer | null> {
  if (!body) return null;
  if ("transformToByteArray" in body) {
    const transform = body.transformToByteArray;
    if (typeof transform === "function") {
      const bytes = await transform.call(body);
      return Buffer.from(bytes);
    }
  }
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  return collectBodyChunks(body);
}

/**
 * Concatenates one async-iterable S3 body into a single Buffer.
 * 하나의 비동기 반복 가능 S3 본문을 하나의 Buffer로 합칩니다.
 */
async function collectBodyChunks(
  body: NonNullable<S3ResponseBody>,
): Promise<Buffer | null> {
  if (!(Symbol.asyncIterator in body)) return null;
  const iterable: AsyncIterable<Uint8Array> = body;
  const chunks: Buffer[] = [];
  for await (const chunk of iterable) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}