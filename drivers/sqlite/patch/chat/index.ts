import type { Updateable } from "kysely";
import type { ChatUpdate } from "../../../../shared/protocol/domain/chat.ts";
import type { ChatsTable } from "../../../../shared/protocol/tables/chat.ts";
import { CHAT_FIELD_STORAGE } from "../../codecs/relationalCodec.ts";
import { typedKeys } from "../../utils/keys.ts";
import { Attributes } from "./attributes.ts";
import { Relation } from "./relation.ts";

export function getColumn(patch: ChatUpdate): Updateable<ChatsTable> {
  let columns: Updateable<ChatsTable> = {};
  for (const key of typedKeys(patch)) {
    if (patch[key] === undefined) continue;
    const storage = CHAT_FIELD_STORAGE[key];
    if (storage.kind !== "column") continue;
    columns = { ...columns, [storage.column]: patch[key] };
  }
  return columns;
}

/** PostgreSQL chat write inputs derived from the table declarations. */
export function chatPatch(id: string, patch: ChatUpdate) {
  const columns = getColumn(patch);
  const relations = Relation.fromPatch(id, patch);
  const attributes = Attributes.fromPatch(id, patch);
  return { columns, relations, attributes };
}
