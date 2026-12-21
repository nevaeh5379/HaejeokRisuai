import type { groupChat } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";

/** Asset types that map directly to a same-named directory. 같은 이름의 디렉터리에 직접 매핑되는 에셋 타입입니다. */
const DIRECT_ASSET_TYPES: ReadonlySet<string> = new Set([
  "emotion",
  "background",
  "user_icon",
  "icon",
]);

/** File extension to content category mapping. 파일 확장자와 콘텐츠 분류 매핑입니다. */
const EXTENSION_CONTENT_TYPES: ReadonlyMap<string, string> = new Map([
  ["png", "image"],
  ["jpg", "image"],
  ["jpeg", "image"],
  ["gif", "image"],
  ["webp", "image"],
  ["avif", "image"],
  ["mp3", "audio"],
  ["wav", "audio"],
  ["ogg", "audio"],
  ["flac", "audio"],
  ["mp4", "video"],
  ["webm", "video"],
  ["mov", "video"],
  ["avi", "video"],
  ["mkv", "video"],
  ["mmd", "model"],
  ["obj", "model"],
  ["safetensors", "ai"],
  ["cpkt", "ai"],
  ["onnx", "ai"],
  ["otf", "fonts"],
  ["ttf", "fonts"],
  ["woff", "fonts"],
  ["woff2", "fonts"],
  ["js", "code"],
  ["ts", "code"],
  ["lua", "code"],
]);

export function isCharacterHasAssets(char: character | groupChat) {
  if (char.type === "group") return false;

  if (char.additionalAssets && char.additionalAssets.length > 0) return true;

  if (char.emotionImages.length > 0) return true;

  if (char.ccAssets && char.ccAssets.length > 0) return true;

  return false;
}

export function getCharXAssetDirectory(asset: { type?: string; ext?: string }) {
  const type =
    asset.type !== undefined && DIRECT_ASSET_TYPES.has(asset.type)
      ? asset.type
      : "other";
  const contentType =
    asset.ext !== undefined
      ? (EXTENSION_CONTENT_TYPES.get(asset.ext) ?? "other")
      : "other";
  return { type, contentType };
}
