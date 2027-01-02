import type { Logger } from "@logtape/logtape";
import {
  sql,
  type ColumnType,
  type Insertable,
  type Kysely,
  type Selectable,
  type Transaction,
  type Updateable,
} from "kysely";
import type { CharacterUpdate } from "../../../shared/protocol/domain/character.ts";
import {
  GroupChat,
  type GroupChatFields,
  type GroupChatUpdate,
  validateGroupChatKeys,
  validateGroupChatUpdate,
} from "../../../shared/protocol/domain/groupChat.ts";
import type { GroupCreate } from "../../../shared/protocol/domain/storageWrites.ts";
import type {
  CharacterTables,
  CharactersTable,
  GroupMembersTable,
} from "../../../shared/protocol/tables/character.ts";
import type { ISqlStorage } from "../../../shared/storage/src/sqlStorage.ts";
import { encodeJsonValue } from "../../postgres/jsonCodec.ts";
import {
  applyGroupAttributeField,
  applyGroupColumnField,
  applyGroupMemberField,
  type GroupReadRow,
} from "../codecs/groupProjection.ts";
import {
  CHARACTER_RELATIONS,
  GROUP_FIELD_COLUMNS,
  GROUP_MEMBER_KEYS,
  GROUP_RELATION_KEYS,
  containsNul,
  isGroupAttributeKey,
  parseCharacterRelatedRows,
  rebuildCharacter,
  type CharacterRelation,
} from "../codecs/relationalCodec.ts";
import { projectFields } from "../fieldProjection.ts";
import { typedKeys } from "../keys.ts";
import { groupChatFieldsBase } from "../projectionBases.ts";
import type { CharacterAttributeRow } from "../relationalRows.ts";
import { characterAttributeRowSchema } from "../rowSchemas.ts";
import type { CharacterInsertInput } from "../writes/insertRecords.ts";
import {
  insertOrdered,
  type CreateRows,
  type WriteTables,
} from "../writes/records.ts";

/** Shared character relation key supported on group chats. 그룹 채팅에서 지원하는 공용 캐릭터 관계 키. */
export type GroupSharedRelationKey = (typeof GROUP_RELATION_KEYS)[number];

/** Serialized character attribute row ready for driver upsert. 드라이버 업서트용 직렬화 캐릭터 속성 행. */
export type GroupAttributeInsertRow = {
  character_id: string;
  key: string;
  value: string;
};

/**
 * Minimal table subset required by {@link CommonGroupStorage}.
 * {@link CommonGroupStorage}가 요구하는 최소 테이블 집합.
 */
export interface GroupDomainTables {
  "character.characters": Omit<CharactersTable, "updated_at"> & {
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  "character.attributes": Omit<
    CharacterTables["character.attributes"],
    "value"
  > & {
    value: ColumnType<
      CharacterTables["character.attributes"]["value"],
      CharacterTables["character.attributes"]["value"] | string,
      CharacterTables["character.attributes"]["value"] | string
    >;
  };
  "character.group_members": GroupMembersTable;
  "character.greetings": CharacterTables["character.greetings"];
  "character.scripts": Omit<
    CharacterTables["character.scripts"],
    "trigger_payload"
  > & {
    trigger_payload: ColumnType<
      CharacterTables["character.scripts"]["trigger_payload"],
      CharacterTables["character.scripts"]["trigger_payload"] | string,
      CharacterTables["character.scripts"]["trigger_payload"] | string
    >;
  };
  "character.emotions": CharacterTables["character.emotions"];
  "character.lore_entries": Omit<
    CharacterTables["character.lore_entries"],
    "cache_payload"
  > & {
    cache_payload: ColumnType<
      CharacterTables["character.lore_entries"]["cache_payload"],
      CharacterTables["character.lore_entries"]["cache_payload"] | string,
      CharacterTables["character.lore_entries"]["cache_payload"] | string
    >;
  };
}

/**
 * Driver-supplied callbacks backing {@link CommonGroupStorage}.
 * {@link CommonGroupStorage}를 지원하는 드라이버별 콜백 어댑터.
 */
export interface GroupDomainOps<DB> {
  db: Kysely<DB>;
  log: Logger;
  newId(): string;
  setCurrentRevision(revision: number): void;
  pickTables(db: Kysely<DB>): Kysely<GroupDomainTables>;
  pickTrxTables(trx: Transaction<DB>): Transaction<GroupDomainTables>;
  pickWriteTables(trx: Transaction<DB>): Transaction<WriteTables>;
  writeBatch(
    action: string,
    run: (trx: Transaction<DB>) => Promise<void>,
  ): Promise<void>;
  beginRevision(trx: Transaction<DB>, action: string): Promise<number>;
  insertCharacterInTrx(
    trx: Transaction<DB>,
    input: CharacterInsertInput,
  ): Promise<void>;
  updateCharacterColumns(
    trx: Transaction<DB>,
    id: string,
    columnPatch: Updateable<CharactersTable>,
  ): Promise<void>;
  insertRelationRows(
    trx: Transaction<DB>,
    id: string,
    relationKeys: readonly GroupSharedRelationKey[],
    relationPatch: CharacterUpdate,
  ): Promise<void>;
  insertGroupMembers(
    trx: Transaction<DB>,
    rows: readonly Insertable<GroupMembersTable>[],
  ): Promise<void>;
  attributeDistinctOperator: "is distinct from" | "is not";
}

const GROUP_COLUMN_INDEX: { [key: string]: keyof CharactersTable } =
  GROUP_FIELD_COLUMNS;

const GROUP_RELATION_INDEX: { [key: string]: CharacterRelation } =
  CHARACTER_RELATIONS;

type GroupRelationSpec =
  (typeof CHARACTER_RELATIONS)[GroupSharedRelationKey];
type GroupRelationTable = GroupRelationSpec["table"];
type GroupRelationRow = Selectable<CharacterTables[GroupRelationTable]>;

type GroupReadLoad = {
  attributes: readonly CharacterAttributeRow[];
  relations: Partial<Record<GroupSharedRelationKey, GroupRelationRow[]>>;
  members: Selectable<GroupMembersTable>[];
};

function groupColumnOf(
  key: keyof GroupChatFields,
): keyof CharactersTable | undefined {
  return Object.hasOwn(GROUP_COLUMN_INDEX, key)
    ? GROUP_COLUMN_INDEX[key]
    : undefined;
}

function setPropertyValue<T extends object>(
  target: T,
  key: string,
  value: GroupChatUpdate[GroupSharedRelationKey],
): T {
  return { ...target, [key]: value };
}

function setNullableColumn(
  target: Updateable<CharactersTable>,
  column: keyof CharactersTable,
  value: GroupChatUpdate[keyof GroupChatUpdate],
): Updateable<CharactersTable> {
  return { ...target, [column]: value === undefined ? null : value };
}

function applyGroupRelationField(
  values: GroupChatFields,
  row: GroupReadRow,
  relations: Partial<Record<GroupSharedRelationKey, GroupRelationRow[]>>,
  key: GroupSharedRelationKey,
): GroupChatFields {
  const rel = GROUP_RELATION_INDEX[key];
  const rows = relations[key] ?? [];
  if (rows.length === 0) return values;
  const sorted = [...rows].sort((a, b) => a.position - b.position);
  const rebuilt = rebuildCharacter(
    row,
    parseCharacterRelatedRows({ [rel.related]: sorted }),
  );
  switch (key) {
    case "alternateGreetings":
      return { ...values, alternateGreetings: rebuilt.alternateGreetings };
    case "emotionImages":
      return rebuilt.emotionImages !== undefined
        ? { ...values, emotionImages: rebuilt.emotionImages }
        : values;
    case "customscript":
      return rebuilt.customscript !== undefined
        ? { ...values, customscript: rebuilt.customscript }
        : values;
    case "globalLore":
      return rebuilt.globalLore !== undefined
        ? { ...values, globalLore: rebuilt.globalLore }
        : values;
  }
}

function applyGroupKey(
  values: GroupChatFields,
  key: keyof GroupChatFields,
  row: GroupReadRow,
  loaded: GroupReadLoad,
): GroupChatFields {
  if (GROUP_MEMBER_KEYS.has(key)) {
    return applyGroupMemberField(values, key, loaded.members);
  }
  if (key === "chaId" || key === "type" || groupColumnOf(key) !== undefined) {
    return applyGroupColumnField(values, key, row);
  }
  const relationKey = GROUP_RELATION_KEYS.find(
    (candidate) => candidate === key,
  );
  if (relationKey !== undefined) {
    return applyGroupRelationField(values, row, loaded.relations, relationKey);
  }
  if (isGroupAttributeKey(key)) {
    const attribute = loaded.attributes.find((entry) => entry.key === key);
    if (attribute !== undefined) {
      return applyGroupAttributeField(values, attribute);
    }
  }
  return values;
}

function decodeGroupReadRow<K extends keyof GroupChatFields>(
  row: GroupReadRow,
  keys: readonly K[],
  loaded: GroupReadLoad,
): Pick<GroupChatFields, K> {
  let values = groupChatFieldsBase();
  for (const key of keys) {
    values = applyGroupKey(values, key, row, loaded);
  }
  return projectFields(values, keys);
}

function planGroupKeys(unique: readonly (keyof GroupChatFields)[]): {
  columns: Set<keyof CharactersTable>;
  relationKeys: GroupSharedRelationKey[];
  attributeKeys: (keyof GroupChatFields)[];
  needMembers: boolean;
} {
  const columns = new Set<keyof CharactersTable>(["id", "kind"]);
  const uniqueSet = new Set<string>(unique);
  const attributeKeys: (keyof GroupChatFields)[] = [];
  let needMembers = false;
  for (const key of unique) {
    const column = groupColumnOf(key);
    if (column !== undefined) columns.add(column);
    if (GROUP_MEMBER_KEYS.has(key)) needMembers = true;
    if (isGroupAttributeKey(key)) attributeKeys.push(key);
  }
  const relationKeys = GROUP_RELATION_KEYS.filter((key) => uniqueSet.has(key));
  return { columns, relationKeys, attributeKeys, needMembers };
}

function classifyGroupPatch(
  id: string,
  patch: GroupChatUpdate,
  patchKeys: readonly (keyof GroupChatFields)[],
): {
  columnPatch: Updateable<CharactersTable>;
  relationKeys: GroupSharedRelationKey[];
  attributesUpsert: GroupAttributeInsertRow[];
  attributesDelete: string[];
} {
  let columnPatch: Updateable<CharactersTable> = {};
  const patchKeySet = new Set<string>(patchKeys);
  const relationKeys = GROUP_RELATION_KEYS.filter((key) =>
    patchKeySet.has(key),
  );
  const attributesUpsert: GroupAttributeInsertRow[] = [];
  const attributesDelete: string[] = [];

  for (const key of patchKeys) {
    if (key === "chaId" || key === "type") continue;
    const value = patch[key];
    const column = groupColumnOf(key);
    if (column !== undefined) {
      columnPatch = setNullableColumn(columnPatch, column, value);
    } else if (isGroupAttributeKey(key)) {
      if (value === undefined) {
        attributesDelete.push(key);
      } else {
        attributesUpsert.push({
          character_id: id,
          key,
          value: JSON.stringify(encodeJsonValue(value)),
        });
      }
    }
  }
  return { columnPatch, relationKeys, attributesUpsert, attributesDelete };
}

async function loadSharedRelationRows(
  db: Kysely<GroupDomainTables>,
  ids: readonly string[],
  rel: GroupRelationSpec,
): Promise<GroupRelationRow[]> {
  if (rel.table === "character.greetings") {
    return db
      .selectFrom("character.greetings")
      .selectAll()
      .where("character_id", "in", ids)
      .where("greeting_type", "=", rel.discriminator[1])
      .orderBy("character_id", "asc")
      .orderBy("position", "asc")
      .execute();
  }
  if (rel.table === "character.scripts") {
    return db
      .selectFrom("character.scripts")
      .selectAll()
      .where("character_id", "in", ids)
      .where("script_kind", "=", rel.discriminator[1])
      .orderBy("character_id", "asc")
      .orderBy("position", "asc")
      .execute();
  }
  if (rel.table === "character.emotions") {
    return db
      .selectFrom("character.emotions")
      .selectAll()
      .where("character_id", "in", ids)
      .orderBy("character_id", "asc")
      .orderBy("position", "asc")
      .execute();
  }
  return db
    .selectFrom("character.lore_entries")
    .selectAll()
    .where("character_id", "in", ids)
    .orderBy("character_id", "asc")
    .orderBy("position", "asc")
    .execute();
}

type GroupDomain = ISqlStorage["group"];

/**
 * Shared `ISqlStorage["group"]` domain implementation reused by PostgreSQL and SQLite drivers.
 * PostgreSQL과 SQLite 드라이버가 공용으로 사용하는 `ISqlStorage["group"]` 도메인 구현체.
 */
export class CommonGroupStorage<DB> implements GroupDomain {
  private readonly ops: GroupDomainOps<DB>;

  constructor(ops: GroupDomainOps<DB>) {
    this.ops = ops;
  }

  private async readAttributesMany(
    ids: readonly string[],
    keys: readonly (keyof GroupChatFields)[],
  ): Promise<Map<string, CharacterAttributeRow[]>> {
    const map = new Map<string, CharacterAttributeRow[]>();
    if (ids.length === 0 || keys.length === 0) return map;
    const rows = await this.ops
      .pickTables(this.ops.db)
      .selectFrom("character.attributes")
      .select(["character_id", "key", "value"])
      .where("character_id", "in", ids)
      .where("key", "in", keys)
      .execute();
    for (const row of rows) {
      const entry = map.get(row.character_id) ?? [];
      entry.push(characterAttributeRowSchema.parse(row));
      map.set(row.character_id, entry);
    }
    return map;
  }

  private async readMembersMany(
    ids: readonly string[],
    needed: boolean,
  ): Promise<Map<string, Selectable<GroupMembersTable>[]>> {
    const map = new Map<string, Selectable<GroupMembersTable>[]>();
    if (!needed || ids.length === 0) return map;
    const rows = await this.ops
      .pickTables(this.ops.db)
      .selectFrom("character.group_members")
      .selectAll()
      .where("group_id", "in", ids)
      .orderBy("group_id", "asc")
      .orderBy("position", "asc")
      .execute();
    for (const row of rows) {
      const list = map.get(row.group_id) ?? [];
      list.push(row);
      map.set(row.group_id, list);
    }
    return map;
  }

  private async readRelationsMany(
    ids: readonly string[],
    keys: readonly GroupSharedRelationKey[],
  ): Promise<
    Map<string, Partial<Record<GroupSharedRelationKey, GroupRelationRow[]>>>
  > {
    const result = new Map<
      string,
      Partial<Record<GroupSharedRelationKey, GroupRelationRow[]>>
    >();
    if (ids.length === 0 || keys.length === 0) return result;
    const picked = this.ops.pickTables(this.ops.db);

    const loaded = await Promise.all(
      keys.map(async (key) => {
        const rows = await loadSharedRelationRows(
          picked,
          ids,
          CHARACTER_RELATIONS[key],
        );
        return [key, rows] as const;
      }),
    );
    for (const [key, rows] of loaded) {
      for (const row of rows) {
        const entry = result.get(row.character_id) ?? {};
        const list = entry[key] ?? [];
        list.push(row);
        entry[key] = list;
        result.set(row.character_id, entry);
      }
    }
    return result;
  }

  private async groupExists(
    id: string,
    trx: Transaction<DB>,
  ): Promise<boolean> {
    const existing = await this.ops
      .pickTrxTables(trx)
      .selectFrom("character.characters")
      .select("id")
      .where("id", "=", id)
      .where("kind", "=", "group")
      .executeTakeFirst();
    return Boolean(existing);
  }

  /**
   * Creates a lazy group chat handle without querying the database.
   * 데이터베이스 조회 없이 지연 그룹 채팅 핸들을 생성한다.
   */
  ref(id: string): GroupChat {
    return new GroupChat(
      id,
      (...keys) => this.read(id, ...keys),
      (patch) => this.update(id, patch),
    );
  }

  /**
   * Loads a group chat handle after verifying the row exists with `kind = 'group'`.
   * `kind = 'group'` 행의 존재를 확인한 뒤 그룹 채팅 핸들을 반환한다.
   */
  async load(id: string): Promise<GroupChat> {
    const startedAt = Date.now();
    this.ops.log.debug("group.load start", { id });
    const row = await this.ops
      .pickTables(this.ops.db)
      .selectFrom("character.characters")
      .select(["id", "kind"])
      .where("id", "=", id)
      .executeTakeFirst();
    if (row?.kind !== "group") {
      throw new Error(`Group chat not found: ${id}`);
    }
    this.ops.log.debug("group.load done", { id, ms: Date.now() - startedAt });
    return this.ref(id);
  }

  /**
   * Creates a new group chat row (`kind = 'group'`) and returns its handle.
   * 새 그룹 채팅 행(`kind = 'group'`)을 생성하고 핸들을 반환한다.
   */
  async create(name: string, initial?: GroupCreate | string): Promise<GroupChat> {
    const fields = typeof initial === "string" ? { chaId: initial } : initial;
    const id = fields?.chaId || this.ops.newId();
    await this.createMany([{ ...fields, name, chaId: id }]);
    return this.ref(id);
  }

  /** Creates records under a single revision. 단일 리비전에서 레코드를 일괄 생성한다. */
  async createMany(rows: CreateRows<"group">): Promise<void> {
    if (rows.length === 0) return;
    await this.ops.writeBatch("group:create", async (trx) => {
      await insertOrdered(
        this.ops.pickWriteTables(trx),
        "character.characters",
        rows,
        ({ chaId, ...fields }, position) =>
          this.ops.insertCharacterInTrx(trx, {
            id: chaId ?? this.ops.newId(),
            position,
            data: { ...fields, type: "group" },
          }),
      );
    });
  }

  /**
   * Reads only the requested fields of a group chat.
   * 그룹 채팅에서 요청된 필드만 읽는다.
   */
  async read<K extends keyof GroupChatFields>(
    id: string,
    ...keys: K[]
  ): Promise<Pick<GroupChatFields, K>> {
    const startedAt = Date.now();
    this.ops.log.debug("group.read start", { id, keys });
    validateGroupChatKeys(keys);
    const unique = [...new Set(keys)];
    const { columns, relationKeys, attributeKeys, needMembers } =
      planGroupKeys(unique);

    const row = (await this.ops
      .pickTables(this.ops.db)
      .selectFrom("character.characters")
      .select([...columns])
      .where("id", "=", id)
      .executeTakeFirst()) satisfies
      | Partial<Selectable<CharactersTable>>
      | undefined;

    if (row?.kind !== "group") {
      throw new Error(`Group chat not found: ${id}`);
    }

    const [attributesByGroup, relationsByGroup, membersByGroup] =
      await Promise.all([
        this.readAttributesMany([id], attributeKeys),
        this.readRelationsMany([id], relationKeys),
        this.readMembersMany([id], needMembers),
      ]);

    const values = decodeGroupReadRow(row, unique, {
      attributes: attributesByGroup.get(id) ?? [],
      relations: relationsByGroup.get(id) ?? {},
      members: membersByGroup.get(id) ?? [],
    });
    this.ops.log.debug("group.read done", { id, ms: Date.now() - startedAt });
    return values;
  }

  /**
   * Batch-reads requested fields for multiple group chats; missing and non-group IDs are omitted.
   * 여러 그룹 채팅의 요청된 필드를 일괄 조회하며, 없거나 그룹이 아닌 ID는 제외한다.
   */
  async readMany<K extends keyof GroupChatFields>(
    ids: readonly string[],
    keys: readonly K[],
  ): Promise<Array<Pick<GroupChatFields, K> & { chaId: string }>> {
    const startedAt = Date.now();
    const uniqueIds = [...new Set(ids.filter(Boolean))];
    if (uniqueIds.length === 0) return [];
    validateGroupChatKeys(keys);
    const uniqueKeys = [...new Set(keys)];
    const { columns, relationKeys, attributeKeys, needMembers } =
      planGroupKeys(uniqueKeys);

    const rows = await this.ops
      .pickTables(this.ops.db)
      .selectFrom("character.characters")
      .select([...columns])
      .where("id", "in", uniqueIds)
      .where("kind", "=", "group")
      .execute();

    if (rows.length === 0) return [];
    const foundIds = rows.map((r) => r.id);

    const [attributesByGroup, relationsByGroup, membersByGroup] =
      await Promise.all([
        this.readAttributesMany(foundIds, attributeKeys),
        this.readRelationsMany(foundIds, relationKeys),
        this.readMembersMany(foundIds, needMembers),
      ]);

    const items = rows.map((row) => {
      const groupId = row.id;
      return {
        ...decodeGroupReadRow(row, uniqueKeys, {
          attributes: attributesByGroup.get(groupId) ?? [],
          relations: relationsByGroup.get(groupId) ?? {},
          members: membersByGroup.get(groupId) ?? [],
        }),
        chaId: groupId,
      };
    });

    this.ops.log.debug("group.readMany done", {
      count: items.length,
      ms: Date.now() - startedAt,
    });
    return items;
  }

  private async applyMemberPatch(
    trx: Transaction<DB>,
    id: string,
    patch: GroupChatUpdate,
  ): Promise<void> {
    const picked = this.ops.pickTrxTables(trx);
    let nextChars = patch.characters;
    let nextTalks = patch.characterTalks;
    let nextActive = patch.characterActive;

    if (
      nextChars === undefined ||
      nextTalks === undefined ||
      nextActive === undefined
    ) {
      const existing = await picked
        .selectFrom("character.group_members")
        .selectAll()
        .where("group_id", "=", id)
        .orderBy("position", "asc")
        .execute();
      nextChars ??= existing.map((m) => m.character_id);
      nextTalks ??= existing.map((m) =>
        m.talk_weight === null ? 0 : m.talk_weight,
      );
      nextActive ??= existing.map((m) => m.active ?? true);
    }

    await picked
      .deleteFrom("character.group_members")
      .where("group_id", "=", id)
      .execute();

    const memberRows: Insertable<GroupMembersTable>[] = nextChars.map(
      (characterId, position) => ({
        group_id: id,
        position,
        character_id: characterId,
        talk_weight: nextTalks[position] ?? null,
        active: nextActive[position] ?? null,
      }),
    );
    if (memberRows.length > 0) {
      await this.ops.insertGroupMembers(trx, memberRows);
    }
  }

  private async deleteGroupRelationRows(
    trx: Transaction<DB>,
    id: string,
    relationKeys: readonly GroupSharedRelationKey[],
  ): Promise<void> {
    const picked = this.ops.pickTrxTables(trx);
    for (const key of relationKeys) {
      const rel = CHARACTER_RELATIONS[key];
      let deletion = picked
        .deleteFrom(rel.table)
        .where(sql.ref("character_id"), "=", id);
      if ("discriminator" in rel) {
        deletion = deletion.where(
          sql.ref(rel.discriminator[0]),
          "=",
          rel.discriminator[1],
        );
      }
      await deletion.execute();
    }
  }

  private async applyAttributePatches(
    trx: Transaction<DB>,
    id: string,
    attributesDelete: readonly string[],
    attributesUpsert: readonly GroupAttributeInsertRow[],
  ): Promise<void> {
    const picked = this.ops.pickTrxTables(trx);
    if (attributesDelete.length > 0) {
      await picked
        .deleteFrom("character.attributes")
        .where("character_id", "=", id)
        .where("key", "in", attributesDelete)
        .execute();
    }
    if (attributesUpsert.length > 0) {
      await picked
        .insertInto("character.attributes")
        .values([...attributesUpsert])
        .onConflict((oc) =>
          oc
            .columns(["character_id", "key"])
            .doUpdateSet((eb) => ({ value: eb.ref("excluded.value") }))
            .where((eb) =>
              eb(
                eb.ref("character.attributes.value"),
                this.ops.attributeDistinctOperator,
                eb.ref("excluded.value"),
              ),
            ),
        )
        .execute();
    }
  }

  /**
   * Atomically updates a group chat, merging partial member array patches into `character.group_members`.
   * 그룹 채팅을 원자적으로 부분 수정하며, 멤버 배열의 부분 패치를 `character.group_members`에 병합한다.
   */
  async update(id: string, patch: GroupChatUpdate): Promise<void> {
    const startedAt = Date.now();
    const patchKeys = typedKeys(patch);
    this.ops.log.debug("group.update start", { id, patchKeys });
    validateGroupChatUpdate(id, patch);
    if (patchKeys.length === 0) return;

    if (containsNul(patch)) {
      throw new Error("includes \\0.");
    }

    const { columnPatch, relationKeys, attributesUpsert, attributesDelete } =
      classifyGroupPatch(id, patch, patchKeys);
    const hasMemberPatch =
      "characters" in patch ||
      "characterTalks" in patch ||
      "characterActive" in patch;

    let relationPatch: CharacterUpdate = {};
    for (const key of relationKeys) {
      relationPatch = setPropertyValue(relationPatch, key, patch[key]);
    }

    await this.ops.db.transaction().execute(async (trx) => {
      if (!(await this.groupExists(id, trx))) {
        throw new Error(`Group chat not found: ${id}`);
      }

      await this.ops.beginRevision(trx, "group:update");
      await this.ops.updateCharacterColumns(trx, id, columnPatch);
      if (relationKeys.length > 0) {
        await this.deleteGroupRelationRows(trx, id, relationKeys);
        await this.ops.insertRelationRows(trx, id, relationKeys, relationPatch);
      }
      if (hasMemberPatch) {
        await this.applyMemberPatch(trx, id, patch);
      }
      await this.applyAttributePatches(
        trx,
        id,
        attributesDelete,
        attributesUpsert,
      );
    });

    this.ops.log.debug("group.update done", { id, ms: Date.now() - startedAt });
  }

  /**
   * Permanently deletes a group chat row and its cascading child records.
   * 그룹 채팅 행과 종속된 하위 레코드를 영구 삭제한다.
   *
   * @param id - Group chat ID to delete. 삭제할 그룹 채팅 ID.
   */
  async delete(id: string): Promise<void> {
    const startedAt = Date.now();
    this.ops.log.debug("group.delete start", { id });
    const revision = await this.ops.db.transaction().execute(async (trx) => {
      const nextRevision = await this.ops.beginRevision(trx, "group:delete");

      const result = await this.ops
        .pickTrxTables(trx)
        .deleteFrom("character.characters")
        .where("id", "=", id)
        .where("kind", "=", "group")
        .executeTakeFirst();

      if (result.numDeletedRows === 0n) {
        throw new Error(`Group chat not found: ${id}`);
      }
      return nextRevision;
    });
    this.ops.setCurrentRevision(revision);
    this.ops.log.debug("group.delete done", { id, ms: Date.now() - startedAt });
  }
}
