import * as m from "src/paraglide/messages";
import {
  alertError,
  alertInput,
  alertNormal,
  alertStore,
  alertWait,
} from "../../gui/alert";
import { AppendableBuffer, saveAsset } from "../../core/globalApi.svelte";
import { decryptBuffer, sleep } from "../../util/util";
import { hasher } from "../../util/hash";
import { PngChunk } from "../../media/pngChunk";
import { createCharacterFromLegacy } from "../../plugins/legacyStorageBridge";
import { convertOffSpecCards } from "./convert";
import { importCardSpec } from "./importCardSpec";
import { getLastCharacterIndex, setImportProgress } from "./importShared";
import {
  jsonBoolean,
  parseJsonText,
  toJsonObject,
  toLegacyCard,
} from "./importParse";
import { normalizeCardInput } from "./importNormalize";
import type { ImportAssetDict, ImportProcessFile } from "./importTypes";
import type { RccCardMetaData } from "./types";

/** Upper bound of a buffered PNG text chunk, in bytes. 버퍼링되는 PNG 텍스트 청크의 상한(바이트)입니다. */
const MAX_CHUNK_TEXT_LENGTH = 5 * 1024 * 1024;

/** Result of the PNG chunk reading pass. PNG 청크 읽기 경로의 결과입니다. */
type PngReadResult = {
  charaText: string;
  ccv3Text: string;
  img: Uint8Array | undefined;
  assets: ImportAssetDict;
};

/**
 * Counts the `chara-ext-asset_` chunks of a PNG source.
 * PNG 소스의 `chara-ext-asset_` 청크 수를 셉니다.
 *
 * @param data - PNG source data. PNG 소스 데이터입니다.
 * @returns Asset chunk count. 에셋 청크 수입니다.
 */
async function countAssetChunks(
  data: File | Uint8Array | ReadableStream<Uint8Array>,
): Promise<number> {
  const prereader = PngChunk.readGenerator(data, {});
  let pngChunks = 0;
  for await (const chunk of prereader) {
    if (chunk instanceof AppendableBuffer) break;
    if (chunk.key.startsWith("chara-ext-asset_")) pngChunks++;
  }
  return pngChunks;
}

/**
 * Assigns a text chunk value while below the size limit.
 * 크기 제한인 동안 텍스트 청크 값을 할당합니다.
 *
 * @param current - Currently buffered text. 현재 버퍼링된 텍스트입니다.
 * @param value - New chunk value. 새 청크 값입니다.
 * @returns Buffered text. 버퍼링된 텍스트입니다.
 */
function assignChunkText(current: string, value: string): string {
  if (current.length < MAX_CHUNK_TEXT_LENGTH) return value;
  return current;
}

/**
 * Saves one embedded asset chunk and advances the progress alert.
 * 임베드된 에셋 청크 하나를 저장하고 진행률 알림을 갱신합니다.
 *
 * @param value - Base64 chunk value. base64 청크 값입니다.
 * @param pngChunks - Pre-counted asset chunk total. 사전에 센 에셋 청크 수입니다.
 * @param readed - Already loaded chunk count. 이미 로드된 청크 수입니다.
 * @returns Stored asset id. 저장된 에셋 id입니다.
 */
async function saveAssetChunk(
  value: string,
  pngChunks: number,
  readed: number,
): Promise<string> {
  const assetData = Buffer.from(value, "base64");
  if (pngChunks === 0) {
    alertWait("Loading... (Loaded " + readed + " Assets)");
  } else {
    setImportProgress("Loading... (Loading Assets)", readed, pngChunks);
  }
  return saveAsset(assetData);
}

/**
 * Reads the text chunks and trimmed image of a PNG source.
 * PNG 소스의 텍스트 청크와 트리밍된 이미지를 읽습니다.
 *
 * @param data - PNG source data. PNG 소스 데이터입니다.
 * @param pngChunks - Pre-counted asset chunk total. 사전에 센 에셋 청크 수입니다.
 * @returns Chunk reading result. 청크 읽기 결과입니다.
 */
async function readPngChunks(
  data: File | Uint8Array | ReadableStream<Uint8Array>,
  pngChunks: number,
): Promise<PngReadResult> {
  const readGenerator = PngChunk.readGenerator(data, {
    returnTrimed: true,
  });
  const assets: ImportAssetDict = {};
  let charaText = "";
  let ccv3Text = "";
  let img: Uint8Array | undefined;
  let readedPngChunks = 0;

  for await (const chunk of readGenerator) {
    if (chunk instanceof AppendableBuffer) {
      img = chunk.buffer;
      break;
    }
    if (chunk.key === "chara") {
      charaText = assignChunkText(charaText, chunk.value);
      continue;
    }
    if (chunk.key === "ccv3") {
      ccv3Text = assignChunkText(ccv3Text, chunk.value);
      continue;
    }
    if (chunk.key.startsWith("chara-ext-asset_")) {
      const assetIndex = chunk.key
        .replace("chara-ext-asset_:", "")
        .replace("chara-ext-asset_", "");
      const assetId = await saveAssetChunk(
        chunk.value,
        pngChunks,
        readedPngChunks,
      );
      readedPngChunks++;
      assets[assetIndex] = assetId;
    }
  }
  return { charaText, ccv3Text, img, assets };
}

/**
 * Parses the RCC card metadata chunk.
 * RCC 카드 메타데이터 청크를 파싱합니다.
 *
 * @param base64Text - Base64 metadata chunk. base64 메타데이터 청크입니다.
 * @returns Parsed metadata. 파싱된 메타데이터입니다.
 */
function parseRccMetaData(base64Text: string): RccCardMetaData {
  const text = Buffer.from(base64Text, "base64").toString("utf-8");
  const obj = toJsonObject(parseJsonText(text));
  return { usePassword: jsonBoolean(obj, "usePassword") };
}

/**
 * Imports an RCC card decrypted with the user password.
 * 사용자 비밀번호로 복호화한 RCC 카드를 가져옵니다.
 *
 * @param encrypted - Encrypted card bytes. 암호화된 카드 바이트입니다.
 * @param password - User password. 사용자 비밀번호입니다.
 * @param img - Card image. 카드 이미지입니다.
 * @param assets - Asset dictionary. 에셋 사전입니다.
 * @returns New index or null. 새 인덱스 또는 null입니다.
 */
async function importRccWithPassword(
  encrypted: Buffer,
  password: string,
  img: Uint8Array,
  assets: ImportAssetDict,
): Promise<number | null> {
  try {
    const decrypted = await decryptBuffer(encrypted, password);
    const normalized = normalizeCardInput({
      kind: "json",
      json: parseJsonText(Buffer.from(decrypted).toString("utf-8")),
    });
    if (
      normalized &&
      (await importCardSpec(normalized, { img, assetDict: assets }))
    ) {
      return await getLastCharacterIndex();
    }
    throw new Error("Error while importing");
  } catch {
    void alertError(m.errors_wrongPassword());
    return null;
  }
}

/**
 * Imports an RCC card decrypted with the public key.
 * 공개 키로 복호화한 RCC 카드를 가져옵니다.
 *
 * @param encrypted - Encrypted card bytes. 암호화된 카드 바이트입니다.
 * @param img - Card image. 카드 이미지입니다.
 * @param assets - Asset dictionary. 에셋 사전입니다.
 * @returns New index, null on error, undefined when not imported. 오류 시 null, 가져오지 않았으면 undefined인 새 인덱스입니다.
 */
async function importRccPublic(
  encrypted: Buffer,
  img: Uint8Array,
  assets: ImportAssetDict,
): Promise<number | null | undefined> {
  const decrypted = await decryptBuffer(encrypted, "RISU_NONE");
  try {
    const normalized = normalizeCardInput({
      kind: "json",
      json: parseJsonText(Buffer.from(decrypted).toString("utf-8")),
    });
    if (
      normalized &&
      (await importCardSpec(normalized, { img, assetDict: assets }))
    ) {
      return await getLastCharacterIndex();
    }
  } catch {
    void alertError(m.errors_noData());
    return null;
  }
  return undefined;
}

/**
 * Handles an `rcc||` card text, undefined when it is not an RCC v1 card.
 * `rcc||` 카드 텍스트를 처리하며 RCC v1 카드가 아니면 undefined를 반환합니다.
 *
 * @param charaText - Card chunk text. 카드 청크 텍스트입니다.
 * @param img - Card image. 카드 이미지입니다.
 * @param assets - Asset dictionary. 에셋 사전입니다.
 * @returns New index, null, or undefined. 새 인덱스, null, 또는 undefined입니다.
 */
async function handleRccChara(
  charaText: string,
  img: Uint8Array,
  assets: ImportAssetDict,
): Promise<number | null | undefined> {
  if (!charaText.startsWith("rcc||")) return undefined;
  const parts = charaText.split("||");
  if (parts[1] !== "rccv1") return undefined;
  if (parts.length !== 5) {
    void alertError(m.errors_noData());
    return null;
  }
  const encrypted = Buffer.from(parts[2], "base64");
  const hashed = await hasher(encrypted);
  if (hashed !== parts[3]) {
    void alertError(m.errors_noData());
    return null;
  }
  const metaData = parseRccMetaData(parts[4]);
  if (metaData.usePassword) {
    const password = await alertInput(m.inputCardPassword());
    if (!password) return null;
    return await importRccWithPassword(encrypted, password, img, assets);
  }
  return await importRccPublic(encrypted, img, assets);
}

/**
 * Imports the base64 JSON card payload of a PNG chunk.
 * PNG 청크의 base64 JSON 카드 페이로드를 가져옵니다.
 *
 * @param charaText - Base64 card text. base64 카드 텍스트입니다.
 * @param img - Card image. 카드 이미지입니다.
 * @param assets - Asset dictionary. 에셋 사전입니다.
 * @returns New index. 새 인덱스입니다.
 */
async function importPngCharaData(
  charaText: string,
  img: Uint8Array,
  assets: ImportAssetDict,
): Promise<number | null> {
  const text = Buffer.from(charaText, "base64").toString("utf-8");
  const json = parseJsonText(text);
  const normalized = normalizeCardInput({ kind: "json", json });
  if (normalized) {
    await importCardSpec(normalized, { img, assetDict: assets });
    return await getLastCharacterIndex();
  }
  const imgp = await saveAsset(img);
  await createCharacterFromLegacy(convertOffSpecCards(toLegacyCard(json), imgp));
  alertNormal(m.importedCharacter());
  return await getLastCharacterIndex();
}

/**
 * Imports a PNG character card from the given file argument.
 * 주어진 파일 인자로부터 PNG 캐릭터 카드를 가져옵니다.
 *
 * @param f - Input file argument. 입력 파일 인자입니다.
 * @returns New index or null. 새 인덱스 또는 null입니다.
 */
export async function importPngFile(
  f: ImportProcessFile,
): Promise<number | null> {
  alertStore.set({
    type: "wait",
    msg: "Loading... (Reading)",
  });
  await sleep(10);

  let countStream: File | Uint8Array | ReadableStream<Uint8Array> = f.data;
  let readStream: File | Uint8Array | ReadableStream<Uint8Array> = f.data;
  if (f.data instanceof ReadableStream) {
    const tee = f.data.tee();
    readStream = tee[0];
    countStream = tee[1];
  }
  const pngChunks = await countAssetChunks(countStream);
  const png = await readPngChunks(readStream, pngChunks);

  if (!png.charaText && !png.ccv3Text) {
    void alertError(m.errors_noData());
    return null;
  }
  const charaText = png.ccv3Text || png.charaText;
  if (!png.img) {
    void alertError(m.errors_noData());
    return null;
  }
  const rccResult = await handleRccChara(charaText, png.img, png.assets);
  if (rccResult !== undefined) return rccResult;
  return await importPngCharaData(charaText, png.img, png.assets);
}