import * as m from "src/paraglide/messages";
import { alertError, alertStore } from "../../gui/alert";
import { readModule } from "../../process/modules/modules";
import { CharXImporter } from "../../process/files/processzip";
import type { loreBook } from "@risuai/protocol/domain/database.ts";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { parseJsonText } from "./importParse";
import { normalizeCardInput } from "./importNormalize";
import { importCardSpec } from "./importCardSpec";
import { getLastCharacterIndex } from "./importShared";
import type { ImportProcessFile, NormalizedCard } from "./importTypes";

/**
 * Applies module triggers and scripts onto a normalized card.
 * 모듈 트리거와 스크립트를 정규화된 카드에 적용합니다.
 *
 * @param card - Normalized card. 정규화된 카드입니다.
 * @param md - Parsed module. 파싱된 모듈입니다.
 */
function applyModuleToCard(card: NormalizedCard, md: RisuModule): void {
  const risuai = card.data.risuai ?? {};
  card.data.risuai = risuai;
  risuai.triggerscript = md.trigger ?? [];
  risuai.customScripts = md.regex ?? [];
}

/**
 * Imports a charx/jpeg card file into storage.
 * charx/jpeg 카드 파일을 저장소에 가져옵니다.
 *
 * @param f - Input file argument. 입력 파일 인자입니다.
 * @returns The character when requested, otherwise the new index or null. 요청 시 캐릭터이며, 그 외에는 새 인덱스 또는 null입니다.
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
  const normalized = normalizeCardInput({
    kind: "json",
    json: parseJsonText(cardData),
  });
  if (!normalized || normalized.spec !== "chara_card_v3") {
    void alertError(m.errors_noData());
    return null;
  }

  const moduleData = importer.moduleData;
  let overrideLorebook: loreBook[] | null = null;
  if (moduleData) {
    const md = await readModule(Buffer.from(moduleData));
    if (md) {
      applyModuleToCard(normalized, md);
      if (md.lorebook) overrideLorebook = md.lorebook;
    }
  }
  await importer.done();

  const wantsCharacter = f.returnCharacter === true;
  const result = await importCardSpec(normalized, {
    mode: "normal",
    assetDict: importer.assets,
    overrideLorebook,
    returnValue: wantsCharacter,
  });
  if (wantsCharacter) return result === true ? null : result;
  return await getLastCharacterIndex();
}