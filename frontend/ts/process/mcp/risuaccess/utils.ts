import type { groupChat } from "@risuai/protocol/domain/database.ts";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import { CHARACTER_KEYS } from "@risuai/protocol/domain/character.ts";
import {
  GROUP_CHAT_KEYS,
  type GroupChatFields,
} from "@risuai/protocol/domain/groupChat.ts";

import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";

const CHARACTER_READ_KEYS = [...CHARACTER_KEYS] as [
  keyof CharacterFields,
  ...(keyof CharacterFields)[],
];
const GROUP_READ_KEYS = [...GROUP_CHAT_KEYS] as [
  keyof GroupChatFields,
  ...(keyof GroupChatFields)[],
];

/**
 * Loads a character or group by ID/name, or the active selection when ID is empty.
 * ID·이름으로 캐릭터나 그룹을 불러오며 ID가 비어 있으면 현재 선택 항목을 사용합니다.
 *
 * @param id - Character ID or display name; empty selects the active character. 캐릭터 ID·표시 이름이며 빈 값은 활성 캐릭터를 선택합니다.
 * @returns Character/group record, or `undefined` when missing. 캐릭터·그룹 레코드이며 없으면 `undefined`입니다.
 */
export async function getCharacter(
  id: string,
): Promise<CharacterFields | groupChat | undefined> {
  const sql = await getSqlStorage();
  let targetId: string | undefined;

  if (!id) {
    targetId = activeSelection.chaId ?? undefined;
  } else {
    try {
      const fields = await sql.character.read(id, "chaId");
      targetId = fields.chaId ?? id;
    } catch {
      const matches = await sql.character.searchByName(id, 100);
      targetId = matches.find((item) => item.name === id)?.id;
    }
  }

  if (!targetId) return undefined;
  try {
    const fields = await sql.character.read(targetId, ...CHARACTER_READ_KEYS);
    return fields;
  } catch {
    try {
      const fields = await sql.group.read(targetId, ...GROUP_READ_KEYS);
      return fields as unknown as groupChat;
    } catch {
      return undefined;
    }
  }
}
