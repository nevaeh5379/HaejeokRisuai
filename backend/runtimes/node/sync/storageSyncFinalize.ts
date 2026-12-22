"use strict";

import { z } from "zod";
import { createStorageSyncSummary } from "./storageSync.ts";

const summaryFieldsSchema = z.object({
  protocolVersion: z.unknown().optional(),
  revision: z.unknown().optional(),
  initialized: z.unknown().optional(),
  records: z.unknown().optional(),
  assets: z.unknown().optional(),
});

const skippedAssetsResultSchema = z.object({
  verifiedCount: z.unknown().optional(),
});

const sqlValidationResultSchema = z.object({
  sourceRevision: z.unknown().optional(),
  recordCount: z.unknown().optional(),
});

const applyReadyAssetsResultSchema = z.object({
  applied: z.unknown().optional(),
});
import type {
  RecoveryAssetStorage,
  StorageSyncRecoveryStore,
} from "./storageSyncRecovery.ts";
import { parseAssetPlan } from "./storageSyncShared.ts";
import type {
  AssetPlan,
  FinalizeSessionView,
} from "./storageSyncShared.ts";

class StorageSyncFinalizeError extends Error {
  readonly code: string;
  currentRevision?: number;

  constructor(message?: string, code: string = "finalize_preflight_failed") {
    super(message);
    this.name = "StorageSyncFinalizeError";
    this.code = code;
  }
}

function summaryFingerprint(summary?: unknown): string {
  const parsed = summaryFieldsSchema.safeParse(summary);
  const fields = parsed.success ? parsed.data : {};
  return JSON.stringify({
    protocolVersion: fields.protocolVersion,
    revision: fields.revision,
    initialized: fields.initialized,
    records: fields.records,
    assets: fields.assets,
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
  getStorageSyncSummary?: () => Promise<unknown>;
}

interface PreflightAssetStorage {
  getStats?: () => Promise<unknown>;
}

interface SqlStagingView {
  validate: (session: FinalizeSessionView) => Promise<unknown>;
}

interface AssetStagingView {
  getPlan: (session: FinalizeSessionView) => unknown;
  verifySkippedAssets: (
    session: FinalizeSessionView,
    activeStorage: unknown,
  ) => Promise<unknown>;
  applyReadyAssets: (
    session: FinalizeSessionView,
    activeStorage: unknown,
  ) => Promise<unknown>;
}

interface PreflightOptions {
  session: FinalizeSessionView;
  sqlStaging: SqlStagingView;
  assetStaging: AssetStagingView;
  sqlStorage: PreflightSqlStorage;
  assetStorage: PreflightAssetStorage;
}

export interface FinalizePreflightResult {
  status: "ready";
  targetRevision: number;
  sourceRevision: unknown;
  recordCount: unknown;
  skippedAssetsVerified: unknown;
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
  const skipped = skippedAssetsResultSchema.safeParse(skippedAssets);
  const skippedData = skipped.success ? skipped.data : {};
  const validation = sqlValidationResultSchema.safeParse(
    await sqlStaging.validate(session),
  );
  const validationData = validation.success ? validation.data : {};
  const sourceRevision = validationData.sourceRevision;
  if (sourceRevision !== session.peerRevision) {
    throw new StorageSyncFinalizeError(
      "Validated SQL source revision does not match the sync session",
      "source_revision_mismatch",
    );
  }

  return {
    status: "ready",
    targetRevision: currentSummary.revision,
    sourceRevision,
    recordCount: validationData.recordCount,
    skippedAssetsVerified: skippedData.verifiedCount,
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

  async acquire(sessionId: unknown): Promise<() => void> {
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
      sessionId: String(sessionId),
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

function asTargetChanged(error: unknown): unknown {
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
  return error;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface FinalizeTransactionContext {
  currentRevision: number;
  previousRevisionId: unknown;
  databaseInitialized: unknown;
}

interface FinalizeTransactionOutcome {
  revision: number;
  revisionId: number | null;
  sqlResult: unknown;
}

interface FinalizeSqlStorage {
  getStorageSyncSummary?: () => Promise<unknown>;
  runStorageSyncFinalizeTransaction: (
    expectedRevision: number,
    apply: (
      client: unknown,
      transactionContext: FinalizeTransactionContext,
    ) => Promise<{ sqlResult: unknown }>,
  ) => Promise<FinalizeTransactionOutcome>;
}

type ApplySqlRecords = (input: {
  session: FinalizeSessionView;
  sqlStaging: SqlStagingView;
  sqlStorage: FinalizeSqlStorage;
  client: unknown;
  transactionContext: FinalizeTransactionContext;
}) => Promise<unknown>;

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
  assetsApplied: unknown;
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
  const assets = applyReadyAssetsResultSchema.safeParse(
    await assetStaging.applyReadyAssets(session, assetStorage),
  );
  const transaction = await sqlStorage.runStorageSyncFinalizeTransaction(
    Number(session.serverRevision),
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
    assetsApplied: assets.success ? assets.data.applied : undefined,
    transaction,
  };
}

async function rollbackAssets(
  recoveryStore: StorageSyncRecoveryStore,
  sessionId: unknown,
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
  sourceRevision: unknown;
  recordCount: unknown;
  assetsApplied: unknown;
  recoveryId: unknown;
  recoveryPromoted: boolean;
  recoveryWarning: string | null;
  sqlResult: unknown;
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
      throw asTargetChanged(error);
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