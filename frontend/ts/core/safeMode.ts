import { z } from "zod";
import { isCapacitorAndroid, isTauri } from "./platform";
import { nativeAppControl } from "../android/nativeAppControl";

const SafeModeGlobalSchema = z.strictObject({
  __HAEJEOK_SAFE_MODE__: z.literal(true),
});

let launchMode: Promise<boolean> | undefined;

export function isSafeModeEnabled(): Promise<boolean> {
  return (launchMode ??= resolveSafeMode());
}

async function resolveSafeMode(): Promise<boolean> {
  if (new URLSearchParams(globalThis.location.search).get("safe") === "1") {
    return true;
  }
  if (SafeModeGlobalSchema.safeParse(globalThis).success) {
    return true;
  }
  if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<boolean>("get_safe_mode");
  }
  if (isCapacitorAndroid) return (await nativeAppControl.getSafeMode()).enabled;
  return false;
}
