import localforage from "localforage";
import { isCapacitor, isNodeServer, isTauri } from "src/ts/core/platform";
import type { CapacitorStorage } from "./capacitorStorage";
import { NodeStorage } from "./nodeStorage";
import { OpfsStorage } from "./opfsStorage";
import { TauriAssetStorage } from "./tauriAssetStorage";
import type { NodeApiClient } from "@risuai/storage-remote/nodeApiClient";
import type { StorageProfile } from "../runtime/storageProfile";
import {
  createStorageSyncAssetReader,
  type StorageSyncAssetReader,
} from "../runtime/storageSyncAssetReader";

type StorageBackend =
  | LocalForage
  | NodeStorage
  | OpfsStorage
  | CapacitorStorage
  | TauriAssetStorage;

type StorageItemResult = Buffer | Uint8Array | null;

/**
 * Resolves the explicit or default asset storage profile.
 * 명시된 또는 기본 에셋 저장소 프로필을 결정합니다.
 */
function resolveStorageProfile(profile?: StorageProfile): StorageProfile {
  if (profile) return profile;
  const fallback: StorageProfile = {
    version: 1,
    mode: isNodeServer ? "remote" : "local",
  };
  return fallback;
}

/**
 * Removes legacy Risu Account sync markers from local storage.
 * 로컬 저장소에서 레거시 Risu Account 동기화 표식을 제거합니다.
 */
function clearLegacyAccountMarkers(): void {
  // Remove legacy account-sync markers. Haejeok RisuAI intentionally does
  // not integrate with Risu Account storage.
  localStorage.removeItem("accountst");
  localStorage.removeItem("dosync");
  localStorage.removeItem("fallbackRisuToken");
}

export class AutoStorage {
  /** @deprecated Haejeok RisuAI does not support Risu Account storage. */
  readonly isAccount = false;

  realStorage!: StorageBackend;
  private profile: StorageProfile | null = null;
  private initialized = false;

  async setItem(key: string, value: Uint8Array): Promise<string | null> {
    await this.Init();
    await this.realStorage.setItem(key, value);
    return null;
  }

  async getItem(
    key: string,
    options?: { thumbnail?: boolean },
  ): Promise<Buffer>;
  async getItem(
    key: string,
    options?: { thumbnail?: boolean },
  ): Promise<StorageItemResult> {
    await this.Init();
    return await this.readItem(key, options);
  }

  /**
   * Reads one item from the active backend with backend-specific options.
   * 활성 백엔드에서 백엔드별 옵션으로 항목 하나를 읽습니다.
   */
  private async readItem(
    key: string,
    options?: { thumbnail?: boolean },
  ): Promise<StorageItemResult> {
    const storage = this.realStorage;
    if (storage instanceof NodeStorage) {
      return await storage.getItem(key, options);
    }
    if (storage instanceof TauriAssetStorage) {
      return await storage.getItem(key);
    }
    if (storage instanceof OpfsStorage) {
      return await storage.getItem(key);
    }
    if ("setDriver" in storage) {
      return await storage.getItem<Buffer | Uint8Array>(key);
    }
    return await storage.getItem(key);
  }

  async keys(): Promise<string[]> {
    await this.Init();
    return await this.realStorage.keys();
  }

  async removeItem(key: string | string[]) {
    await this.Init();
    const storage = this.realStorage;
    if (storage instanceof OpfsStorage) {
      const keys = Array.isArray(key) ? key : [key];
      for (const item of keys) await storage.removeItem(item);
      return;
    }
    await storage.removeItem(key);
  }

  async getStorageSyncAssetReader(): Promise<StorageSyncAssetReader> {
    await this.Init();
    return createStorageSyncAssetReader(this.realStorage);
  }

  async listAssetKeys(prefix = "assets/"): Promise<string[]> {
    const reader = await this.getStorageSyncAssetReader();
    return await reader.listKeys(prefix);
  }

  async hasStoredData(): Promise<boolean> {
    await this.Init();
    const storage = this.realStorage;
    if (storage instanceof TauriAssetStorage) {
      return await storage.hasStoredData();
    }
    if ("length" in storage) {
      return (await storage.length()) > 0;
    }

    return (await storage.keys()).length > 0;
  }

  /**
   * Ensures a re-initialization request uses the already configured profile.
   * 재초기화 요청이 이미 구성된 프로필을 사용하는지 확인합니다.
   */
  private assertProfileCompatible(profile?: StorageProfile): void {
    if (profile && this.profile?.mode !== profile.mode) {
      throw new Error(
        "Asset storage was already initialized for a different profile. Reload before switching storage.",
      );
    }
  }

  /**
   * Creates the concrete backend selected by the storage profile and platform.
   * 저장소 프로필과 플랫폼에 따라 선택된 구체 백엔드를 생성합니다.
   */
  private async createStorage(
    profile: StorageProfile,
    nodeApiClient?: NodeApiClient | null,
  ): Promise<StorageBackend> {
    if (profile.mode === "remote") {
      if (!nodeApiClient) {
        throw new Error("Remote asset storage requires a Node API client.");
      }
      console.log("using node storage");
      return new NodeStorage(nodeApiClient);
    }
    if (isCapacitor) {
      console.log("using Capacitor native filesystem storage");
      const { CapacitorStorage } = await import("./capacitorStorage");
      return new CapacitorStorage();
    }
    if (isTauri) {
      console.log("using Tauri native filesystem storage");
      return new TauriAssetStorage();
    }
    console.log("using forage storage");
    return localforage.createInstance({ name: "risuai" });
  }

  async Init(options?: {
    profile?: StorageProfile;
    nodeApiClient?: NodeApiClient | null;
  }) {
    if (this.initialized) {
      this.assertProfileCompatible(options?.profile);
      return;
    }
    const profile = resolveStorageProfile(options?.profile);
    this.profile = profile;
    clearLegacyAccountMarkers();
    this.realStorage = await this.createStorage(
      profile,
      options?.nodeApiClient,
    );
    this.initialized = true;
  }

  listItem = this.keys;
}
