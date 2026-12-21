import * as m from "src/paraglide/messages";
import { alertError, alertNormal } from "../../gui/alert";
import { selectFileByDom } from "../../util/util";
import { checkCharOrder } from "../order";
import { createCharacterFromLegacy } from "../../plugins/legacyStorageBridge";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import { convertOffSpecCards } from "./convert";
import {
  hasLegacyCardFields,
  parseJsonText,
  toLegacyCard,
} from "./importParse";
import { normalizeCardInput } from "./importNormalize";
import { importCardSpec } from "./importCardSpec";
import { importCharxFile } from "./importCharx";
import { importPngFile } from "./importPng";
import { getLastCharacterIndex } from "./importShared";
import { runCharacterUrlImport } from "./urlImport";
import type { CharacterCardV3 } from "@risuai/ccardlib";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { CharacterCardV2Risu } from "./types";
import type {
  CardSpecPublicOptions,
  ImportProcessFile,
} from "./importTypes";

/**
 * Imports a `.json` character file argument.
 * `.json` 캐릭터 파일 인자를 가져옵니다.
 *
 * @param f - Input file argument. 입력 파일 인자입니다.
 * @returns The new index on success, otherwise null. 성공 시 새 인덱스이며 그 외에는 null입니다.
 */
async function importJsonFile(f: ImportProcessFile): Promise<number | null> {
  if (f.data instanceof ReadableStream) return null;

  const data =
    f.data instanceof Uint8Array
      ? f.data
      : new Uint8Array(await f.data.arrayBuffer());
  const json = parseJsonText(Buffer.from(data).toString("utf-8"));
  const normalized = normalizeCardInput({ kind: "json", json });
  if (normalized && (await importCardSpec(normalized, {}))) {
    return await getLastCharacterIndex();
  }

  if (hasLegacyCardFields(json)) {
    await createCharacterFromLegacy(convertOffSpecCards(toLegacyCard(json)));
    alertNormal(m.importedCharacter());
    return null;
  }
  void alertError(m.errors_noData());
  return null;
}

/**
 * Runs the whole character import pipeline for one file argument.
 * 파일 인자 하나에 대한 캐릭터 가져오기 파이프라인 전체를 실행합니다.
 *
 * @param f - Input file argument. 입력 파일 인자입니다.
 * @returns The character when requested, otherwise the new index or null. 요청 시 캐릭터이며, 그 외에는 새 인덱스 또는 null입니다.
 */
async function runImportProcess(
  f: ImportProcessFile,
): Promise<character | number | false | null> {
  if (f.name.endsWith("json")) return await importJsonFile(f);

  const sql = await getSqlStorage();
  const statics = (await sql.setting.get("statics")) ?? {
    messages: 0,
    imports: 0,
  };
  await sql.setting.set("statics", {
    ...statics,
    imports: statics.imports + 1,
  });

  if (
    f.name.endsWith("charx") ||
    f.name.endsWith("jpg") ||
    f.name.endsWith("jpeg")
  ) {
    return await importCharxFile(f);
  }

  if (!f.name.endsWith("png")) {
    void alertError(m.errors_noData());
    return null;
  }

  return await importPngFile(f);
}

/**
 * Opens the file picker and imports every selected character file.
 * 파일 선택기를 열고 선택된 모든 캐릭터 파일을 가져옵니다.
 */
export async function importCharacter() {
  try {
    const files = await selectFileByDom(["*"], "multiple");
    if (!files) return;

    for (const f of files) {
      await importCharacterProcess({
        name: f.name,
        data: f,
      });
      await checkCharOrder();
    }
  } catch (error) {
    void alertError(error);
    return null;
  }
}

/**
 * Imports one character file, optionally returning the created character.
 * 캐릭터 파일 하나를 가져오며 선택적으로 생성된 캐릭터를 반환합니다.
 *
 * @param f - Input file argument. 입력 파일 인자입니다.
 * @returns The created character when `returnCharacter` is true, otherwise the new index or null. `returnCharacter`가 true면 생성된 캐릭터, 그 외에는 새 인덱스 또는 null입니다.
 */
export async function importCharacterProcess(
  f: ImportProcessFile & { returnCharacter: true },
): Promise<character | number | null>;
export async function importCharacterProcess(
  f: ImportProcessFile,
): Promise<number | null>;
export async function importCharacterProcess(
  f: ImportProcessFile,
): Promise<character | number | false | null> {
  return await runImportProcess(f);
}

/**
 * Fetches one charx path through Tauri and imports it.
 * Tauri를 통해 charx 경로 하나를 가져와 가져옵니다.
 *
 * @param path - Full file path. 전체 파일 경로입니다.
 * @param name - File base name. 파일 기본 이름입니다.
 * @param convertFileSrc - Tauri file URL converter. Tauri 파일 URL 변환기입니다.
 */
async function importCharxPath(
  path: string,
  name: string,
  convertFileSrc: (file: string) => string,
): Promise<void> {
  const controller = new AbortController();
  try {
    const response = await fetch(convertFileSrc(path), {
      signal: controller.signal,
    });

    if (!response.ok || !response.body) {
      throw new Error(`Failed to read file: ${response.status}`);
    }

    await importCharacterProcess({
      name: name.toLowerCase(),
      data: response.body,
    });
  } catch (error: unknown) {
    void alertError(String(error));
  }
}

/**
 * Imports the given Tauri file paths through the shared import queue.
 * 주어진 Tauri 파일 경로를 공유 가져오기 큐를 통해 가져옵니다.
 *
 * @param paths - File paths to import. 가져올 파일 경로입니다.
 */
async function importFiles(paths: string[]): Promise<void> {
  const { convertFileSrc } = await import("@tauri-apps/api/core");
  console.log(paths);
  for (const path of paths) {
    console.log(path);
    const name = path.split(/[\\/]/).pop() ?? "";
    if (name.toLowerCase().endsWith(".charx")) {
      await importCharxPath(path, name, convertFileSrc);
    }
  }
}

const importQueue = Promise.resolve();

/**
 * Enqueues character file imports so they run one after another.
 * 캐릭터 파일 가져오기를 순차적으로 실행되도록 대기열에 넣습니다.
 *
 * @param paths - File paths to import. 가져올 파일 경로입니다.
 */
export async function enqueueFiles(paths: string[]) {
  return importQueue
    .then(() => importFiles(paths))
    .catch((error: unknown) => {
      void alertError(String(error));
    });
}

/**
 * Runs the URL/hash driven import flow.
 * URL/해시 기반 가져오기 흐름을 실행합니다.
 */
export async function characterURLImport() {
  return await runCharacterUrlImport();
}

/**
 * Imports a spec character card into storage.
 * 스펙 캐릭터 카드를 저장소에 가져옵니다.
 *
 * @param card - Spec card. 스펙 카드입니다.
 * @param img - Optional card image. 선택적 카드 이미지입니다.
 * @param mode - Import mode. 가져오기 모드입니다.
 * @param options - Extra options. 추가 옵션입니다.
 * @returns The character when requested, otherwise the success flag. 요청 시 캐릭터이며, 그 외에는 성공 여부입니다.
 */
export async function importCharacterCardSpec(
  card: CharacterCardV2Risu | CharacterCardV3,
  img?: Uint8Array,
  mode?: "hub" | "normal",
  options?: CardSpecPublicOptions & { returnValue: true },
): Promise<character | false>;
export async function importCharacterCardSpec(
  card: CharacterCardV2Risu | CharacterCardV3,
  img?: Uint8Array,
  mode?: "hub" | "normal",
  options?: CardSpecPublicOptions,
): Promise<boolean>;
export async function importCharacterCardSpec(
  card: CharacterCardV2Risu | CharacterCardV3,
  img?: Uint8Array,
  mode: "hub" | "normal" = "normal",
  options?: CardSpecPublicOptions,
): Promise<character | boolean> {
  const normalized = normalizeCardInput(
    card.spec === "chara_card_v2"
      ? { kind: "v2", card }
      : { kind: "v3", card },
  );
  if (!normalized) return false;
  return await importCardSpec(normalized, {
    img,
    mode,
    assetDict: options?.assetDict,
    overrideLorebook: options?.overrideLorebook,
    returnValue: options?.returnValue ?? false,
  });
}