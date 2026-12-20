import { Writable } from "node:stream";
import type { BackupVendor } from "../api/db/backup/routes.ts";
import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";
import type { GenerationStateInput } from "../http/realtimeEvents.ts";
import type {
  AssetEntry,
  AssetReadResult,
  LegacyObject,
} from "../serverTypes.ts";
import type { AssetStorageManager } from "../storage/assetStorage.ts";

/** Typed view of the untyped asset storage manager. 타입 없는 자산 저장소 관리자의 타입 뷰입니다. */
export interface AssetManagerView {
  azureConfig: LegacyObject;
  config: LegacyObject;
  cleanLocalAssets(): Promise<LegacyObject>;
  deleteAssetKeys(keys: string[], target: string): Promise<LegacyObject>;
  getAssetDetails(target: string): Promise<LegacyObject>;
  getPublicConfig(): LegacyObject;
  getStorage(): AssetHandleView;
  getStorageByType(type: string): AssetHandleView | null;
  setConfig(body: LegacyObject): Promise<LegacyObject>;
}

/** Typed view of one active asset storage handle. 활성 자산 저장소 핸들 하나의 타입 뷰입니다. */
export interface AssetHandleView {
  createWriteStream(filePath: string): AssetWriteStreamView;
  generateMissingThumbnails(
    onProgress: (progress: LegacyObject) => void,
  ): Promise<LegacyObject>;
  getAssetDetails(): Promise<{ assets: AssetEntry[] }>;
  getStats(): Promise<LegacyObject>;
  list(prefix: string): Promise<string[]>;
  migrateFromLocal(
    savePath: string,
    onProgress: (progress: LegacyObject) => void,
  ): Promise<LegacyObject>;
  openReadStream(key: string): Promise<AssetReadResult>;
  read(key: string): Promise<AssetReadResult>;
  remove(keys: string[]): Promise<unknown>;
  rollbackToLocal(
    savePath: string,
    onProgress: (progress: LegacyObject) => void,
  ): Promise<LegacyObject>;
  type: string;
}

/** Typed view of one asset write stream. 자산 기록 스트림 하나의 타입 뷰입니다. */
export interface AssetWriteStreamView {
  abort(): Promise<void>;
  done(): Promise<void>;
  stream: Writable;
}

/** Typed view of the storage-sync finalize gate. 저장소 동기화 finalize 게이트의 타입 뷰입니다. */
export interface FinalizeGateView {
  enterRequest(): (() => void) | null;
  status(): LegacyObject;
}

/** Bridges an untyped legacy object into the JSON route shape. 타입 없는 레거시 객체를 JSON 라우트 형태로 잇습니다. */
export function asLegacyObject(value: unknown): LegacyObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return { ...value };
}

/** Bridges an untyped promise into the JSON route shape. 타입 없는 프로미스를 JSON 라우트 형태로 잇습니다. */
export function asLegacyPromise(
  value: unknown,
): Promise<LegacyObject> {
  return Promise.resolve(value).then((resolved) => asLegacyObject(resolved));
}

/** Bridges the untyped finalize gate. 타입 없는 finalize 게이트를 잇습니다. */
export function viewFinalizeGate(gate: FinalizeGateView): FinalizeGateView {
  return gate;
}

/** Bridges untyped boolean helper results. 타입 없는 불리언 도우미 결과를 잇습니다. */
export function asBooleanFlag(value: boolean): boolean {
  return Boolean(value);
}

/** Bridges untyped text helper results. 타입 없는 텍스트 도우미 결과를 잇습니다. */
export function asText(value: string): string {
  return String(value);
}

/** Bridges the untyped vendor list. 타입 없는 벤더 목록을 잇습니다. */
export function asVendorList(
  value: readonly BackupVendor[],
): readonly BackupVendor[] {
  return [...value];
}

/** Bridges the untyped sync-summary promise. 타입 없는 동기화 요약 프로미스를 잇습니다. */
export function asSummary(value: Promise<LegacyObject>): Promise<LegacyObject> {
  return value;
}

/** Bridges the untyped connection-test result. 타입 없는 연결 테스트 결과를 잇습니다. */
export function asTestResult(value: {
  success: boolean;
  error?: string;
}): { success: boolean; error?: string } {
  return { ...value };
}

/** Parses one generation-state body without type predicates. 타입 술어 없이 생성 상태 본문 하나를 파싱합니다. */
export function generationStateInput(
  value: unknown,
): GenerationStateInput | null | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return {
    chatId: objectProperty(value, "chatId"),
    lifecycleId: objectProperty(value, "lifecycleId"),
    state: objectProperty(value, "state"),
    error: objectProperty(value, "error"),
  };
}

/** Calls one object method and returns its caller-typed promise. 객체 메서드 하나를 호출하고 호출자 타입 프로미스를 반환합니다. */
function callMethodPromise<T>(
  target: object,
  key: string,
  args: [] | [string] | [string[]] | [string, (progress: LegacyObject) => void] = [],
): Promise<T> {
  const fn = objectProperty(target, key);
  if (typeof fn !== "function") {
    throw new Error(`Asset storage lacks ${key}`);
  }
  const result: unknown = Reflect.apply(fn, target, args);
  if (!(result instanceof Promise)) {
    throw new Error(`Asset storage ${key} did not return a promise`);
  }
  return result;
}

/** Calls one no-argument object method. 인자 없는 객체 메서드 하나를 호출합니다. */
function callVoidMethod<T>(target: object, key: string): Promise<T> {
  return callMethodPromise<T>(target, key);
}

/** Calls one one-argument object method. 인자 하나를 받는 객체 메서드 하나를 호출합니다. */
function callStringMethod<T>(
  target: object,
  key: string,
  arg: string,
): Promise<T> {
  return callMethodPromise<T>(target, key, [arg]);
}

/** Calls one string-array method. 문자열 배열 메서드 하나를 호출합니다. */
function callKeysMethod<T>(
  target: object,
  key: string,
  keys: string[],
): Promise<T> {
  return callMethodPromise<T>(target, key, [keys]);
}

/** Calls one progress-callback method. 진행률 콜백 메서드 하나를 호출합니다. */
function callProgressMethod<T>(
  target: object,
  key: string,
  savePath: string,
  onProgress: (progress: LegacyObject) => void,
): Promise<T> {
  return callMethodPromise<T>(target, key, [savePath, onProgress]);
}

/** Views one runtime object as an asset write stream. 런타임 객체 하나를 자산 기록 스트림으로 봅니다. */
function viewWriteStream(value: unknown): AssetWriteStreamView {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Asset write stream is unavailable");
  }
  const stream = objectProperty(value, "stream");
  if (!(stream instanceof Writable)) {
    throw new Error("Asset write stream is not writable");
  }
  return {
    abort: () => callVoidMethod<void>(value, "abort"),
    done: () => callVoidMethod<void>(value, "done"),
    stream,
  };
}

/** Views one runtime handle as the asset storage surface. 런타임 핸들 하나를 자산 저장소 표면으로 봅니다. */
function viewAssetHandle(value: unknown): AssetHandleView {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Active asset storage is unavailable");
  }
  const type = objectProperty(value, "type");
  return {
    createWriteStream: (filePath: string) => {
      const fn = objectProperty(value, "createWriteStream");
      if (typeof fn !== "function") {
        throw new Error("Asset storage lacks createWriteStream");
      }
      const stream: unknown = Reflect.apply(fn, value, [filePath]);
      return viewWriteStream(stream);
    },
    generateMissingThumbnails: (onProgress) =>
      callProgressMethod<LegacyObject>(
        value,
        "generateMissingThumbnails",
        "",
        onProgress,
      ),
    getAssetDetails: () =>
      callVoidMethod<{ assets: AssetEntry[] }>(value, "getAssetDetails"),
    getStats: () => callVoidMethod<LegacyObject>(value, "getStats"),
    list: (prefix: string) => callStringMethod<string[]>(value, "list", prefix),
    migrateFromLocal: (savePath, onProgress) =>
      callProgressMethod<LegacyObject>(
        value,
        "migrateFromLocal",
        savePath,
        onProgress,
      ),
    openReadStream: (key: string) =>
      callStringMethod<AssetReadResult>(value, "openReadStream", key),
    read: (key: string) => callStringMethod<AssetReadResult>(value, "read", key),
    remove: (keys: string[]) =>
      callKeysMethod<unknown>(value, "remove", keys),
    rollbackToLocal: (savePath, onProgress) =>
      callProgressMethod<LegacyObject>(
        value,
        "rollbackToLocal",
        savePath,
        onProgress,
      ),
    type: typeof type === "string" ? type : "",
  };
}

/** Bridges the untyped asset storage manager. 타입 없는 자산 저장소 관리자를 잇습니다. */
export function viewAssetManager(
  manager: AssetStorageManager,
): AssetManagerView {
  return {
    azureConfig: asLegacyObject(manager.azureConfig),
    config: asLegacyObject(manager.config),
    cleanLocalAssets: () => asLegacyPromise(manager.cleanLocalAssets()),
    deleteAssetKeys: (keys: string[], target: string) =>
      asLegacyPromise(manager.deleteAssetKeys(keys, target)),
    getAssetDetails: (target: string) =>
      asLegacyPromise(manager.getAssetDetails(target)),
    getPublicConfig: () => asLegacyObject(manager.getPublicConfig()),
    getStorage: () => viewAssetHandle(manager.getStorage()),
    getStorageByType: (type: string) => {
      const handle: unknown = manager.getStorageByType(type);
      return handle === null || handle === undefined
        ? null
        : viewAssetHandle(handle);
    },
    setConfig: (body: LegacyObject) => asLegacyPromise(manager.setConfig(body)),
  };
}