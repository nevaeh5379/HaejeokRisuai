import type { Insertable } from "kysely";
import type { ChatUpdate } from "../../../../shared/protocol/domain/chat.ts";
import type { ChatTables } from "../../../../shared/protocol/tables/chat.ts";
import { CHAT_FIELD_STORAGE } from "../../relationalCodec.ts";
import { encodeJsonValue } from "../../jsonCodec.ts";

export type Rows = Insertable<ChatTables["chat.attributes"]>[];
export type Keys = (keyof ChatUpdate)[];

export const Attributes = {
  fromPatch(id: string, patch: ChatUpdate): Rows {
    return (Object.keys(patch) as Keys)
      .filter(
        (e) =>
          patch[e] !== undefined && CHAT_FIELD_STORAGE[e].kind === "attribute",
      )
      .map((e) => {
        return {
          chat_id: id,
          key: e,
          value: JSON.stringify(encodeJsonValue(patch[e])),
        } satisfies Insertable<ChatTables["chat.attributes"]>;
      });
  },
};
