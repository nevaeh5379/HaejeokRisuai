import type { groupChat } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";

export function isCharacterHasAssets(char: character | groupChat) {
  if (char.type === "group") return false;

  if (char.additionalAssets && char.additionalAssets.length > 0) return true;

  if (char.emotionImages && char.emotionImages.length > 0) return true;

  if (char.ccAssets && char.ccAssets.length > 0) return true;

  return false;
}

export function getCharXAssetDirectory(asset: { type?: string; ext?: string }) {
  let type = "other";
  let contentType = "other";
  switch (asset.type) {
    case "emotion":
    case "background":
    case "user_icon":
    case "icon":
      type = asset.type;
      break;
  }
  switch (asset.ext) {
    case "png":
    case "jpg":
    case "jpeg":
    case "gif":
    case "webp":
    case "avif":
      contentType = "image";
      break;
    case "mp3":
    case "wav":
    case "ogg":
    case "flac":
      contentType = "audio";
      break;
    case "mp4":
    case "webm":
    case "mov":
    case "avi":
    case "mkv":
      contentType = "video";
      break;
    case "mmd":
    case "obj":
      contentType = "model";
      break;
    case "safetensors":
    case "cpkt":
    case "onnx":
      contentType = "ai";
      break;
    case "otf":
    case "ttf":
    case "woff":
    case "woff2":
      contentType = "fonts";
      break;
    case "js":
    case "ts":
    case "lua":
      contentType = "code";
  }
  return { type, contentType };
}
