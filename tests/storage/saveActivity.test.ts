import { describe, expect, it } from "vitest";
import {
  beginSave,
  saving,
} from "../../frontend/ts/storage/sql/saveActivity.svelte";

describe("saveActivity", () => {
  it("increments completedSeq even when a save finishes synchronously", () => {
    const startCompleted = saving.completedSeq;
    const startFailed = saving.failedSeq;

    const finish = beginSave();
    try {
      expect(saving.state).toBe(true);
    } finally {
      finish(true);
    }

    expect(saving.state).toBe(false);
    expect(saving.completedSeq).toBe(startCompleted + 1);
    expect(saving.failedSeq).toBe(startFailed);
  });

  it("increments failedSeq without incrementing completedSeq on failure", () => {
    const startCompleted = saving.completedSeq;
    const startFailed = saving.failedSeq;

    const finish = beginSave();
    try {
      expect(saving.state).toBe(true);
    } finally {
      finish(false);
    }

    expect(saving.state).toBe(false);
    expect(saving.completedSeq).toBe(startCompleted);
    expect(saving.failedSeq).toBe(startFailed + 1);
  });
});

describe("saveActivity overlapping runs", () => {
  it("tracks overlapping saves and ignores duplicate finish calls", () => {
    const startCompleted = saving.completedSeq;
    const finishA = beginSave();
    const finishB = beginSave();

    try {
      expect(saving.state).toBe(true);
      finishA(true);
      finishA(true);
      expect(saving.state).toBe(true);
      expect(saving.completedSeq).toBe(startCompleted + 1);
    } finally {
      finishA(true);
      finishB(true);
    }

    expect(saving.state).toBe(false);
    expect(saving.completedSeq).toBe(startCompleted + 2);
  });

  it("tracks both completedSeq and failedSeq for overlapping mixed outcomes", () => {
    const startCompleted = saving.completedSeq;
    const startFailed = saving.failedSeq;
    const finishA = beginSave();
    const finishB = beginSave();

    try {
      expect(saving.state).toBe(true);
      finishA(true);
      expect(saving.state).toBe(true);
      expect(saving.completedSeq).toBe(startCompleted + 1);
      expect(saving.failedSeq).toBe(startFailed);
    } finally {
      finishA(true);
      finishB(false);
    }

    expect(saving.state).toBe(false);
    expect(saving.completedSeq).toBe(startCompleted + 1);
    expect(saving.failedSeq).toBe(startFailed + 1);
  });
});
