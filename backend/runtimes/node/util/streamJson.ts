"use strict";

import { Readable } from "stream";
import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";
import type { JsonValue } from "../../../../shared/protocol/json.ts";

const DEFAULT_CHUNK_BYTES = 64 * 1024;
const MAX_ATOMIC_ENTRIES = 32;
const MAX_ARRAY_BATCH = 128;

type JsonChunk = string | undefined;

interface JsonStreamOptions {
  chunkBytes?: number;
  highWaterMark?: number;
}

function prepareValue(value: unknown, key: string | undefined): unknown {
  if (value === null || typeof value !== "object") return value;
  if (!("toJSON" in value)) return value;
  const toJSON = value.toJSON;
  if (typeof toJSON !== "function") return value;
  return Reflect.apply(toJSON, value, [key]);
}

function childIsTooWide(child: unknown): boolean {
  if (child === null || typeof child !== "object") return false;
  if (Array.isArray(child)) return child.length > MAX_ATOMIC_ENTRIES;
  return Object.keys(child).length > MAX_ATOMIC_ENTRIES;
}

function canSerializeAtomically(value: object): boolean {
  const children = Array.isArray(value) ? value : Object.values(value);
  if (children.length > MAX_ATOMIC_ENTRIES) return false;
  for (const child of children) {
    if (childIsTooWide(child)) return false;
  }
  return true;
}

function* serializeScalar(value: unknown): Generator<JsonChunk> {
  if (typeof value === "bigint") {
    throw new TypeError("Do not know how to serialize a BigInt");
  }
  if (typeof value === "number") {
    yield Number.isFinite(value) ? String(value) : "null";
    return;
  }
  if (typeof value === "string" || typeof value === "boolean") {
    yield JSON.stringify(value);
    return;
  }
  yield undefined;
}

function findAtomicBatchEnd(
  value: readonly JsonValue[],
  index: number,
): number {
  let batchEnd = index;
  while (batchEnd < value.length && batchEnd - index < MAX_ARRAY_BATCH) {
    const candidate = prepareValue(value[batchEnd], String(batchEnd));
    if (
      candidate !== null &&
      typeof candidate === "object" &&
      !canSerializeAtomically(candidate)
    ) {
      break;
    }
    batchEnd += 1;
  }
  return batchEnd;
}

function* serializeElement(
  value: unknown,
  key: string | undefined,
  ancestors: Set<object>,
): Generator<JsonChunk> {
  const parts = serializeValue(value, key, ancestors);
  const first = parts.next();
  if (first.done || first.value === undefined) {
    yield "null";
    return;
  }
  yield first.value;
  yield* parts;
}

function* serializeArray(
  value: readonly JsonValue[],
  ancestors: Set<object>,
): Generator<JsonChunk> {
  yield "[";
  for (let index = 0; index < value.length;) {
    if (index > 0) yield ",";
    const batchEnd = findAtomicBatchEnd(value, index);
    if (batchEnd > index) {
      const encodedBatch = JSON.stringify(value.slice(index, batchEnd));
      yield encodedBatch.slice(1, -1);
      index = batchEnd;
      continue;
    }
    yield* serializeElement(value[index], String(index), ancestors);
    index += 1;
  }
  yield "]";
}

function* serializeObject(
  value: object,
  ancestors: Set<object>,
): Generator<JsonChunk> {
  yield "{";
  let wroteProperty = false;
  for (const propertyKey of Object.keys(value)) {
    const parts = serializeValue(
      objectProperty(value, propertyKey),
      propertyKey,
      ancestors,
    );
    const first = parts.next();
    if (first.done || first.value === undefined) continue;
    if (wroteProperty) yield ",";
    wroteProperty = true;
    yield JSON.stringify(propertyKey);
    yield ":";
    yield first.value;
    yield* parts;
  }
  yield "}";
}

function* serializeComposite(
  value: object,
  ancestors: Set<object>,
): Generator<JsonChunk> {
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      yield* serializeArray(
        value.map((entry: JsonValue): JsonValue => entry),
        ancestors,
      );
      return;
    }
    yield* serializeObject(value, ancestors);
  } finally {
    ancestors.delete(value);
  }
}

function* serializeValue(
  input: unknown,
  key: string | undefined,
  ancestors: Set<object>,
): Generator<JsonChunk> {
  const value = prepareValue(input, key);

  if (value === null) {
    yield "null";
    return;
  }

  if (typeof value !== "object") {
    yield* serializeScalar(value);
    return;
  }

  if (ancestors.has(value)) {
    throw new TypeError("Converting circular structure to JSON");
  }

  // Most database rows are small, shallow objects. Let V8 serialize each row
  // in native code while retaining streaming for large collections/graphs.
  if (canSerializeAtomically(value)) {
    yield JSON.stringify(value);
    return;
  }

  yield* serializeComposite(value, ancestors);
}

function* stringifyJsonChunks(
  value: unknown,
  chunkBytes: number = DEFAULT_CHUNK_BYTES,
): Generator<string> {
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1) {
    throw new TypeError("chunkBytes must be a positive safe integer");
  }

  let buffered: string[] = [];
  let bufferedBytes = 0;
  for (const part of serializeValue(value, "", new Set())) {
    if (part === undefined) {
      // JSON.stringify(undefined) returns undefined. Readable.from cannot emit it.
      return;
    }

    const partBytes = Buffer.byteLength(part);
    if (bufferedBytes > 0 && bufferedBytes + partBytes >= chunkBytes) {
      yield buffered.join("");
      buffered = [];
      bufferedBytes = 0;
    }
    if (partBytes >= chunkBytes) {
      yield part;
    } else {
      buffered.push(part);
      bufferedBytes += partBytes;
    }
  }
  if (bufferedBytes > 0) yield buffered.join("");
}

function createJsonStream(value: unknown, options: JsonStreamOptions = {}): Readable {
  return Readable.from(stringifyJsonChunks(value, options.chunkBytes), {
    objectMode: false,
    encoding: "utf8",
    highWaterMark: options.highWaterMark || DEFAULT_CHUNK_BYTES,
  });
}

export { createJsonStream, stringifyJsonChunks };