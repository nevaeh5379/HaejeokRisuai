// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  BackupApiContractError,
  validateLocalBackupExportJobCompletion,
  validateLocalBackupExportJobProgress,
  validateLocalBackupImportJobCompletion,
  validateLocalBackupImportJobProgress,
} from "../../shared/backup/src/protocol/api.ts";

describe("backup API export response validation", () => {
  it("validates export job completion responses", () => {
    expect(
      validateLocalBackupExportJobCompletion({
        status: "complete",
        error: null,
      }),
    ).toEqual({ status: "complete", error: null });

    expect(
      validateLocalBackupExportJobCompletion({ status: "complete" }),
    ).toEqual({ status: "complete" });

    expect(
      validateLocalBackupExportJobCompletion({
        status: "error",
        error: "disk full",
      }),
    ).toEqual({ status: "error", error: "disk full" });

    expect(() =>
      validateLocalBackupExportJobCompletion({
        status: "complete",
        error: 123,
      }),
    ).toThrow(BackupApiContractError);

    expect(() =>
      validateLocalBackupExportJobCompletion({
        status: "unknown",
        error: null,
      }),
    ).toThrow(BackupApiContractError);
  });

  it("validates export job progress responses", () => {
    expect(
      validateLocalBackupExportJobProgress({
        status: "streaming",
        progress: { stage: "preparing" },
      }),
    ).toEqual({
      status: "streaming",
      progress: { stage: "preparing" },
    });

    expect(
      validateLocalBackupExportJobProgress({
        status: "streaming",
        progress: { stage: "database", current: 10, total: 20 },
      }),
    ).toEqual({
      status: "streaming",
      progress: { stage: "database", current: 10, total: 20 },
    });

    expect(() =>
      validateLocalBackupExportJobProgress({
        status: "streaming",
        progress: { stage: "database", current: -1, total: 20 },
      }),
    ).toThrow(BackupApiContractError);
  });
});

describe("backup API import response validation", () => {
  it("validates import job completion responses", () => {
    expect(
      validateLocalBackupImportJobCompletion({
        status: "complete",
        error: null,
        revision: 3,
        recordCount: 100,
      }),
    ).toEqual({
      status: "complete",
      error: null,
      revision: 3,
      recordCount: 100,
    });

    expect(
      validateLocalBackupImportJobCompletion({
        status: "error",
        error: "corrupted",
      }),
    ).toEqual({ status: "error", error: "corrupted" });

    expect(() =>
      validateLocalBackupImportJobCompletion({
        status: "complete",
        error: 42,
      }),
    ).toThrow(BackupApiContractError);
  });

  it("validates import job progress responses", () => {
    expect(
      validateLocalBackupImportJobProgress({
        status: "restoring",
        progress: { stage: "finalizing" },
      }),
    ).toEqual({
      status: "restoring",
      progress: { stage: "finalizing" },
    });

    expect(
      validateLocalBackupImportJobProgress({
        status: "restoring",
        progress: {
          stage: "database",
          current: 5,
          total: 10,
          detail: "applying",
        },
      }),
    ).toEqual({
      status: "restoring",
      progress: {
        stage: "database",
        current: 5,
        total: 10,
        detail: "applying",
      },
    });
  });
});
