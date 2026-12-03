import { appSettings } from "src/ts/storage/sql/settingsStorage.svelte";
import { getImageType } from "../imageType";
import { doLossyCompression } from "./lossyCompression";

export async function compressImage(data: Uint8Array) {
  if (!appSettings.imageCompression) return data;

  const type = getImageType(data);
  if (type !== "Unknown" && type !== "WEBP" && type !== "AVIF") {
    return await doLossyCompression(data);
  }

  return data;
}
