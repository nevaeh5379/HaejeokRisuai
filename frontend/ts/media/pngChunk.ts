import { Buffer } from "buffer";
import crc32 from "crc/crc32";
import {
  AppendableBuffer,
  VirtualWriter,
  type LocalWriter,
} from "../core/globalApi.svelte";
import { blobToUint8Array } from "../util/util";

type ChunkPushWriter = (data: Uint8Array) => Promise<void>;

/**
 * Reads a big-endian uint32 chunk length starting at the given position.
 * 주어진 위치부터 시작하는 big-endian uint32 청크 길이를 읽습니다.
 */
function chunkLengthAt(data: Uint8Array, pos: number): number {
  return (
    data[pos] * 0x1000000 +
    data[pos + 1] * 0x10000 +
    data[pos + 2] * 0x100 +
    data[pos + 3]
  );
}

/**
 * Computes the CRC32 checksum of a byte range.
 * 바이트 범위의 CRC32 체크섬을 계산합니다.
 */
function crc32OfBytes(bytes: Uint8Array): number {
  return crc32(Buffer.from(bytes));
}

/**
 * Parses a tEXt chunk payload into its key and value parts.
 * tEXt 청크 페이로드를 키와 값 부분으로 파싱합니다.
 */
function parseTextChunkData(chunkData: Uint8Array): {
  key: string;
  value: string;
} {
  for (let i = 0; i < 70; i++) {
    if (chunkData[i] === 0) {
      return {
        key: new TextDecoder().decode(chunkData.slice(0, i)),
        value: new TextDecoder().decode(chunkData.slice(i + 1)),
      };
    }
  }
  return { key: "", value: "" };
}

/**
 * Builds the four big-endian bytes of a 32-bit value.
 * 32비트 값의 big-endian 바이트 4개를 만듭니다.
 */
function uint32Bytes(value: number): Uint8Array {
  return new Uint8Array([
    (value / 0x1000000) % 0x100,
    (value / 0x10000) % 0x100,
    (value / 0x100) % 0x100,
    value % 0x100,
  ]);
}

/**
 * Appends a tEXt chunk (length, type, key, NUL, value, CRC) via pushData.
 * pushData를 통해 tEXt 청크(길이, 타입, 키, NUL, 값, CRC)를 추가합니다.
 */
async function appendTextChunk(
  pushData: ChunkPushWriter,
  key: string,
  val: string | Uint8Array,
): Promise<void> {
  const keyData = new TextEncoder().encode(key);
  const value = Buffer.from(val);
  const lenNum = value.byteLength + keyData.byteLength + 1;
  //idk, but uint32array is not working
  const length = uint32Bytes(lenNum);
  const type = new TextEncoder().encode("tEXt");
  await pushData(length);
  await pushData(type);
  await pushData(keyData);
  await pushData(new Uint8Array([0]));
  await pushData(value);
  const crc = crc32(
    Buffer.concat([type, keyData, new Uint8Array([0]), value]),
  );
  await pushData(uint32Bytes(crc));
}

/**
 * Appends the IEND end chunk (length, type, CRC) via pushData.
 * pushData를 통해 IEND 끝 청크(길이, 타입, CRC)를 추가합니다.
 */
async function appendEndChunk(pushData: ChunkPushWriter): Promise<void> {
  const length = new Uint8Array(new Uint32Array([0]).buffer);
  const type = new TextEncoder().encode("IEND");
  await pushData(length);
  await pushData(type);
  const crc = crc32(Buffer.from(type));
  await pushData(uint32Bytes(crc));
}

/**
 * Converts a File into a byte array or readable stream chunk source.
 * File을 바이트 배열 또는 읽기 스트림 청크 소스로 변환합니다.
 */
async function fileToChunkSource(
  file: File,
): Promise<Uint8Array | ReadableStream<Uint8Array>> {
  if (typeof file.stream === "function") return file.stream();
  return blobToUint8Array(file);
}

/**
 * Creates a slicer reading chunk bytes from bytes or a readable stream.
 * 바이트 또는 읽기 스트림에서 청크 바이트를 읽는 슬라이서를 생성합니다.
 */
function createChunkSlicer(
  source: Uint8Array | ReadableStream<Uint8Array>,
  readableStreamData: AppendableBuffer,
): (start: number, end: number) => Promise<Uint8Array> {
  const reader = source instanceof ReadableStream ? source.getReader() : null;
  return async (start: number, end: number): Promise<Uint8Array> => {
    if (source instanceof Uint8Array) return source.slice(start, end);
    if (!reader) {
      throw new Error("ReadableStream reader is unavailable");
    }
    while (end > readableStreamData.length()) {
      const rs = await reader.read();
      if (!rs.value && rs.done) return new Uint8Array(0);
      if (!rs.value) continue;

      readableStreamData.append(rs.value);
    }
    const data = readableStreamData.slice(start, end);

    if (start - readableStreamData.deapended > 200000) {
      readableStreamData.deappend(50000);
    }

    return data;
  };
}

/**
 * Verifies the CRC32 of a non-stream chunk, throwing on mismatch.
 * 스트림이 아닌 청크의 CRC32를 검증하며 불일치 시 예외를 던집니다.
 */
function verifyChunkCrc(data: Uint8Array, pos: number, len: number): void {
  const crc = chunkLengthAt(data, pos + 8 + len);
  const crcCheck = crc32OfBytes(data.slice(pos + 4, pos + 8 + len));
  if (crc !== crcCheck) throw new Error("crc check failed");
}

/**
 * Verifies the CRC32 of a stream chunk read through the slicer.
 * 슬라이서를 통해 읽은 스트림 청크의 CRC32를 검증합니다.
 */
async function verifyStreamChunkCrc(
  slice: (start: number, end: number) => Promise<Uint8Array>,
  pos: number,
  len: number,
): Promise<void> {
  //crc check is not supported for stream
  const crcPart = await slice(pos + 8 + len, pos + 12 + len);
  const crc = chunkLengthAt(crcPart, 0);
  const crcCheck = crc32OfBytes(await slice(pos + 4, pos + 8 + len));
  if (crc !== crcCheck) throw new Error("crc check failed");
}

class StreamChunkWriter {
  constructor(
    private data: Uint8Array,
    private writer:
      | LocalWriter
      | WritableStreamDefaultWriter<Uint8Array>
      | VirtualWriter,
  ) {}
  async pushData(data: Uint8Array) {
    await this.writer.write(data);
  }
  async init() {
    let pos = 8;

    const data = this.data;
    await this.pushData(data.slice(0, 8));

    while (pos < data.length) {
      const len = chunkLengthAt(data, pos);
      const type = data.slice(pos + 4, pos + 8);
      const typeString = new TextDecoder().decode(type);
      if (typeString === "IEND") break;

      pos = await this.consumeChunk(data, pos, len, typeString);
    }
  }
  /**
   * Forwards one chunk and returns the next position, stripping kept tEXt keys.
   * 청크 하나를 전달하고 다음 위치를 반환하며 보존되는 tEXt 키를 제거합니다.
   */
  private async consumeChunk(
    data: Uint8Array,
    pos: number,
    len: number,
    typeString: string,
  ): Promise<number> {
    if (typeString !== "tEXt") {
      await this.pushData(data.slice(pos, pos + 12 + len));
      return pos + 12 + len;
    }

    const endPos = 12 + len + pos;
    //get key
    let key = "";
    let cursor = pos;
    while (data[cursor + 8] !== 0) {
      key += String.fromCharCode(data[cursor + 8]);
      cursor++;
      if (cursor === endPos || key.length > 6) break;
    }

    if (key !== "ccv3" && key !== "chara") {
      await this.pushData(data.slice(cursor, endPos));
    }

    return endPos;
  }
  async write(key: string, val: string | Uint8Array) {
    await appendTextChunk((data) => this.pushData(data), key, val);
  }
  async end() {
    await appendEndChunk((data) => this.pushData(data));
    void this.writer.close();
  }
}

export const PngChunk = {
  read: (
    data: Uint8Array,
    chunkName: string[],
    arg: { checkCrc?: boolean } = {},
  ) => {
    let pos = 8;
    const chunks: { [key: string]: string } = {};
    while (pos < data.length) {
      const len = chunkLengthAt(data, pos);
      const type = data.slice(pos + 4, pos + 8);
      const typeString = new TextDecoder().decode(type);
      if (arg.checkCrc) verifyChunkCrc(data, pos, len);
      if (typeString === "IEND") break;

      if (typeString === "tEXt") {
        const chunkData = data.slice(pos + 8, pos + 8 + len);
        const { key, value } = parseTextChunkData(chunkData);
        if (chunkName.includes(key)) chunks[key] = value;
      }
      pos += 12 + len;
    }
    return chunks;
  },

  readGenerator: async function* (
    data: File | Uint8Array | ReadableStream<Uint8Array>,
    arg: { checkCrc?: boolean; returnTrimed?: boolean } = {},
  ): AsyncGenerator<{ key: string; value: string } | AppendableBuffer, null> {
    const source = data instanceof File ? await fileToChunkSource(data) : data;
    const readableStreamData = new AppendableBuffer();
    const trimedData = new AppendableBuffer();
    const slice = createChunkSlicer(source, readableStreamData);

    const appendTrimed = (bytes: Uint8Array) => {
      if (arg.returnTrimed) trimedData.append(bytes);
    };

    appendTrimed(await slice(0, 8));
    let pos = 8;
    const size = source instanceof Uint8Array ? source.length : Infinity;
    while (pos < size) {
      const dataPart = await slice(pos, pos + 4);
      const len = chunkLengthAt(dataPart, 0);
      const type = await slice(pos + 4, pos + 8);
      const typeString = new TextDecoder().decode(type);
      if (arg.checkCrc && !(source instanceof ReadableStream)) {
        await verifyStreamChunkCrc(slice, pos, len);
      }
      if (typeString === "IEND") {
        appendTrimed(await slice(pos, pos + 12 + len));
        break;
      } else if (typeString === "tEXt") {
        const chunkData = await slice(pos + 8, pos + 8 + len);
        const { key, value } = parseTextChunkData(chunkData);

        yield { key, value };
      } else appendTrimed(await slice(pos, pos + 12 + len));

      pos += 12 + len;
    }
    if (arg.returnTrimed) yield trimedData;

    return null;
  },

  trim: (data: Uint8Array) => {
    let pos = 8;
    const newData: Uint8Array[] = [];
    while (pos < data.length) {
      const len = chunkLengthAt(data, pos);
      const type = data.slice(pos + 4, pos + 8);
      const typeString = new TextDecoder().decode(type);
      if (typeString === "IEND") {
        newData.push(data.slice(pos, pos + 12 + len));
        break;
      }
      if (typeString !== "tEXt") newData.push(data.slice(pos, pos + 12 + len));
      pos += 12 + len;
    }
    newData.push(data.slice(pos));
    return Buffer.concat(newData);
  },

  write: async (
    data: Uint8Array,
    chunks: { [key: string]: string },
    options: { writer?: LocalWriter } = {},
  ): Promise<void | Buffer> => {
    let pos = 8;
    const newData: Uint8Array[] = [];

    const pushData = async (bytes: Uint8Array): Promise<void> => {
      if (options.writer) await options.writer.write(bytes);
      else newData.push(bytes);
    };

    await pushData(data.slice(0, 8));

    while (pos < data.length) {
      const len = chunkLengthAt(data, pos);
      const type = data.slice(pos + 4, pos + 8);
      const typeString = new TextDecoder().decode(type);
      if (typeString === "IEND") break;

      if (typeString !== "tEXt") {
        await pushData(data.slice(pos, pos + 12 + len));
      }
      pos += 12 + len;
    }
    for (const key in chunks) {
      await appendTextChunk(pushData, key, chunks[key]);
    }
    //create IEND chunk
    await appendEndChunk(pushData);

    if (options.writer) await options.writer.close();
    else return Buffer.concat(newData);
  },
  streamWriter: StreamChunkWriter,
};
