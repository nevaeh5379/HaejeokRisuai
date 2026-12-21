import type { ByteSink } from "./streamResponse.ts";

/**
 * Creates binary packets for bulk asset transfer and writes them to a stream.
 * 대량 에셋 전송용 바이너리 패킷을 생성하고 스트림에 기록한다.
 *
 * @remarks
 * A file is sent as a header (0x01), zero or more data chunks (0x02), and an end
 * packet (0x03). The shared `fileId` identifies the file across those packets;
 * packets for multiple files can be concatenated in one stream.
 * 한 파일은 헤더(0x01), 데이터 청크(0x02) 0개 이상, 종료(0x03) 순서로 전송한다.
 * 각 패킷의 `fileId`는 같은 파일을 가리키며 여러 파일의 패킷을 한 스트림에 이어 붙일 수 있다.
 *
 * All multibyte integers use big-endian byte order. This object encodes packets
 * without validating order or input ranges.
 * 모든 다중 바이트 정수는 빅 엔디언으로 기록한다. 전송 순서나 입력 범위는 검사하지 않는다.
 */
export const Packet = {
  /**
   * Creates a header packet containing a file name and its total size.
   * 파일 이름과 전체 크기를 담은 헤더 패킷을 생성한다.
   *
   * @remarks
   * Byte layout: `0x01` (1 byte), `fileId` (unsigned 32-bit), UTF-8 name
   * **byte length** (unsigned 32-bit), name bytes, and `fileSize` (unsigned 64-bit).
   * `fileSize` is converted from `number` to `BigInt`, so callers must stay within
   * JavaScript's safe integer range.
   * 바이트 순서: `0x01`(1바이트), `fileId`(uint32), UTF-8 이름 **바이트 길이**(uint32),
   * 이름 바이트, `fileSize`(uint64). `fileSize`는 `BigInt`로 변환하므로 안전한 정수 범위여야 한다.
   *
   * @param fileId - Identifier shared with this file's chunk and end packets. 청크/종료 패킷과 공유할 ID.
   * @param name - File name to encode as UTF-8. UTF-8로 인코딩할 파일 이름.
   * @param fileSize - Total file size in bytes across all chunks. 전체 파일 크기(바이트).
   * @returns Newly allocated header packet. 새로 할당한 헤더 패킷.
   */
  createHeader(fileId: number, name: string, fileSize: number): Buffer {
    const nameBuffer: Buffer = Buffer.from(name, "utf8");
    const packet: Buffer = Buffer.alloc(1 + 4 + 4 + nameBuffer.length + 8);
    let offset: number = 0;

    packet.writeUInt8(0x01, offset);
    offset += 1;
    packet.writeUInt32BE(fileId, offset);
    offset += 4;
    packet.writeUInt32BE(nameBuffer.length, offset);
    offset += 4;

    nameBuffer.copy(packet, offset);
    offset += nameBuffer.length;
    packet.writeBigUint64BE(BigInt(fileSize), offset);

    return packet;
  },

  /**
   * Wraps one piece of file data in a chunk packet.
   * 파일 데이터 조각 하나를 청크 패킷으로 감싼다.
   *
   * @remarks
   * Byte layout: `0x02` (1 byte), `fileId` (unsigned 32-bit), byte length
   * of `data` (unsigned 32-bit), and data bytes. `Buffer.concat` copies data,
   * so callers should bound chunk sizes.
   * 바이트 순서: `0x02`(1바이트), `fileId`(uint32), `data` 바이트 길이(uint32), 데이터 바이트.
   * `Buffer.concat`이 데이터를 복사하므로 청크 크기를 제한해야 한다.
   *
   * @param fileId - File identifier from the preceding header. 이전 헤더의 파일 ID.
   * @param data - Source bytes for this chunk. 청크 원본 바이트.
   * @returns New buffer containing the chunk header and data. 청크 헤더와 데이터를 합친 새 버퍼.
   */
  createChunk(fileId: number, data: Buffer): Buffer {
    const header: Buffer = Buffer.alloc(1 + 4 + 4);
    header.writeUInt8(0x02, 0);
    header.writeUInt32BE(fileId, 1);
    header.writeUint32BE(data.length, 5);

    return Buffer.concat([header, data]);
  },

  /**
   * Creates a packet marking the end of one file's data.
   * 파일 데이터 전송 종료를 알리는 패킷을 생성한다.
   *
   * @remarks
   * Byte layout: `0x03` (1 byte), then `fileId` (signed 32-bit via `writeInt32BE`).
   * File IDs must fit the signed 32-bit range to match across all packet types.
   * 바이트 순서: `0x03`(1바이트), `fileId`(int32, `writeInt32BE`).
   * 모든 패킷 종류에서 같은 값을 쓰려면 부호 있는 32비트 범위여야 한다.
   *
   * @param fileId - Identifier from the file's header and chunks. 헤더/청크와 같은 파일 ID.
   * @returns Newly allocated 5-byte end packet. 새로 할당한 5바이트 종료 패킷.
   */
  createEnd(fileId: number): Buffer {
    const packet: Buffer = Buffer.alloc(1 + 4);
    packet.writeInt8(0x03, 0);
    packet.writeInt32BE(fileId, 1);

    return packet;
  },

  /**
   * Writes a packet to a byte sink and waits for backpressure to clear.
   * 패킷을 바이트 싱크에 기록하고 배압이 풀릴 때까지 대기한다.
   *
   * @param sink - Web Streams sink receiving the packet. 패킷을 받을 Web Streams 싱크.
   * @param packet - Complete packet buffer to write. 기록할 패킷 버퍼.
   * @returns Promise resolving when the sink accepts the chunk. 싱크가 청크를 수락하면 완료되는 Promise.
   */
  async write(sink: ByteSink, packet: Buffer): Promise<void> {
    await sink(packet);
  },
};
