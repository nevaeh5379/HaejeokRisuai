"use strict";

import type { SqlStorageSyncSummary } from "../../../../shared/storage/src/sqlStorage.ts";
import {
  createStorageSyncSummary,
  type StorageSyncSummary,
} from "./storageSync.ts";
import type {
  RecoveryAssetStorage,
  StorageSyncRecoveryStore,
} from "./storageSyncRecovery.ts";
import { parseAssetPlan } from "./storageSyncShared.ts";
import type {
  AssetPlan,
  FinalizeSessionView,
} from "./storageSyncShared.ts";
import type { StorageSyncSqlValidationResult } from "./storageSyncSqlRecords.ts";

class StorageSyncFinalizeError extends Error {
  readonly code: string;
  currentRevision?: number;

  constructor(message?: string, code: string = "finalize_preflight_failed") {
    super(message);
    this.name = "StorageSyncFinalizeError";
    this.code = code;
  }
}

function summaryFingerprint(summary?: StorageSyncSummary): string {
  return JSON.stringify({
    protocolVersion: summary?.protocolVersion,
    revision: summary?.revision,
    initialized: summary?.initialized,
    records: summary?.records,
    assets: summary?.assets,
  });
}

function assertReadySession(session?: FinalizeSessionView): void {
  if (
    !session ||
    session.role !== "target" ||
    session.direction !== "local-to-remote"
  ) {
    throw new StorageSyncFinalizeError(
      "Storage sync session is not a local-to-remote target session",
      "invalid_finalize_session",
    );
  }

  if (session.status !== "sql-ready") {
    throw new StorageSyncFinalizeError(
      "Storage sync session has not finished SQL staging",
      "sql_not_ready",
    );
  }
}

interface PreflightSqlStorage {
  getStorageSyncSummary?: () => Promise<SqlStorageSyncSummary | null>;
}

export interface SqlStagingView {
  validate: (session: FinalizeSessionView) => Promise<StorageSyncSqlValidationResult>;
}

export interface AssetStagingView {
  getPlan: (session: FinalizeSessionView) => AssetPlan;
  verifySkippedAssets: (
    session: FinalizeSessionView,
    activeStorage: RecoveryAssetStorage,
  ) => Promise<{ verifiedCount: number }>;
  applyReadyAssets: (
    session: FinalizeSessionView,
    activeStorage: RecoveryAssetStorage,
  ) => Promise<{ applied: number }>;
}

interface PreflightOptions {
  session: FinalizeSessionView;
  sqlStaging: SqlStagingView;
  assetStaging: AssetStagingView;
  sqlStorage: PreflightSqlStorage;
  assetStorage: RecoveryAssetStorage;
}

export interface FinalizePreflightResult {
  status: "ready";
  targetRevision: number;
  sourceRevision: number;
  recordCount: number;
  skippedAssetsVerified: number;
}

function requireAssetPlan(
  assetStaging: AssetStagingView,
  session: FinalizeSessionView,
): AssetPlan {
  const plan = parseAssetPlan(assetStaging.getPlan(session));
  if (!plan) {
    throw new StorageSyncFinalizeError(
      "Storage sync asset plan is invalid",
      "assets_not_ready",
    );
  }
  return plan;
}

async function preflightStorageSyncFinalize(
  options: PreflightOptions,
): Promise<FinalizePreflightResult> {
  const { session, sqlStaging, assetStaging, sqlStorage, assetStorage } =
    options;
  assertReadySession(session);

  const assetPlan = requireAssetPlan(assetStaging, session);
  if (
    assetPlan.remainingBytes !== 0 ||
    assetPlan.assets.some(
      (asset) => asset.state !== "ready" && asset.state !== "skipped",
    )
  ) {
    throw new StorageSyncFinalizeError(
      "Storage sync assets are not ready for finalize",
      "assets_not_ready",
    );
  }

  const currentSummary = await createStorageSyncSummary(sqlStorage, assetStorage);
  if (
    summaryFingerprint(currentSummary) !== summaryFingerprint(session.summary)
  ) {
    throw new StorageSyncFinalizeError(
      "Storage sync target changed while staging",
      "target_changed",
    );
  }

  const skippedAssets = await assetStaging.verifySkippedAssets(
    session,
    assetStorage,
  );
  const validation = await sqlStaging.validate(session);
  const sourceRevision = validation.sourceRevision;
  if (sourceRevision === null || sourceRevision !== session.peerRevision) {
    throw new StorageSyncFinalizeError(
      "Validated SQL source revision does not match the sync session",
      "source_revision_mismatch",
    );
  }

  return {
    status: "ready",
    targetRevision: currentSummary.revision,
    sourceRevision,
    recordCount: validation.recordCount,
    skippedAssetsVerified: skippedAssets.verifiedCount,
  };
}

export type FinalizePhase = "finalizing" | "draining";

/** Status snapshot of an idle or active storage-sync finalize gate. 유휴 또는 활성 저장소 동기화 finalize 게이트의 상태 스냅샷. */
export interface StorageSyncFinalizeStatus {
  sessionId?: string;
  startedAt?: number;
  phase?: FinalizePhase;
  activeRequests?: number;
}

interface ActiveFinalize {
  sessionId: string;
  startedAt: number;
  phase: FinalizePhase;
  token: symbol;
  resolveDrain?: () => void;
}

class StorageSyncFinalizeGate {
  private active: ActiveFinalize | null = null;
  private activeRequests = 0;

  enterRequest(): (() => void) | null {
    if (this.active) return null;
    this.activeRequests++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeRequests = Math.max(0, this.activeRequests - 1);
      const active = this.active;
      if (this.activeRequests === 0 && active?.resolveDrain) {
        const resolve = active.resolveDrain;
        delete active.resolveDrain;
        resolve();
      }
    };
  }

  private activeFor(token: symbol): ActiveFinalize | null {
    const active = this.active;
    return active !== null && active.token === token ? active : null;
  }

  async acquire(sessionId: string): Promise<() => void> {
    if (this.active) {
      throw new StorageSyncFinalizeError(
        `Storage sync finalize is already running for session ${this.active.sessionId}`,
        "finalize_in_progress",
      );
    }

    const token = Symbol("storage-sync-finalize");
    let resolveDrain: () => void = () => {};
    const drained =
      this.activeRequests === 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            resolveDrain = () => {
              resolve();
            };
          });
    this.active = {
      sessionId,
      startedAt: Date.now(),
      phase: this.activeRequests === 0 ? "finalizing" : "draining",
      token,
      resolveDrain,
    };
    await drained;
    const current = this.activeFor(token);
    if (current) current.phase = "finalizing";
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (this.activeFor(token)) this.active = null;
    };
  }

  isLocked(): boolean {
    return this.active !== null;
  }

  status(): StorageSyncFinalizeStatus {
    if (!this.active) return {};
    return {
      sessionId: this.active.sessionId,
      startedAt: this.active.startedAt,
      phase: this.active.phase,
      activeRequests: this.activeRequests,
    };
  }
}

function targetChangedError(
  error: unknown,
): StorageSyncFinalizeError | null {
  if (typeof error === "object" && error !== null && "revision" in error) {
    const revision = error.revision;
    if (typeof revision === "number" && Number.isSafeInteger(revision)) {
      const wrapped = new StorageSyncFinalizeError(
        `Storage sync target changed to revision ${revision} before commit`,
        "target_changed",
      );
      wrapped.cause = error;
      wrapped.currentRevision = revision;
      return wrapped;
    }
  }
  return null;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface FinalizeTransactionContext {
  currentRevision: number;
  previousRevisionId: number | null;
  databaseInitialized: boolean;
}

/** Outcome reported after applying staged SQL records during finalize. */
export interface FinalizeSqlApplyResult {
  /** Number of SQL records applied by the finalize transaction. */
  readonly appliedRecords: number;
}

type FinalizeSqlResult = FinalizeSqlApplyResult | void;

/** Transaction-bound SQL client used to apply staged sync records. */
export interface FinalizeSqlClient {
  /** Database dialect of the bound transaction client. */
  readonly dialect?: string;
}

interface FinalizeTransactionOutcome {
  revision: number;
  revisionId: number | null;
  sqlResult: FinalizeSqlResult;
}

interface FinalizeSqlStorage extends PreflightSqlStorage {
  runStorageSyncFinalizeTransaction: (
    expectedRevision: number,
    apply: (
      client: FinalizeSqlClient,
      transactionContext: FinalizeTransactionContext,
    ) => Promise<{ sqlResult: FinalizeSqlResult }>,
  ) => Promise<FinalizeTransactionOutcome>;
}

type ApplySqlRecords = (input: {
  session: FinalizeSessionView;
  sqlStaging: SqlStagingView;
  sqlStorage: FinalizeSqlStorage;
  client: FinalizeSqlClient;
  transactionContext: FinalizeTransactionContext;
}) => Promise<FinalizeSqlResult>;

interface FinalizeOptions {
  session: FinalizeSessionView;
  sqlStaging: SqlStagingView;
  assetStaging: AssetStagingView;
  sqlStorage: FinalizeSqlStorage;
  assetStorage: RecoveryAssetStorage;
  recoveryStore: StorageSyncRecoveryStore;
  applySqlRecords: ApplySqlRecords;
  gate: StorageSyncFinalizeGate | null;
}

interface StagedApplyResult {
  assetsApplied: number;
  transaction: FinalizeTransactionOutcome;
}

async function applyStagedSync(
  options: FinalizeOptions,
): Promise<StagedApplyResult> {
  const {
    session,
    sqlStaging,
    assetStaging,
    sqlStorage,
    assetStorage,
    recoveryStore,
    applySqlRecords,
  } = options;
  const assets = await assetStaging.applyReadyAssets(session, assetStorage);
  const transaction = await sqlStorage.runStorageSyncFinalizeTransaction(
    session.serverRevision,
    async (client, transactionContext) => {
      recoveryStore.attachDatabaseRecoveryPoint(session.id, {
        storageRevision: transactionContext.currentRevision,
        revisionId: transactionContext.previousRevisionId,
        initialized: transactionContext.databaseInitialized,
      });
      const sqlResult = await applySqlRecords({
        session,
        sqlStaging,
        sqlStorage,
        client,
        transactionContext,
      });
      return { sqlResult };
    },
  );
  return {
    assetsApplied: assets.applied,
    transaction,
  };
}

async function rollbackAssets(
  recoveryStore: StorageSyncRecoveryStore,
  sessionId: string,
  assetStorage: RecoveryAssetStorage,
  cause: unknown,
): Promise<void> {
  try {
    await recoveryStore.restoreAssets(
      recoveryStore.read(sessionId),
      assetStorage,
    );
  } catch (restoreError) {
    const rollbackError = new StorageSyncFinalizeError(
      `Storage sync failed and asset rollback also failed: ${describeError(restoreError)}`,
      "asset_rollback_failed",
    );
    rollbackError.cause = cause;
    throw rollbackError;
  }
}

interface FinalizeResult {
  status: "completed";
  revision: number;
  revisionId: number | null;
  targetRevisionBefore: number;
  sourceRevision: number;
  recordCount: number;
  assetsApplied: number;
  recoveryId: string;
  recoveryPromoted: boolean;
  recoveryWarning: string | null;
  sqlResult: FinalizeSqlResult;
}

async function finalizeStorageSyncReplacement(
  options: FinalizeOptions,
): Promise<FinalizeResult> {
  const { session, gate } = options;
  const release = gate ? await gate.acquire(session.id) : () => {};
  try {
    const preflight = await preflightStorageSyncFinalize(options);
    const assetPlan = requireAssetPlan(options.assetStaging, session);
    await options.recoveryStore.prepare(
      session,
      assetPlan,
      options.assetStorage,
    );
    const hasReadyAssets = assetPlan.assets.some(
      (asset) => asset.state === "ready",
    );
    let staged: StagedApplyResult;
    try {
      staged = await applyStagedSync(options);
    } catch (error) {
      if (hasReadyAssets) {
        await rollbackAssets(
          options.recoveryStore,
          session.id,
          options.assetStorage,
          error,
        );
      }
      const changed = targetChangedError(error);
      if (changed) throw changed;
      throw error;
    }
    let recoveryPromoted = true;
    let recoveryWarning: string | null = null;
    try {
      await options.recoveryStore.promote(session.id);
    } catch (error) {
      recoveryPromoted = false;
      recoveryWarning = describeError(error);
    }
    return {
      status: "completed",
      revision: staged.transaction.revision,
      revisionId: staged.transaction.revisionId,
      targetRevisionBefore: preflight.targetRevision,
      sourceRevision: preflight.sourceRevision,
      recordCount: preflight.recordCount,
      assetsApplied: staged.assetsApplied,
      recoveryId: session.id,
      recoveryPromoted,
      recoveryWarning,
      sqlResult: staged.transaction.sqlResult,
    };
  } finally {
    release();
  }
}

export {
  StorageSyncFinalizeError,
  StorageSyncFinalizeGate,
  finalizeStorageSyncReplacement,
  preflightStorageSyncFinalize,
  summaryFingerprint,
};
