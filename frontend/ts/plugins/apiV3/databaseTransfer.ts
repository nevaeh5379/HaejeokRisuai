export type SnapshotPrimitive = string | number | boolean | null | undefined;
export type SnapshotNativeValue =
  | Uint8Array
  | ArrayBuffer
  | Date
  | RegExp
  | ReadableStream<string | Uint8Array>
  | Map<SnapshotStoredValue, SnapshotStoredValue>
  | Set<SnapshotStoredValue>
  | SnapshotRecord
  | SnapshotStoredValue[];
export type SnapshotStoredValue = SnapshotPrimitive | SnapshotNativeValue;
type SnapshotRecord = { [key: string]: SnapshotStoredValue };
type SnapshotTarget = SnapshotRecord | SnapshotStoredValue[];

export type SnapshotValue = [0, SnapshotPrimitive] | [1, number];
export type SnapshotOperation =
  | ["object", number]
  | ["array", number, number]
  | ["native" | "rootNative", number, SnapshotNativeValue]
  | ["stream", number, number]
  | ["set", number, string | number, SnapshotValue]
  | ["root", string, SnapshotValue];

// Self-contained: this function is embedded in the sandbox's nonce script.
// Keep all runtime dependencies inside it, including after production minification.
export function createDatabaseSnapshotReceiver() {
  const nodes = new Map<number, SnapshotNativeValue>();
  const targets = new Map<number, SnapshotTarget>();
  const waiting = new Map<number, { target: SnapshotTarget; key: string | number }[]>();
  let result: SnapshotTarget = {};
  const reset = () => { result = {}; nodes.clear(); targets.clear(); waiting.clear(); };
  const assignStored = (target: SnapshotTarget, key: string | number, stored: SnapshotStoredValue) => {
    if (Array.isArray(target)) { if (typeof key === "number") target[key] = stored; return; }
    if (typeof key === "string") target[key] = stored;
  };
  const value = (encoded: SnapshotValue): SnapshotStoredValue => {
    if (encoded[0] !== 0 && !nodes.has(encoded[1])) throw new Error("Missing database snapshot node");
    return encoded[0] === 0 ? encoded[1] : nodes.get(encoded[1]);
  };
  const assign = (target: SnapshotTarget, key: string | number, encoded: SnapshotValue) => {
    if (key === "__proto__") return;
    if (encoded[0] === 1 && !nodes.has(encoded[1])) {
      // Reserve the original property position while native leaves are in flight.
      assignStored(target, key, undefined);
      const slots = waiting.get(encoded[1]) ?? [];
      waiting.set(encoded[1], slots); slots.push({ target, key });
    } else assignStored(target, key, value(encoded));
  };
  return {
    apply(operations: SnapshotOperation[]) {
      for (const operation of operations) {
        switch (operation[0]) {
          case "object": {
            const node: SnapshotTarget = {};
            nodes.set(operation[1], node); targets.set(operation[1], node); break;
          }
          case "array": {
            const node: SnapshotTarget = new Array(operation[2]);
            nodes.set(operation[1], node); targets.set(operation[1], node); break;
          }
          case "native": {
            nodes.set(operation[1], operation[2]);
            for (const slot of waiting.get(operation[1]) ?? []) assignStored(slot.target, slot.key, operation[2]);
            waiting.delete(operation[1]); break;
          }
          case "set": {
            const target = targets.get(operation[1]);
            if (!target) throw new Error("Missing database snapshot target");
            // Svelte snapshots assign plain-object keys to {}. __proto__ is not
            // an own property after that assignment or the subsequent native clone.
            assign(target, operation[2], operation[3]); break;
          }
          case "root": assign(result, operation[1], operation[2]); break;
          default: throw new Error("Invalid database snapshot operation");
        }
      }
    },
    finish() { if (waiting.size) throw new Error("Incomplete database snapshot transfer"); const snapshot = result; reset(); return snapshot; },
    abort() { reset(); },
  };
}
