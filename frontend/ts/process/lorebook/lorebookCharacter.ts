import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { groupChat } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { LoreTargetCharacter } from "./lorebookPromptTypes";

/**
 * Converts a stored character or group row into a parser character value.
 * 저장된 캐릭터 또는 그룹 행을 파서 캐릭터 값으로 변환합니다.
 *
 * @param char - Stored lore target character. 저장된 로어 대상 캐릭터입니다.
 * @returns Character value accepted by the chat parser. 채팅 파서가 허용하는 캐릭터 값입니다.
 */
export function toParserCharacter(
  char: LoreTargetCharacter,
): CharacterFields | groupChat | character {
  if (char.type === "group") {
    return {
      ...char,
      chats: [],
      chatFolders: [],
      chatPage: 0,
    };
  }
  return char;
}

/**
 * Converts a stored lore target into the module lookup character shape.
 * 저장된 로어 대상을 모듈 조회용 캐릭터 형태로 변환합니다.
 *
 * @param char - Stored lore target character. 저장된 로어 대상 캐릭터입니다.
 * @returns Character subset used for module resolution. 모듈 해석에 사용하는 캐릭터 부분 집합입니다.
 */
export function toModuleCharacter(
  char: LoreTargetCharacter,
): Pick<CharacterFields, "modules"> {
  if (char.type === "group") return {};
  return char;
}
