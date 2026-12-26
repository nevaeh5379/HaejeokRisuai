import { get } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NodeApiClient } from "@risuai/storage-remote/nodeApiClient";
import type { RemoteStorageProfile } from "../../../frontend/ts/storage/runtime/storageProfile";
import { createRemoteConnectionHealthMonitor } from "../../../frontend/ts/storage/runtime/remoteConnectionHealth";
import {
  clearRemoteStorageDisconnect,
  dismissRemoteStorageDisconnect,
  openRemoteStorageDisconnectSetup,
  openStartupStorageFailureGate,
  reopenRemoteStorageDisconnectModal,
  reportRemoteStorageDisconnected,
  resetStorageProfileGate,
  storageProfileGate,
} from "../../../frontend/ts/storage/runtime/storageProfileGate";

const remoteProfile: RemoteStorageProfile = {
  version: 1,
  mode: "remote",
  baseUrl: "https://selfhost.example.com",
  allowInsecureHttp: false,
};

const otherRemoteProfile: RemoteStorageProfile = {
  version: 1,
  mode: "remote",
  baseUrl: "https://backup.example.com",
  allowInsecureHttp: false,
};

describe("storageProfileGate startup failure", () => {
  beforeEach(() => {
    resetStorageProfileGate();
  });

  it("gives startup failure precedence over disconnect reports", () => {
    openStartupStorageFailureGate(remoteProfile, "Connection refused");
    expect(get(storageProfileGate)).toEqual({
      status: "failure",
      profile: remoteProfile,
      error: "Connection refused",
    });

    reportRemoteStorageDisconnected(remoteProfile, "WS closed");
    expect(get(storageProfileGate)).toEqual({
      status: "failure",
      profile: remoteProfile,
      error: "Connection refused",
    });
  });
});

describe("storageProfileGate runtime disconnect", () => {
  beforeEach(() => {
    resetStorageProfileGate();
  });

  it("preserves dismissed state for repeated reports on the same server", () => {
    reportRemoteStorageDisconnected(remoteProfile, "Offline");
    dismissRemoteStorageDisconnect();
    reportRemoteStorageDisconnected(remoteProfile, "Timed out");
    expect(get(storageProfileGate)).toEqual({
      status: "disconnected",
      profile: remoteProfile,
      error: "Timed out",
      dismissed: true,
      showSetup: false,
    });
  });

  it("handles setup, reopen, server switch, and recovery clear", () => {
    reportRemoteStorageDisconnected(remoteProfile, "Offline");
    openRemoteStorageDisconnectSetup();
    expect(get(storageProfileGate)).toMatchObject({
      dismissed: false,
      showSetup: true,
    });

    reopenRemoteStorageDisconnectModal();
    expect(get(storageProfileGate)).toMatchObject({
      dismissed: false,
      showSetup: false,
    });

    dismissRemoteStorageDisconnect();
    reportRemoteStorageDisconnected(otherRemoteProfile, "Different host down");
    expect(get(storageProfileGate)).toEqual({
      status: "disconnected",
      profile: otherRemoteProfile,
      error: "Different host down",
      dismissed: false,
      showSetup: false,
    });

    clearRemoteStorageDisconnect();
    expect(get(storageProfileGate)).toEqual({ status: "idle" });
  });
});

describe("createRemoteConnectionHealthMonitor", () => {
  it("waits for threshold and skips disconnect when HTTP probe succeeds", async () => {
    const probeServer = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const onDisconnected = vi.fn();
    const onRecovered = vi.fn();
    const monitor = createRemoteConnectionHealthMonitor({
      getRemoteProfile: () => remoteProfile,
      probeServer,
      onDisconnected,
      onRecovered,
      failureThreshold: 2,
    });

    await monitor.recordAttemptFailure(new Error("ws error 1"));
    expect(probeServer).not.toHaveBeenCalled();
    expect(onDisconnected).not.toHaveBeenCalled();

    await monitor.recordAttemptFailure(new Error("ws error 2"));
    expect(probeServer).toHaveBeenCalledTimes(1);
    expect(onDisconnected).not.toHaveBeenCalled();
  });

  it("reports disconnect when HTTP probe fails and recovers on markConnected", async () => {
    const probeServer = vi
      .fn<() => Promise<void>>()
      .mockRejectedValue(new Error("Server unreachable"));
    const onDisconnected = vi.fn();
    const onRecovered = vi.fn();
    const monitor = createRemoteConnectionHealthMonitor({
      getRemoteProfile: () => remoteProfile,
      probeServer,
      onDisconnected,
      onRecovered,
      failureThreshold: 2,
      baseReconnectDelayMs: 1_000,
      maxReconnectDelayMs: 15_000,
    });

    expect(monitor.getReconnectDelayMs()).toBe(1_000);
    await monitor.recordAttemptFailure(new Error("first"));
    expect(monitor.getReconnectDelayMs()).toBe(2_000);
    await monitor.recordAttemptFailure(new Error("second"));
    expect(onDisconnected).toHaveBeenCalledWith(
      remoteProfile,
      "Server unreachable",
    );
    expect(monitor.getReconnectDelayMs()).toBe(4_000);

    monitor.markConnected();
    expect(onRecovered).toHaveBeenCalledTimes(1);
    expect(monitor.getReconnectDelayMs()).toBe(1_000);
  });
});

describe("NodeApiClient.getCapabilities timeout", () => {
  it("aborts promptly with a timeout error and forwards requestTimeoutMs", async () => {
    let observedTimeoutMs: number | undefined;
    const client = new NodeApiClient(remoteProfile, (_input, init) => {
      observedTimeoutMs = init?.requestTimeoutMs;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    });

    await expect(client.getCapabilities(undefined, 25)).rejects.toThrow(
      `Connection to the storage server (${remoteProfile.baseUrl}) timed out.`,
    );
    expect(observedTimeoutMs).toBe(25);
  });
});
