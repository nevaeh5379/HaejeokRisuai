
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

function parseInlayAssetType(value: unknown): InlayAsset["type"] | null {
  const match = INLAY_ASSET_TYPES.find((type) => type === value);
  return match ?? null;
}

interface InlayMetadataFields {
  name: unknown;
  ext: unknown;
  type: unknown;
  dataType: unknown;
  mime: unknown;
  width: unknown;
  height: unknown;
}

function parseInlayOptionalFields(
  value: object,
): Pick<InlayMetadataFields, "mime" | "width" | "height"> {
  return {
    mime: "mime" in value ? value.mime : undefined,
    width: "width" in value ? value.width : undefined,
    height: "height" in value ? value.height : undefined,
  };
}

function parseInlayMetadataFields(
  value: unknown,
): InlayMetadataFields | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return {
    name: "name" in value ? value.name : undefined,
    ext: "ext" in value ? value.ext : undefined,
    type: "type" in value ? value.type : undefined,
    dataType: "dataType" in value ? value.dataType : undefined,
    ...parseInlayOptionalFields(value),
  };
}

function buildInlayAsset(
  fields: InlayMetadataFields,
  payload: Uint8Array,
): InlayAsset {
  const { name, ext, type, dataType, mime, width, height } = fields;
  if (typeof name !== "string" || typeof ext !== "string") {
    throw new Error("Invalid inlay backup metadata");
  }
  const parsedType = parseInlayAssetType(type);
  if (parsedType === null) {
    throw new Error("Invalid inlay backup metadata");
  }
  if (dataType !== "blob" && dataType !== "text") {
    throw new Error("Invalid inlay backup metadata");
  }
  const restoredData =
    dataType === "blob"
      ? new Blob([new Uint8Array(payload)], {
          type: typeof mime === "string" ? mime : "",
        })
      : new TextDecoder().decode(payload);
  return {
    name,
    ext,
    type: parsedType,
    ...(typeof width === "number" ? { width } : {}),
    ...(typeof height === "number" ? { height } : {}),
    data: restoredData,
  };
}

function readInlayMetadataLength(data: Uint8Array): number {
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
  return metadataLength;
}

export function decodeInlayAssetBackup(data: Uint8Array): InlayAsset {
  const metadataLength = readInlayMetadataLength(data);
  const metadata: unknown = JSON.parse(
    new TextDecoder().decode(data.subarray(4, 4 + metadataLength)),
  );
  const fields = parseInlayMetadataFields(metadata);
  if (fields === null) {
    throw new Error("Invalid inlay backup metadata");
  }
  return buildInlayAsset(fields, data.subarray(4 + metadataLength));
}
