import type { ISqlStorage } from "../../../shared/storage/src/sqlStorage.ts";
import type { Request as ExpressRequest } from "express";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import type { WebSocket } from "ws";

// Legacy SQL settings, character cards and provider payloads have extensible
// schemas. Keep their dynamic fields at the CommonJS boundary.
export type LegacyObject = Record<string, any>;
export type SqlVendor = "postgres" | "oracle" | "azure";
export type SqlValidationState = {
  sourceRevision: number | null;
  entityPhase: boolean;
};
export interface ServerError extends Error {
  code?: string;
  recordIndex?: number;
  currentRevision?: number;
  revision?: number;
  expectedOffset?: number;
  type?: string;
  status?: number;
  statusCode?: number;
  startupOperation?: string;
}
export interface PrimaryStorageFailure {
  code: string;
  message: string;
  hint: string;
  operation: string;
  failedAt: string;
}
export interface PrimaryStorageRuntime {
  status: "starting" | "unconfigured" | "ready" | "degraded";
  vendor: SqlVendor;
  error: PrimaryStorageFailure | null;
  attemptStartedAt: string | null;
  readyAt: string | null;
}
/**
 * Outcome of one authentication evaluation, so both the express routes and
 * the hono bridge can report the same failure shape.
 * 한 번의 인증 평가의 결과입니다. express 라우트와 hono 브릿지가 같은
 * 실패 형태를 보고할 수 있게 합니다.
 */
export type AuthEvaluation =
  | { ok: true }
  | { ok: false; status: number; error: string };
export type { BackupConfig, BackupRuntime } from "./api/db/backup/routes.ts";
export interface AssetEntry {
  key: string;
  size?: number | null;
  mtime?: number;
  updatedAt?: number;
}
export interface AssetReadResult {
  exists: boolean;
  stream?: AsyncIterable<Uint8Array>;
  buffer?: Buffer;
  contentLength?: number;
  contentType?: string;
  filePath?: string;
}
export interface AssetStorage {
  type: string;
  read(key: string): Promise<AssetReadResult>;
  openReadStream?(key: string): Promise<AssetReadResult>;
  list(prefix: string): Promise<string[]>;
  getAssetDetails(): Promise<{ assets: AssetEntry[] }>;
}
export interface CharxExportEntry {
  name?: string;
  source?: string;
  dataBase64?: string;
}
export interface CharxExportBody {
  entries: CharxExportEntry[];
  filename?: string;
  previewSource?: string;
}
export interface CharxExportJob {
  /** Request body captured at job creation; released once the download starts. */
  body: CharxExportBody | null;
  status: "pending" | "streaming" | "complete" | "error";
  error: string | null;
  completion: Promise<void>;
  /** Resolves the completion promise; cleared after the download finishes. */
  resolveCompletion: (() => void) | null;
  expiresAt: number;
}
export type Request = ExpressRequest<Record<string, string>> & {
  charxExportJob?: CharxExportJob;
};
export interface ProxyStreamArgs {
  targetUrl: string;
  method: string;
  headers?: unknown;
  bodyBase64?: string;
  clientIp?: string;
  timeoutMs?: number;
  heartbeatSec?: number;
}
export interface UpstreamRequestArgs {
  method: string;
  headers?: unknown;
  bodyBuffer?: Buffer;
  timeoutMs: number;
  signal?: AbortSignal;
}
export interface UpstreamResponse {
  status: number;
  headers: Record<string, string>;
  body: IncomingMessage;
}
export interface ProxyStreamJob {
  id: string;
  createdAt: number;
  updatedAt: number;
  done: boolean;
  cleanupAt: number;
  clients: Set<WebSocket>;
  pendingEvents: string[];
  pendingBytes: number;
  abortController: AbortController;
  deadlineAt: number;
  heartbeatSec: number;
  timeoutMs: number;
}
export type AuthRequest = {
  headers: IncomingHttpHeaders;
  query?: Record<string, unknown>;
};

/**
 * Driver-specific members the server reads across every SQL vendor: pool
 * shutdown and the connection fields used to identify the storage target.
 */
export interface ServerSqlStorageVendorFields {
  /** The Postgres driver keeps no closable pool of its own. */
  close?(): Promise<void>;
  user?: string;
  tnsAlias?: string;
  server?: string;
  database?: string;
  port?: number;
}

/**
 * Storage handle the node server passes around.
 *
 * Everything storage-related is the shared `ISqlStorage` contract; the vendor
 * fields only describe how to identify and close the configured target.
 * 노드 서버가 전달하는 저장소 핸들입니다. 저장소 관련 동작은 모두 공용
 * `ISqlStorage` 계약이며, 벤더 필드는 구성된 대상의 식별과 종료 방법만 설명합니다.
 */
export type ServerSqlStorage = ISqlStorage & ServerSqlStorageVendorFields;
