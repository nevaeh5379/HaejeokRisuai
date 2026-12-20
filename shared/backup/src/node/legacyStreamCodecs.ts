import type { ByteSink } from "./legacyStreamTiers.ts";

export type { ByteSink };

export class AsyncByteReader {
  private readonly iterator: AsyncIterator<Uint8Array>;
  private current: Uint8Array<ArrayBufferLike> = new Uint8Array();
  private offset = 0;
  private done = false;

  constructor(source: AsyncIterable<Uint8Array>) {
    this.iterator = source[Symbol.asyncIterator]();
  }

  private async ensureChunk(): Promise<boolean> {
    while (this.offset >= this.current.length && !this.done) {
      const next = await this.iterator.next();
      if (next.done) {
        this.done = true;
        this.current = new Uint8Array();
        this.offset = 0;
        return false;
      }
      const value = next.value;
      this.current =
        value instanceof Uint8Array ? value : new Uint8Array(value);
      this.offset = 0;
      if (this.current.length > 0) return true;
    }
    return this.offset < this.current.length;
  }

  async readByte(): Promise<number> {
    if (!(await this.ensureChunk())) {
      throw new Error("Unexpected end of MessagePack stream");
    }

    return this.current[this.offset++];
  }

  async readExact(length: number): Promise<Uint8Array> {
    if (!Number.isSafeInteger(length) || length < 0) {
      throw new TypeError("Invalid MessagePack read length");
    }

    const result = new Uint8Array(length);
    let written = 0;
    while (written < length) {
      if (!(await this.ensureChunk())) {
        throw new Error("Unexpected end of MessagePack stream");
      }

      const available = Math.min(
        length - written,
        this.current.length - this.offset,
      );
      result.set(
        this.current.subarray(this.offset, this.offset + available),
        written,
      );
      this.offset += available;
      written += available;
    }
    return result;
  }

  async copyExact(length: number, sink: ByteSink): Promise<void> {
    let remaining = length;
    while (remaining > 0) {
      if (!(await this.ensureChunk())) {
        throw new Error("Unexpected end of MessagePack stream");
      }

      const available = Math.min(remaining, this.current.length - this.offset);
      await sink(this.current.subarray(this.offset, this.offset + available));
      this.offset += available;
      remaining -= available;
    }
  }

  async hasMore(): Promise<boolean> {
    return await this.ensureChunk();
  }
}

export function uint16(bytes: Uint8Array): number {
  return (bytes[0] << 8) | bytes[1];
}

export function uint32(bytes: Uint8Array): number {
  return bytes[0] * 0x1000000 + (bytes[1] << 16) + (bytes[2] << 8) + bytes[3];
}

interface PrefixSpec {
  headerBytes: number;
  length: (header: Uint8Array, prefix: number) => number;
  children?: number;
}

function addInlineSpecs(specs: Map<number, PrefixSpec>): void {
  for (let prefix = 0xa0; prefix <= 0xbf; prefix++) {
    specs.set(prefix, {
      headerBytes: 0,
      length: (_header, value) => value & 0x1f,
    });
  }
  for (let prefix = 0x90; prefix <= 0x9f; prefix++) {
    specs.set(prefix, {
      headerBytes: 0,
      length: (_header, value) => value & 0x0f,
      children: 1,
    });
  }
  for (let prefix = 0x80; prefix <= 0x8f; prefix++) {
    specs.set(prefix, {
      headerBytes: 0,
      length: (_header, value) => value & 0x0f,
      children: 2,
    });
  }
}

function addFixedLengthSpecs(specs: Map<number, PrefixSpec>): void {
  const fixedLengths = new Map<number, number>([
    [0xcc, 1],
    [0xd0, 1],
    [0xcd, 2],
    [0xd1, 2],
    [0xd4, 2],
    [0xca, 4],
    [0xce, 4],
    [0xd2, 4],
    [0xcb, 8],
    [0xcf, 8],
    [0xd3, 8],
    [0xd5, 3],
    [0xd6, 5],
    [0xd7, 9],
    [0xd8, 17],
  ]);
  for (const [prefix, bytes] of fixedLengths) {
    specs.set(prefix, { headerBytes: 0, length: () => bytes });
  }
}

function addSizedSpecs(specs: Map<number, PrefixSpec>): void {
  specs.set(0xc4, { headerBytes: 1, length: (header) => header[0] });
  specs.set(0xd9, { headerBytes: 1, length: (header) => header[0] });
  specs.set(0xc5, { headerBytes: 2, length: (header) => uint16(header) });
  specs.set(0xda, { headerBytes: 2, length: (header) => uint16(header) });
  specs.set(0xc6, { headerBytes: 4, length: (header) => uint32(header) });
  specs.set(0xdb, { headerBytes: 4, length: (header) => uint32(header) });
  specs.set(0xc7, { headerBytes: 2, length: (header) => header[0] });
  specs.set(0xc8, {
    headerBytes: 3,
    length: (header) => uint16(header.subarray(0, 2)),
  });
  specs.set(0xc9, {
    headerBytes: 5,
    length: (header) => uint32(header.subarray(0, 4)),
  });
  specs.set(0xdc, {
    headerBytes: 2,
    length: (header) => uint16(header),
    children: 1,
  });
  specs.set(0xdd, {
    headerBytes: 4,
    length: (header) => uint32(header),
    children: 1,
  });
  specs.set(0xde, {
    headerBytes: 2,
    length: (header) => uint16(header),
    children: 2,
  });
  specs.set(0xdf, {
    headerBytes: 4,
    length: (header) => uint32(header),
    children: 2,
  });
}

function buildPrefixSpecs(): Map<number, PrefixSpec> {
  const specs = new Map<number, PrefixSpec>();
  addInlineSpecs(specs);
  addFixedLengthSpecs(specs);
  addSizedSpecs(specs);
  return specs;
}

const PREFIX_SPECS = buildPrefixSpecs();

function isImmediateValue(prefix: number): boolean {
  return (
    prefix <= 0x7f ||
    prefix >= 0xe0 ||
    prefix === 0xc0 ||
    prefix === 0xc2 ||
    prefix === 0xc3
  );
}

export async function consumeValue(
  reader: AsyncByteReader,
  sink: ByteSink,
): Promise<void> {
  const prefix = await reader.readByte();
  await sink(Uint8Array.of(prefix));

  if (isImmediateValue(prefix)) return;
  if (prefix === 0xc1) {
    throw new Error("Invalid reserved MessagePack prefix 0xc1");
  }

  const spec = PREFIX_SPECS.get(prefix);
  if (!spec) {
    throw new Error(
      `Unsupported MessagePack prefix 0x${prefix.toString(16)}`,
    );
  }

  const header =
    spec.headerBytes > 0
      ? await reader.readExact(spec.headerBytes)
      : new Uint8Array();
  if (header.length > 0) await sink(header);

  const length = spec.length(header, prefix);
  if (spec.children === undefined) {
    await reader.copyExact(length, sink);
    return;
  }

  const children = length * spec.children;
  for (let index = 0; index < children; index++) {
    await consumeValue(reader, sink);
  }
}