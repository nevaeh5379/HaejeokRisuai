import type { JsonRecord } from "../../protocol/json.ts";

export type InlayAsset = {
  data: string | Blob;
  ext: string;
  height?: number;
  name: string;
  type: "image" | "video" | "audio" | "signature";
  width?: number;
};

type InlayBackupMetadata = Omit<InlayAsset, "data"> & {
  dataType: "blob" | "text";
  mime?: string;
};

export async function encodeInlayAssetBackup(
  asset: InlayAsset,
): Promise<Uint8Array> {
  const { data, ...rest } = asset;
  const isBlob = data instanceof Blob;
  const payload = isBlob
    ? new Uint8Array(await data.arrayBuffer())
    : new TextEncoder().encode(data);
  const metadata: InlayBackupMetadata = {
    ...rest,
    dataType: isBlob ? "blob" : "text",
    ...(isBlob && data.type ? { mime: data.type } : {}),
  };
  const metadataBytes = new TextEncoder().encode(JSON.stringify(metadata));
  const output = new Uint8Array(
    4 + metadataBytes.byteLength + payload.byteLength,
  );
  new DataView(output.buffer).setUint32(0, metadataBytes.byteLength, true);
  output.set(metadataBytes, 4);
  output.set(payload, 4 + metadataBytes.byteLength);
  return output;
}

const INLAY_ASSET_TYPES = ["image", "video", "audio", "signature"] as const;

function isInlayAssetType(value: unknown): value is InlayAsset["type"] {
  return INLAY_ASSET_TYPES.some((type) => type === value);
}

function isJsonObject(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function decodeInlayAssetBackup(data: Uint8Array): InlayAsset {
  if (data.byteLength < 4) throw new Error("Invalid inlay backup payload");
  const metadataLength = new DataView(
    data.buffer,
    data.byteOffset,
    data.byteLength,
  ).getUint32(0, true);
  if (
    metadataLength === 0 ||
    metadataLength > 1024 * 1024 ||
    4 + metadataLength > data.byteLength
  ) {
    throw new Error("Invalid inlay backup metadata length");
  }

  const metadata: unknown = JSON.parse(
    new TextDecoder().decode(data.subarray(4, 4 + metadataLength)),
  );
  if (!isJsonObject(metadata)) {
    throw new Error("Invalid inlay backup metadata");
  }

  const { name, ext, type, dataType, mime, width, height } = metadata;
  if (
    typeof name !== "string" ||
    typeof ext !== "string" ||
    !isInlayAssetType(type) ||
    (dataType !== "blob" && dataType !== "text")
  ) {
    throw new Error("Invalid inlay backup metadata");
  }

  const payload = data.subarray(4 + metadataLength);
  const restoredData =
    dataType === "blob"
      ? new Blob([new Uint8Array(payload)], {
          type: typeof mime === "string" ? mime : "",
        })
      : new TextDecoder().decode(payload);
  return {
    name,
    ext,
    type,
    ...(typeof width === "number" ? { width } : {}),
    ...(typeof height === "number" ? { height } : {}),
    data: restoredData,
  };
}
