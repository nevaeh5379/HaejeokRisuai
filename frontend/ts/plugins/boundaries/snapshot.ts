import type {
  SnapshotNativeValue,
  SnapshotOperation,
  SnapshotValue,
} from "../apiV3/databaseTransfer";

export const DATABASE_BATCH_OPERATIONS = 256;
const DATABASE_BATCH_TEXT_UNITS = 64 * 1024;

/**
 * Returns the value when it is a supported native snapshot leaf, otherwise null.
 * 값이 지원되는 네이티브 스냅샷 리프이면 그대로 반환하고, 아니면 null을 반환함.
 *
 * @param value - Object to inspect. 검사할 객체.
 * @returns Native snapshot leaf or null. 네이티브 스냅샷 리프 또는 null.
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
 * Calls a value's `toJSON` method when present and eligible, returning a
 * callback-invoked flag without exposing raw `unknown` properties.
 * 자격이 있는 경우 값의 `toJSON` 메서드를 호출하고 결과를 콜백으로 전달함.
 *
 * @param value - Object to inspect. 검사할 객체.
 * @param onValue - Callback invoked with the `toJSON` result. `toJSON` 결과로 호출되는 콜백.
 * @returns `true` if `toJSON` produced a value. `toJSON`이 값을 생성했으면 `true`.
 */
function invokeToJson(
  value: object,
  onValue: (next: unknown) => void,
): boolean {
  if (value instanceof Map || value instanceof Set || value instanceof Date) {
    return false;
  }
  if (!("toJSON" in value) || typeof value.toJSON !== "function") {
    return false;
  }
  let handled = false;
  JSON.stringify(value, (_key: string, next: unknown): undefined => {
    if (!handled) {
      handled = true;
      onValue(next);
    }
    return undefined;
  });
  return handled;
}

/**
 * Encodes database values into bounded snapshot operation batches.
 * 데이터베이스 값을 제한된 배치 크기의 스냅샷 연산으로 인코딩함.
 */
export class SnapshotEncoder {
  #batch: SnapshotOperation[] = [];
  #textUnits = 0;
  #nextId = 0;
  #nativeOperations: SnapshotOperation[] = [];
  #post: (operations: SnapshotOperation[]) => void;
  #cloneNative: (value: SnapshotNativeValue) => SnapshotNativeValue;

  constructor(
    post: (operations: SnapshotOperation[]) => void,
    cloneNative: (value: SnapshotNativeValue) => SnapshotNativeValue,
  ) {
    this.#post = post;
    this.#cloneNative = cloneNative;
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
      if (typeof operation[2] === "string") {
        this.#textUnits += operation[2].length;
      }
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

  encodeObject(
    value: object,
    cloned: WeakMap<object, number>,
    original: object | null,
    topLevel: boolean,
  ): SnapshotValue {
    const previous = cloned.get(value);
    if (previous !== undefined) return [1, previous];
    if (Array.isArray(value)) {
      return this.encodeArray(value, value.length, cloned, original);
    }
    if (Object.getPrototypeOf(value) === Object.prototype) {
      return this.encodePlainObject(value, cloned, original);
    }
    let encoded: SnapshotValue | undefined;
    const handled = invokeToJson(value, (next) => {
      encoded = this.encode(next, cloned, value, topLevel);
    });
    if (handled && encoded !== undefined) return encoded;
    const nativeValue = readNativeSnapshotValue(value);
    if (nativeValue !== null) {
      return this.encodeNative(nativeValue, topLevel);
    }
    return [0, undefined];
  }

  encodeArray(
    value: object,
    length: number,
    cloned: WeakMap<object, number>,
    original: object | null,
  ): SnapshotValue {
    const id = this.#nextId++;
    cloned.set(value, id);
    if (original !== null) cloned.set(original, id);
    this.emit(["array", id, length]);
    for (const [key, item] of Object.entries(value)) {
      const index = Number(key);
      if (Number.isInteger(index) && index >= 0 && index < length) {
        const entryValue: unknown = item;
        this.emit([
          "set",
          id,
          index,
          this.encode(entryValue, cloned, null, false),
        ]);
      }
    }
    return [1, id];
  }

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

  encodeNative(value: SnapshotNativeValue, topLevel: boolean): SnapshotValue {
    const id = this.#nextId++;
    this.#nativeOperations.push([
      topLevel ? "rootNative" : "native",
      id,
      this.#cloneNative(value),
    ]);
    return [1, id];
  }
}
