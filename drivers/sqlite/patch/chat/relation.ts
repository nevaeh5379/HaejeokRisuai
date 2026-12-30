import type { Insertable } from "kysely";
import type { ChatUpdate } from "../../../../shared/protocol/domain/chat.ts";
import type { ChatTables } from "../../../../shared/protocol/tables/chat.ts";
import { splitLore } from "../../codecs/relationalCodec.ts";
import { encodeJsonValue } from "../../../postgres/jsonCodec.ts";
import { typedKeys } from "../../utils/keys.ts";

//TODO 중복 선언?
export const CHAT_RELATIONS = {
  localLore: { table: "chat.lore_entries" },
  suggestMessages: { table: "chat.suggestions" },
  modules: { table: "chat.modules" },
  scriptstate: { table: "chat.script_state" },
  bookmarks: { table: "chat.bookmarks" },
  hypaV2Data: { table: "chat.memory", memoryType: "hypa-v2" },
  hypaV3Data: { table: "chat.memory", memoryType: "hypa-v3" },
} as const;

export type Key = keyof typeof CHAT_RELATIONS;
export type Rows = {
  [K in Key]?: Insertable<ChatTables[(typeof CHAT_RELATIONS)[K]["table"]]>[];
};
type RelationMappers = {
  [K in Key]: (
    id: string,
    value: NonNullable<ChatUpdate[K]>,
    patch: ChatUpdate,
  ) => NonNullable<Rows[K]>;
};

const relationMappers: RelationMappers = {
  localLore: (id, value) => {
    // splitLore yields object cache payloads; the map below serializes them.
    const rows = splitLore({ chat_id: id }, value);
    return rows.map((row) => {
      let cachePayload: string | null = null;
      if (row.cache_payload != null) {
        cachePayload = JSON.stringify(row.cache_payload);
      }
      return { ...row, cache_payload: cachePayload };
    });
  },
  suggestMessages: (id, values) =>
    values.map((content, position) => ({ chat_id: id, position, content })),
  modules: (id, values) =>
    values.map((module_id, position) => ({ chat_id: id, position, module_id })),
  bookmarks: (id, values) =>
    values.map((bookmark, position) => ({
      chat_id: id,
      position,
      message_id: bookmark.messageId,
      name: bookmark.name ?? null,
    })),
  scriptstate: (id, values) => {
    const rows: Insertable<ChatTables["chat.script_state"]>[] = [];
    for (const [key, value] of Object.entries(values)) {
      const entryValue: unknown = value;
      if (entryValue === undefined) continue;
      const row: Insertable<ChatTables["chat.script_state"]> = {
        chat_id: id,
        key,
        value_type: "text",
        text_value: null,
        number_value: null,
        boolean_value: null,
      };

      if (value === null) {
        row.value_type = "null";
      } else if (typeof value === "string") {
        row.value_type = "text";
        row.text_value = value;
      } else if (typeof value === "number" && Number.isFinite(value)) {
        row.value_type = "number";
        row.number_value = value;
      } else if (typeof value === "boolean") {
        row.value_type = "boolean";
        row.boolean_value = value;
      } else {
        throw new Error(`Unsupported scriptstate value for key "${key}": ${typeof value}`);
      }
      rows.push(row);
    }
    return rows;
  },
  hypaV2Data: (id, value) => [
    {
      chat_id: id,
      memory_type: "hypa-v2",
      payload: JSON.stringify(encodeJsonValue(value)),
    },
  ],
  hypaV3Data: (id, value) => [
    {
      chat_id: id,
      memory_type: "hypa-v3",
      payload: JSON.stringify(encodeJsonValue(value)),
    },
  ],
};

function getRows<K extends Key>(
  id: string,
  key: K,
  patch: ChatUpdate,
): Rows[K] {
  const value = patch[key];
  if (value === undefined) return undefined;
  return relationMappers[key](id, value, patch);
}

export const Relation = {
  fromPatch(id: string, patch: ChatUpdate): Rows {
    let relations: Rows = {};
    for (const key of typedKeys(relationMappers)) {
      if (patch[key] === undefined) continue;
      relations = { ...relations, [key]: getRows(id, key, patch) };
    }
    return relations;
  },
};
