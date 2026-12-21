import { CHARACTER_KEYS } from "@risuai/protocol/domain/character.ts";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { groupChat } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import type { TranslatorPreset } from "@risuai/protocol/domain/translatorPresets.ts";
import type { simpleCharacterArgument } from "../parser/parser.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { getCurrentTranslatorPresetFromState } from "./presets";

/** Character shape accepted by translation processing helpers.
 * 번역 처리 헬퍼가 허용하는 캐릭터 형태입니다. */
export type TranslationCharacter =
  | CharacterFields
  | character
  | groupChat
  | simpleCharacterArgument;

/** Signature of the lazily loaded Bergamot translation function.
 * 지연 로드되는 Bergamot 번역 함수의 시그니처입니다. */
export type BergamotTranslateFn = (
  text: string,
  from: string,
  to: string,
  html?: boolean,
) => Promise<string>;

let bergamotTranslate: BergamotTranslateFn | null = null;

/**
 * Loads the Bergamot translator module once and returns its translate
 * function.
 * Bergamot 번역기 모듈을 한 번만 로드하고 번역 함수를 반환합니다.
 *
 * @returns The Bergamot translate function. / Bergamot 번역 함수.
 */
export async function loadBergamotTranslate(): Promise<BergamotTranslateFn> {
  if (!bergamotTranslate) {
    const bergamotTranslator = await import("./bergamotTranslator");
    bergamotTranslate = bergamotTranslator.bergamotTranslate;
  }
  return bergamotTranslate;
}

/**
 * Loads the selected character's fields for translation processing.
 * 번역 처리에 필요한 선택된 캐릭터의 필드를 로드합니다.
 *
 * @param chaId - Character ID to load, or `null` when none is selected. 로드할 캐릭터 ID이며 선택된 캐릭터가 없으면 `null`입니다.
 * @returns Character fields, or `undefined` when unavailable. 캐릭터 필드이며 사용할 수 없으면 `undefined`입니다.
 */
export async function readTranslationCharacter(
  chaId: string | null,
): Promise<CharacterFields | undefined> {
  if (!chaId) return undefined;
  const sql = await getSqlStorage();
  const [firstKey, ...restKeys] = CHARACTER_KEYS;
  try {
    return await sql.character.read(chaId, firstKey, ...restKeys);
  } catch {
    return undefined;
  }
}

/**
 * Reads preset fields from the active preset, or from the first preset when
 * none is active.
 * 활성 프리셋에서 프리셋 필드를 읽되, 활성 프리셋이 없으면 첫 번째
 * 프리셋에서 읽습니다.
 *
 * @param keys - Preset field keys to read. / 읽을 프리셋 필드 키.
 * @returns The picked preset fields, or null when no preset exists. / 선택된 프리셋 필드이며, 프리셋이 없으면 null.
 */
export async function readPresetFields<K extends keyof PresetFields>(
  ...keys: [K, ...K[]]
): Promise<Pick<PresetFields, K> | null> {
  const sql = await getSqlStorage();
  const active = await sql.preset.active.get();
  if (active) return await active.get(...keys);
  const first = await sql.preset.list({ offset: 0, limit: 1 });
  if (first.length === 0) return null;
  return await sql.preset.read(first[0].id, ...keys);
}

/**
 * Loads the active translator preset directly from SQL-backed settings.
 * SQL 기반 설정에서 활성 번역기 프리셋을 직접 로드합니다.
 *
 * @returns The current translator preset. 현재 번역기 프리셋입니다.
 */
export async function getCurrentTranslatorPreset(): Promise<TranslatorPreset> {
  const sql = await getSqlStorage();
  const state = await sql.setting.getMany([
    "translatorPrompt",
    "translatorMaxResponse",
    "translatorPresets",
    "translatorPresetId",
  ]);
  return getCurrentTranslatorPresetFromState(state);
}
