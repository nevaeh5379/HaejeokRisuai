import { z } from "zod";
import { isTauriLinux, isTauri, isCapacitorAndroid } from "./platform";
import { appVer } from "./appVersion";

const channelKey = "risu_update_channel";
const channelSchema = z.enum(["stable", "build"]);
export type UpdateChannel = z.infer<typeof channelSchema>;

export async function canChooseUpdateChannel(): Promise<boolean> {
  if (!isTauriLinux) return isTauri || isCapacitorAndroid;
  const { invoke } = await import("@tauri-apps/api/core");
  return !z.boolean().parse(await invoke("is_package_managed"));
}

export function getUpdateChannel(): UpdateChannel {
  const stored = localStorage.getItem(channelKey);
  if (stored === null) return appVer.startsWith("v") ? "stable" : "build";
  return channelSchema.parse(stored);
}

export function setUpdateChannel(value: string): void {
  localStorage.setItem(channelKey, channelSchema.parse(value));
}
