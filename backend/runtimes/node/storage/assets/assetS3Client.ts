import * as http from "http";
import * as https from "https";
import type { GetObjectCommandOutput, S3Client } from "@aws-sdk/client-s3";
import type { Upload } from "@aws-sdk/lib-storage";
import { z } from "zod";
import { loadS3 } from "../../util/runtimeModules.ts";
import { MIGRATE_CONCURRENCY } from "./assetMigration.ts";

/** Schema for Node socket errors carrying a string error code. 문자열 오류 코드를 포함하는 Node 소켓 오류 스키마. */
const errorCodeSchema = z.strictObject({
  code: z.string(),
});

/** Loaded S3 SDK module surface. 로드된 S3 SDK 모듈 표면. */
export type S3Sdk = Awaited<ReturnType<typeof loadS3>>;

/** S3 client instance type. S3 클라이언트 인스턴스 타입. */
export type S3ClientType = S3Client;

/** Multipart upload manager type. 멀티파트 업로드 관리자 타입. */
export type S3UploadType = Upload;

/** Body payload of an S3 GetObject response. S3 GetObject 응답 바이트 본문. */
export type S3ResponseBody = GetObjectCommandOutput["Body"];

/** Cached SDK module so requests reuse one lazy import. 요청들이 지연 임포트 하나를 재사용하도록 캐시한 SDK 모듈. */
let cachedS3Sdk: S3Sdk | null = null;

/**
 * Lazily loads (once) the S3 SDK module bundle.
 * S3 SDK 모듈 번들을 한 번만 지연 로딩한다.
 */
export async function ensureS3Sdk(): Promise<S3Sdk> {
  if (!cachedS3Sdk) cachedS3Sdk = await loadS3();
  return cachedS3Sdk;
}

/**
 * Returns the given client or throws when the S3 client is not ready.
 * S3 클라이언트가 준비되지 않으면 예외를 던지며 주어진 클라이언트를 반환한다.
 */
export function requireS3Client(client: S3ClientType | null): S3ClientType {
  if (!client) throw new Error("S3 client is not initialized");
  return client;
}

/**
 * Creates shared keep-alive agents so S3 requests reuse TCP/TLS connections
 * instead of paying handshake cost per request.
 * S3 요청이 매번 핸드셰이크 비용을 내지 않고 TCP/TLS 연결을 재사용하도록
 * 공유 keep-alive 에이전트를 생성한다.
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
    Number.parseInt(
      process.env.HAEJEOK_S3_MAX_SOCKETS || String(defaultMaxSockets),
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
    const parsed = errorCodeSchema.safeParse(err);
    const code = parsed.success ? parsed.data.code : undefined;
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
 * Converts an S3 response body into a Buffer when fully readable.
 * 완전히 읽을 수 있는 S3 응답 본문을 Buffer로 변환한다.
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
 * Concatenates an async-iterable S3 body into a single Buffer.
 * 비동기 반복 가능 S3 본문을 단일 Buffer로 합친다.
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