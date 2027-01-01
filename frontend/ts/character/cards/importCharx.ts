import * as m from "src/paraglide/messages";
import { alertError, alertStore } from "../../gui/alert";
import { readModule } from "../../process/modules/modules";
import { CharXImporter } from "../../process/files/processzip";
import type { loreBook } from "@risuai/protocol/domain/database.ts";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { importCardSpec } from "./importCardSpec";
import { getLastCharacterIndex } from "./importShared";
import {
  charaCardV3Schema,
  type CharaCardV3,
  type ImportProcessFile,
} from "./importTypes";

/**
 * Applies module triggers and scripts onto a parsed v3 card.
 * 모듈 트리거와 스크립트를 파싱된 v3 카드에 적용함.
 *
 * @param card - Parsed v3 card. 파싱된 v3 카드.
 * @param md - Parsed module. 파싱된 모듈.
 */
function applyModuleToCard(card: CharaCardV3, md: RisuModule): void {
  const risuai = card.data.extensions.risuai ?? {};
  card.data.extensions.risuai = risuai;
  risuai.triggerscript = md.trigger ?? [];
  risuai.customScripts = md.regex ?? [];
}

/**
 * Imports a charx/jpeg card file into storage.
 * charx/jpeg 카드 파일을 저장소에 가져옵니다.
 *
 * @param f - Input file argument. 입력 파일 인자.
 * @returns The character when requested, otherwise the new index or null. 요청 시 캐릭터, 그 외에는 새 인덱스 또는 null.
 */
export async function importCharxFile(
  f: ImportProcessFile,
): Promise<character | number | false | null> {
  console.log("reading charx");
  alertStore.set({
    type: "wait",
    msg: "Loading... (Reading)",
  });

  const importer = new CharXImporter();
  importer.alertInfo = true;
  await importer.parse(f.data);
  const cardData = importer.cardData;
  if (!cardData) {
    void alertError(m.errors_noData());
    return null;
  }
  const card = charaCardV3Schema.parse(JSON.parse(cardData));

  const moduleData = importer.moduleData;
  let overrideLorebook: loreBook[] | null = null;
  if (moduleData) {
    const md = await readModule(Buffer.from(moduleData));
    if (md) {
      applyModuleToCard(card, md);
      if (md.lorebook) overrideLorebook = md.lorebook;
    }
  }
  await importer.done();

  const wantsCharacter = f.returnCharacter === true;
  const result = await importCardSpec(card, {
    mode: "normal",
    assetDict: importer.assets,
    overrideLorebook,
    returnValue: wantsCharacter,
  });
  if (wantsCharacter) return result === true ? null : result;
  return await getLastCharacterIndex();
}
