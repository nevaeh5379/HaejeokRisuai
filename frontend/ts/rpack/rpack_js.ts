// Only 20 lines, lol

import fileBufferUrl from "./rpack_map.bin?url";

let mapData: Uint8Array | undefined;
let encodeMap: Uint8Array | undefined;
let decodeMap: Uint8Array | undefined;

/**
 * Loads the RPack byte substitution tables once.
 * RPack 바이트 치환 테이블을 한 번 불러온다.
 */
export async function initRPack(): Promise<void> {
  if (mapData) return; // Already initialized
  const response = await fetch(fileBufferUrl);
  const arrayBuffer = await response.arrayBuffer();
  mapData = new Uint8Array(arrayBuffer);
  encodeMap = mapData.slice(0, 256);
  decodeMap = mapData.slice(256, 512);
}

/**
 * Encodes bytes using the RPack substitution table.
 * RPack 치환 테이블을 사용해 바이트를 인코딩한다.
 *
 * @param data - Input byte array. 입력 바이트 배열.
 * @returns Encoded byte array. 인코딩된 바이트 배열.
 */
export async function encodeRPack(data: Uint8Array): Promise<Uint8Array> {
  await initRPack();
  const table = encodeMap;
  if (!table) throw new Error("RPack encode map failed to initialize");
  const result = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) result[i] = table[data[i]];
  return result;
}

/**
 * Decodes bytes using the RPack inverse substitution table.
 * RPack 역치환 테이블을 사용해 바이트를 디코딩한다.
 *
 * @param data - Encoded byte array. 인코딩된 바이트 배열.
 * @returns Decoded byte array. 디코딩된 바이트 배열.
 */
export async function decodeRPack(data: Uint8Array): Promise<Uint8Array> {
  await initRPack();
  const table = decodeMap;
  if (!table) throw new Error("RPack decode map failed to initialize");
  const result = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) result[i] = table[data[i]];
  return result;
}
