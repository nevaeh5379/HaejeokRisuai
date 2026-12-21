import type {
    AssetStorageType,
    NodeS3ServerConfig,
    ViewTarget,
} from "./StorageExplorer/types";

/** Editable backend form values derived from a server configuration.
 * 서버 구성에서 파생된 편집 가능한 백엔드 폼 값입니다. */
export interface StorageExplorerSettingsBackendForm {
    enabled: boolean;
    storageType: AssetStorageType;
    endpoint: string;
    bucket: string;
    region: string;
    forcePathStyle: boolean;
    autoCreateBucket: boolean;
    accessKeyId: string;
    azureServer: string;
    azureDatabase: string;
    azureUser: string;
    azurePort: string;
}

/** Loaded image candidate returned from the thumbnail lookup.
 * 썸네일 조회에서 반환된 로드 완료 이미지 후보입니다. */
export interface StorageExplorerSettingsImageCandidate {
    key: string;
    data: Uint8Array;
}

/**
 * Converts an unknown thrown value into a readable display message.
 * 알 수 없는 예외 값을 읽기 쉬운 표시 메시지로 변환합니다.
 *
 * @param error - Thrown error value. 발생한 오류 값입니다.
 * @returns Displayable error text. 표시 가능한 오류 텍스트입니다.
 */
export function getStorageExplorerSettingsErrorMessage(error: unknown): string {
    if (typeof error === "object" && error !== null && "message" in error) {
        const message = error.message;
        if (typeof message === "string" && message.length > 0) {
            return message;
        }
    }
    if (error instanceof Error) {
        return error.message || `${error}`;
    }
    return `${error}`;
}

/**
 * Creates the editable backend form state from a server configuration.
 * 서버 구성에서 편집 가능한 백엔드 폼 상태를 생성합니다.
 *
 * @param config - Persisted server configuration. 저장된 서버 구성입니다.
 * @returns Form state matching the backend configuration UI. 백엔드 구성 UI에 맞는 폼 상태입니다.
 */
export function createStorageExplorerSettingsBackendForm(
    config: NodeS3ServerConfig,
): StorageExplorerSettingsBackendForm {
    return {
        enabled: config.enabled,
        storageType: config.storageType,
        endpoint: config.endpoint || "",
        bucket: config.bucket || "risuai-assets",
        region: config.region || "us-east-1",
        forcePathStyle: config.forcePathStyle,
        autoCreateBucket: config.autoCreateBucket,
        accessKeyId: config.accessKeyId || "",
        azureServer: config.azureServer || "",
        azureDatabase: config.azureDatabase || "",
        azureUser: config.azureUser || "",
        azurePort: String(config.azurePort || 1433),
    };
}

/**
 * Resolves the storage target currently shown by the explorer.
 * 탐색기가 현재 표시할 저장 대상을 결정합니다.
 *
 * @param storageType - Configured asset storage type. 구성된 자산 저장 유형입니다.
 * @param enabled - Whether the configured storage is enabled. 구성된 저장소의 활성화 여부입니다.
 * @returns The matching explorer view target. 일치하는 탐색기 표시 대상입니다.
 */
export function resolveStorageExplorerSettingsViewTarget(
    storageType: AssetStorageType,
    enabled: boolean,
): ViewTarget {
    if (storageType === "azuresql") {
        return "azuresql";
    }
    if (storageType === "s3" && enabled) {
        return "s3";
    }
    return "fs";
}

/**
 * Builds an image blob from raw asset bytes without type assertions.
 * 타입 단언 없이 원본 자산 바이트로 이미지 Blob을 생성합니다.
 *
 * @param data - Raw image bytes. 원본 이미지 바이트입니다.
 * @param type - MIME type for the blob. Blob의 MIME 유형입니다.
 * @returns A blob backed by an owned buffer. 소유 버퍼로 구성된 Blob입니다.
 */
export function createStorageExplorerSettingsImageBlob(
    data: Uint8Array,
    type: string,
): Blob {
    const buffer = new ArrayBuffer(data.byteLength);
    new Uint8Array(buffer).set(data);
    return new Blob([buffer], { type });
}

/**
 * Tries each candidate key until the first non-empty image is read.
 * 첫 번째 비어 있지 않은 이미지를 읽을 때까지 각 후보 키를 시도합니다.
 *
 * @param candidates - Candidate storage keys. 후보 저장소 키 목록입니다.
 * @param read - Reader for one candidate key. 단일 후보 키 판독 함수입니다.
 * @param isCurrent - Whether the current load generation is still active. 현재 로드 세대가 유효한지 여부입니다.
 * @returns The loaded image candidate, or null when none is available. 로드된 이미지 후보 또는 없으면 null입니다.
 */
export async function findStorageExplorerSettingsImage(
    candidates: readonly string[],
    read: (key: string) => Promise<Uint8Array | null>,
    isCurrent: () => boolean,
): Promise<StorageExplorerSettingsImageCandidate | null> {
    for (const key of candidates) {
        try {
            const data = await read(key);
            if (!isCurrent()) return null;
            if (data && data.length > 0) {
                return { key, data };
            }
        } catch {
            if (!isCurrent()) return null;
        }
    }
    return null;
}
