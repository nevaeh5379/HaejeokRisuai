import type { Insertable } from "kysely";
import type { ChatUpdate } from "../../../../shared/protocol/domain/chat.ts";
import type { ChatTables } from "../../../../shared/protocol/tables/chat.ts";
import { CHAT_FIELD_STORAGE } from "../../relationalCodec.ts";
import { typedKeys } from "../../utils/keys.ts";

export type Rows = Insertable<ChatTables["chat.attributes"]>[];
export type Keys = (keyof ChatUpdate)[];

export const Attributes = {
  fromPatch(id: string, patch: ChatUpdate): Rows {
    const rows: Rows = [];
    for (const key of typedKeys(patch)) {
      if (CHAT_FIELD_STORAGE[key].kind !== "attribute") continue;
      const value = patch[key];
      if (value === undefined) continue;
      if (value === null) {
        throw new Error(`Attribute "${key}" must not be null.`);
      }
      rows.push({
        chat_id: id,
        key,
        value,
      });
    }
    return rows;
  },
};
