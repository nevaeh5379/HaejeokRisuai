import type { Insertable } from "kysely";
import type { ChatUpdate } from "../../../../shared/protocol/domain/chat.ts";
import type { ChatTables } from "../../../../shared/protocol/tables/chat.ts";
import { CHAT_FIELD_STORAGE } from "../../codecs/relationalCodec.ts";
import { encodeJsonValue } from "../../../postgres/jsonCodec.ts";
import { typedKeys } from "../../utils/keys.ts";

export type Rows = Insertable<ChatTables["chat.attributes"]>[];
export type Keys = (keyof ChatUpdate)[];

export const Attributes = {
  fromPatch(id: string, patch: ChatUpdate): Rows {
    return typedKeys(patch)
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
