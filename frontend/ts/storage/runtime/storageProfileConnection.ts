import { isCapacitor, isNodeServer, isTauri } from "../../core/platform";
import { z } from "zod";
import { NodeStorage } from "../files/nodeStorage";
import { createRemoteNodeApiClient } from "./nodeApiClient";
import type { NodeApiClient } from "@risuai/storage-remote/nodeApiClient";
import {
  StorageProfileFactory,
  type RemoteStorageProfile,
  type StorageProfilePlatform,
} from "./storageProfile";

const globalProtocolSchema = z.strictObject({
  location: z.strictObject({
    protocol: z.string(),
  }),
});

/**
 * Reads the current page protocol from the global location object.
 * 전역 위치 객체에서 현재 페이지 프로토콜을 읽음.
 */
function readPageProtocol(): string | undefined {
  const parsed = globalProtocolSchema.safeParse(globalThis);
  return parsed.success ? parsed.data.location.protocol : undefined;
}

export function getCurrentStorageProfilePlatform(): StorageProfilePlatform {
  if (isNodeServer) return "node";
  if (isTauri) return "tauri";
  if (isCapacitor) return "capacitor";
  return "web";
}

export async function connectRemoteStorageProfile(options: {
  baseUrl: string;
  allowInsecureHttp: boolean;
  password: string;
  pageProtocol?: string;
}): Promise<{
  profile: RemoteStorageProfile;
  apiClient: NodeApiClient;
  storage: NodeStorage;
}> {
  const platform = getCurrentStorageProfilePlatform();
  const profile = StorageProfileFactory.remote(options.baseUrl, {
    allowInsecureHttp: options.allowInsecureHttp,
    platform,
    pageProtocol: options.pageProtocol ?? readPageProtocol(),
  });
  const apiClient = await createRemoteNodeApiClient(profile, platform);
  const storage = new NodeStorage(apiClient);
  await storage.connectWithPassword(options.password);
  return { profile, apiClient, storage };
}
