
import { z } from "zod";

export type InlayAsset = {
  data: string | Blob;
  ext: string;
  height?: number;
  name: string;
  type: "image" | "video" | "audio" | "signature";
  width?: number;
};

const inlayBackupMetadataSchema = z.object({
  name: z.string(),
  ext: z.string(),
  type: z.enum(["image", "video", "audio", "signature"]),
  dataType: z.enum(["blob", "text"]),
  mime: z.string().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
});

type InlayBackupMetadata = z.infer<typeof inlayBackupMetadataSchema>;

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

/**
 * Builds an {@link InlayAsset} from validated backup metadata and raw payload bytes.
 * 검증된 백업 메타데이터와 원본 페이로드 바이트로 {@link InlayAsset}을 생성한다.
 *
 * @param metadata - Validated inlay backup metadata. 검증된 인레이 백업 메타데이터.
 * @param payload - Raw binary or UTF-8 text payload. 원본 바이너리 또는 UTF-8 텍스트 페이로드.
 * @returns Reconstructed inlay asset object. 복원된 인레이 에셋 객체.
 */
function buildInlayAsset(
  metadata: InlayBackupMetadata,
  payload: Uint8Array,
): InlayAsset {
  const restoredData =
    metadata.dataType === "blob"
      ? new Blob([new Uint8Array(payload)], { type: metadata.mime ?? "" })
      : new TextDecoder().decode(payload);
  return {
    name: metadata.name,
    ext: metadata.ext,
    type: metadata.type,
    ...(metadata.width !== undefined ? { width: metadata.width } : {}),
    ...(metadata.height !== undefined ? { height: metadata.height } : {}),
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

/**
 * Decodes a length-prefixed inlay backup payload into an {@link InlayAsset}.
 * 길이 접두 인레이 백업 페이로드를 {@link InlayAsset}으로 디코딩한다.
 *
 * @param data - Raw inlay backup bytes. 원본 인레이 백업 바이트.
 * @returns Decoded inlay asset. 디코딩된 인레이 에셋.
 */
export function decodeInlayAssetBackup(data: Uint8Array): InlayAsset {
  const metadataLength = readInlayMetadataLength(data);
  const parsed = inlayBackupMetadataSchema.safeParse(
    JSON.parse(new TextDecoder().decode(data.subarray(4, 4 + metadataLength))),
  );
  if (!parsed.success) {
    throw new Error("Invalid inlay backup metadata");
  }
  return buildInlayAsset(parsed.data, data.subarray(4 + metadataLength));
}
