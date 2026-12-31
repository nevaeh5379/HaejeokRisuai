import type { RisuModule } from "@risuai/protocol/domain/legacy/module.ts";
import type { RisuPlugin } from "@risuai/protocol/domain/legacy/plugin.ts";
import type { LegacyCharacter } from "../legacyObjects";
import type {
  SnapshotNativeValue,
  SnapshotOperation,
  SnapshotValue,
} from "./databaseTransfer";
import {
  isPluginDatabaseKey,
  type PluginDatabaseFields,
} from "./host/databaseTypes";

export const DATABASE_BATCH_OPERATIONS = 256;
const DATABASE_BATCH_TEXT_UNITS = 64 * 1024;

type SnapshotSourceEntry = {
  key: string;
  read: () => unknown;
  asynchronous: boolean;
};

/**
 * Returns the value when it is a supported native snapshot leaf, otherwise null.
 * 값이 지원되는 네이티브 스냅샷 리프이면 그대로 반환하고, 아니면 null을 반환함.
 */
function readNativeSnapshotValue(value: object): SnapshotNativeValue | null {
  if (
    value instanceof Uint8Array ||
    value instanceof ArrayBuffer ||
    value instanceof Date ||
    value instanceof RegExp ||
    value instanceof Map ||
    value instanceof Set ||
    value instanceof ReadableStream
  ) {
    return value;
  }
  return null;
}

/**
 * Encodes database values into bounded snapshot operation batches.
 * 데이터베이스 값을 제한된 배치 크기의 스냅샷 연산으로 인코딩함.
 */
class SnapshotEncoder {
  #batch: SnapshotOperation[] = [];
  #textUnits = 0;
  #nextId = 0;
  #nativeOperations: SnapshotOperation[] = [];
  #post: (operations: SnapshotOperation[]) => void;

  constructor(post: (operations: SnapshotOperation[]) => void) {
    this.#post = post;
  }

  get nativeOperations(): SnapshotOperation[] {
    return this.#nativeOperations;
  }

  /**
   * Accounts for the text size carried by one operation.
   * 연산 하나가 운반하는 텍스트 크기를 누적함.
   *
   * @param operation - Operation to account for. 누적할 연산.
   */
  #accountTextUnits(operation: SnapshotOperation): void {
    if (operation[0] === "set") {
      if (typeof operation[2] === "string") this.#textUnits += operation[2].length;
      if (operation[3][0] === 0 && typeof operation[3][1] === "string") {
        this.#textUnits += operation[3][1].length;
      }
    } else if (
      operation[0] === "root" &&
      operation[2][0] === 0 &&
      typeof operation[2][1] === "string"
    ) {
      this.#textUnits += operation[2][1].length;
    }
  }

  flush(): void {
    if (!this.#batch.length) return;
    const operations = this.#batch;
    this.#batch = [];
    this.#textUnits = 0;
    this.#post(operations);
  }

  emit(operation: SnapshotOperation): void {
    this.#batch.push(operation);
    this.#accountTextUnits(operation);
    if (
      this.#batch.length >= DATABASE_BATCH_OPERATIONS ||
      this.#textUnits >= DATABASE_BATCH_TEXT_UNITS
    ) {
      this.flush();
    }
  }

  /**
   * Encodes one top-level root value with a fresh identity map.
   * 새로운 식별자 맵으로 최상위 루트 값 하나를 인코딩함.
   *
   * @param root - Root value to encode. 인코딩할 루트 값.
   * @returns Encoded snapshot value. 인코딩된 스냅샷 값.
   */
  encodeRoot(root: unknown): SnapshotValue {
    return this.encode(root, new WeakMap<object, number>(), null, true);
  }

  encode(
    value: unknown,
    cloned: WeakMap<object, number>,
    original: object | null,
    topLevel: boolean,
  ): SnapshotValue {
    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean" ||
      typeof value === "undefined"
    ) {
      return [0, value];
    }
    if (typeof value !== "object") return [0, undefined];
    return this.encodeObject(value, cloned, original, topLevel);
  }

  /**
   * Encodes an object value: a revisited identity, an array, a plain object,
   * a `toJSON` result, or an opaque native leaf.
   * オブジェクト値をエンコードします。再訪した同一性、配列、通常のオブジェクト、
   * `toJSON` の結果、または不透明なネイティブ・リーフとして処理します。
   *
   * @param value - Object value to encode. エンコードするオブジェクト値です。
   * @param cloned - Identity map for this root. このルートの同一性マップです。
   * @param original - Original instance mapped to the same id, if any. 同じ id に
   * マップされた元のインスタンスがあればそれです。
   * @param topLevel - Whether the value is a root value. ルート値かどうかです。
   * @returns Encoded snapshot value. エンコードされたスナップショット値です。
   */
  encodeObject(
    value: object,
    cloned: WeakMap<object, number>,
    original: object | null,
    topLevel: boolean,
  ): SnapshotValue {
    const previous = cloned.get(value);
    if (previous !== undefined) return [1, previous];
    if (Array.isArray(value)) return this.encodeArray(value, cloned, original);
    if (Object.getPrototypeOf(value) === Object.prototype) {
      return this.encodePlainObject(value, cloned, original);
    }
    const toJson = this.callToJson(value);
    if (toJson.handled) {
      return this.encode(toJson.result, cloned, value, topLevel);
    }
    const nativeValue = readNativeSnapshotValue(value);
    if (nativeValue !== null) {
      return this.encodeNative(nativeValue, topLevel);
    }
    return [0, undefined];
  }

  /**
   * Calls a value's `toJSON` method when it is present and eligible.
   * 자격이 있는 경우 값의 `toJSON` 메서드를 호출함.
   *
   * @param value - Object to inspect. 검사할 객체.
   * @returns Whether a result was produced and, if so, that result. 결과가
   * 생성되었는지와, 생성되었다면 그 결과.
   */
  callToJson(
    value: object,
  ): { handled: true; result: unknown } | { handled: false } {
    if (
      value instanceof Map ||
      value instanceof Set ||
      value instanceof Date
    ) {
      return { handled: false };
    }
    if (!("toJSON" in value) || typeof value.toJSON !== "function") {
      return { handled: false };
    }
    let captured: { handled: true; result: unknown } | { handled: false } = {
      handled: false,
    };
    JSON.stringify(value, (_key: string, next: unknown): undefined => {
      if (!captured.handled) {
        captured = { handled: true, result: next };
      }
      return undefined;
    });
    return captured;
  }

  /**
   * Encodes an array, emitting element operations in index order.
   * 배열을 인코딩하고 인덱스 순서대로 요소 연산을 내보냄.
   *
   * @param value - Array to encode. 인코딩할 배열.
   * @param cloned - Identity map for this root. 이 루트의 식별자 맵.
   * @param original - Original instance mapped to the same id, if any. 동일한
   * id로 매핑할 원래 인스턴스가 있으면 그 인스턴스.
   * @returns Encoded reference to the array node. 배열 노드에 대한 인코딩된 참조.
   */
  encodeArray<T>(
    value: readonly T[],
    cloned: WeakMap<object, number>,
    original: object | null,
  ): SnapshotValue {
    const id = this.#nextId++;
    cloned.set(value, id);
    if (original !== null) cloned.set(original, id);
    this.emit(["array", id, value.length]);
    for (let i = 0; i < value.length; i++) {
      if (i in value) {
        this.emit(["set", id, i, this.encode(value[i], cloned, null, false)]);
      }
    }
    return [1, id];
  }

  /**
   * Encodes a plain object, emitting property operations in key order.
   * 일반 객체를 인코딩하고 키 순서대로 속성 연산을 내보냄.
   *
   * @param value - Plain object to encode. 인코딩할 일반 객체.
   * @param cloned - Identity map for this root. 이 루트의 식별자 맵.
   * @param original - Original instance mapped to the same id, if any. 동일한
   * id로 매핑할 원래 인스턴스가 있으면 그 인스턴스.
   * @returns Encoded reference to the object node. 객체 노드에 대한 인코딩된 참조.
   */
  encodePlainObject(
    value: object,
    cloned: WeakMap<object, number>,
    original: object | null,
  ): SnapshotValue {
    const id = this.#nextId++;
    cloned.set(value, id);
    if (original !== null) cloned.set(original, id);
    this.emit(["object", id]);
    for (const [property, propertyValue] of Object.entries(value)) {
      const entryValue: unknown = propertyValue;
      this.emit([
        "set",
        id,
        property,
        this.encode(entryValue, cloned, null, false),
      ]);
    }
    return [1, id];
  }

  /**
   * Defers an opaque native leaf to the final structured-clone batch.
   * 불투명한 네이티브 리프를 마지막 구조화 클론 배치로 미룸.
   *
   * @param value - Native value to defer. 미룰 네이티브 값.
   * @param topLevel - Whether the value is a root value. 루트 값인지 여부.
   * @returns Encoded reference to the native node. 네이티브 노드에 대한 인코딩된 참조.
   */
  encodeNative(value: SnapshotNativeValue, topLevel: boolean): SnapshotValue {
    const id = this.#nextId++;
    this.#nativeOperations.push([
      topLevel ? "rootNative" : "native",
      id,
      $state.snapshot(value),
    ]);
    return [1, id];
  }
}

// Host-only envelope. Ordinary arrays/objects are traversed, not deep-copied.
// Plain data uses bounded batches. Opaque native leaves are cloned together to
// preserve their shared children; the final graph is assembled in the iframe.
export class DatabaseSnapshotTransfer {
  constructor(
    private source:
      | (() => Iterable<SnapshotSourceEntry>)
      | undefined,
  ) {}

  async send(post: (operations: SnapshotOperation[]) => void): Promise<void> {
    const source = this.source;
    this.source = undefined;
    if (!source) throw new Error("Database snapshot already transferred");
    const encoder = new SnapshotEncoder(post);
    // Traverse each key synchronously. Await only the existing lazy plugin load,
    // at its original position in allowedKeys, preserving legacy read timing.
    for (const entry of source()) {
      const root = entry.asynchronous ? await entry.read() : entry.read();
      encoder.emit(["root", entry.key, encoder.encodeRoot(root)]);
      encoder.flush();
    }
    // Map/Set snapshots retain raw child references, even across allowed keys.
    // Clone opaque leaves together to preserve their native identity relations.
    if (encoder.nativeOperations.length) post(encoder.nativeOperations);
  }
}

/**
 * Inputs for {@link prepareDatabaseSnapshot}.
 * {@link prepareDatabaseSnapshot}의 입력.
 */
export type DatabaseSnapshotSource = {
  database: Partial<PluginDatabaseFields>;
  allowedKeys: readonly string[];
  loadPlugins: () => Promise<RisuPlugin[]>;
  includeOnly?: string[] | "all";
  loadCharacters?: () => Promise<LegacyCharacter[]>;
  loadModules?: () => Promise<RisuModule[]>;
};

/**
 * Resolves how one snapshot key is read, including lazy asynchronous loads.
 * 스냅샷 키 하나를 어떻게 읽을지, 지연 비동기 로드를 포함해 확인함.
 *
 * @param key - Database key to resolve. 확인할 데이터베이스 키.
 * @param source - Snapshot source inputs. 스냅샷 소스 입력.
 * @returns Read function and whether it is asynchronous. 읽기 함수와 비동기
 * 여부.
 */
function resolveSnapshotEntry(
  key: string,
  source: DatabaseSnapshotSource,
): SnapshotSourceEntry {
  if (key === "plugins") {
    return { key, read: source.loadPlugins, asynchronous: true };
  }
  if (key === "characters" && source.loadCharacters) {
    return { key, read: source.loadCharacters, asynchronous: true };
  }
  if (key === "modules" && source.loadModules) {
    return { key, read: source.loadModules, asynchronous: true };
  }
  return {
    key,
    read: () => {
      const parsed = isPluginDatabaseKey(key);
      return parsed ? source.database[parsed] : undefined;
    },
    asynchronous: false,
  };
}

/**
 * Prepares a bounded snapshot transfer over the allowed database keys.
 * 허용된 데이터베이스 키들에 대해 제한된 스냅샷 전송을 준비함.
 *
 * @param source - Snapshot source inputs. 스냅샷 소스 입력.
 * @returns Transfer handle for sending the snapshot. 스냅샷을 전송할 전송 핸들.
 */
export function prepareDatabaseSnapshot(
  source: DatabaseSnapshotSource,
): DatabaseSnapshotTransfer {
  const includeOnly = source.includeOnly ?? "all";
  const keys = source.allowedKeys.filter(
    (key) => includeOnly === "all" || includeOnly.includes(key),
  );
  return new DatabaseSnapshotTransfer(function* () {
    for (const key of keys) {
      yield resolveSnapshotEntry(key, source);
    }
  });
}
