import { type Insertable, type Selectable, sql, type Transaction, type Updateable } from "kysely";
import {
  GroupChat,
  groupChatDefault,
  type GroupChatFields,
  type GroupChatUpdate,
  validateGroupChatKeys,
  validateGroupChatUpdate,
} from "../../../shared/protocol/domain/groupChat.ts";
import type { CharacterUpdate } from "../../../shared/protocol/domain/character.ts";
import type { CharacterTables, CharactersTable, GroupMembersTable } from "../../../shared/protocol/tables/character.ts";
import type { AttributeRow } from "../../common/relationalRows.ts";
import { decodeJsonValue, encodeJsonValue } from "../../postgres/jsonCodec.ts";
import {
  CHARACTER_RELATIONS,
  containsNul,
  rebuildCharacter,
  type CharacterRelation,
} from "../codecs/relationalCodec.ts";
import { projectFields } from "../../common/fieldProjection.ts";
import { withProperty } from "../../common/fieldProjection.ts";
import { groupChatFieldsBase } from "../../common/projectionBases.ts";
import { Relation } from "../patch/character/relation.ts";
import type { Rows as CharacterRelationPatchRows } from "../patch/character/relation.ts";
import { randomUuid } from "../kysely/binaryEncoding.ts";
import { sqliteNow } from "../kysely/sqlHelpers.ts";
import type { PostgresDatabase } from "../kysely/type.ts";
import { typedKeys } from "../utils/keys.ts";
import { beginRevision } from "../utils/revision.ts";
import {
  insertBatched,
  type ISqlStorageDomain,
  namespaceLogger,
  type PostgresDomainContext,
} from "./shared.ts";

const groupLog = namespaceLogger("group");

const GROUP_FIELD_COLUMNS = {
  name: "name",
  image: "image",
  firstMessage: "first_message",
  creatorNotes: "creator_notes",
  nickname: "nickname",
  viewScreen: "view_screen",
  firstMsgIndex: "first_message_index",
  defaultVariables: "default_variables",
  backgroundHTML: "background_html",
  backgroundCSS: "background_css",
  lastInteraction: "last_interaction_time",
  trashTime: "trash_time",
} as const satisfies Partial<Record<keyof GroupChatFields, keyof CharactersTable>>;

const GROUP_BIGINT_COLUMNS = new Set<string>([
  "last_interaction_time",
  "trash_time",
]);

const GROUP_MEMBER_KEYS = new Set<keyof GroupChatFields>([
  "characters",
  "characterTalks",
  "characterActive",
]);

/** Keyed lookup over the group column schema constant. 그룹 컬럼 스키마 상수의 키 조회 맵. */
const GROUP_COLUMN_INDEX: { [key: string]: keyof CharactersTable } =
  GROUP_FIELD_COLUMNS;

/** Keyed lookup over the shared character relation constants. 공용 캐릭터 관계 상수의 키 조회 맵. */
const GROUP_RELATION_INDEX: { [key: string]: CharacterRelation } =
  CHARACTER_RELATIONS;

const VALID_GROUP_VIEW_SCREENS = new Set(["single", "multiple", "none", "emp"]);

type GroupSharedRelationKey =
  | "alternateGreetings"
  | "emotionImages"
  | "customscript"
  | "globalLore";

const GROUP_RELATION_KEYS: readonly GroupSharedRelationKey[] = [
  "alternateGreetings",
  "emotionImages",
  "customscript",
  "globalLore",
];
const GROUP_RELATION_KEY_SET = new Set<string>(GROUP_RELATION_KEYS);

/** One member of `CHARACTER_RELATIONS` for a shared group relation key. 공용 그룹 관계 키에 대한 `CHARACTER_RELATIONS` 멤버. */
type GroupRelationSpec =
  (typeof CHARACTER_RELATIONS)[GroupSharedRelationKey];

/** Table name of any shared group relation. 공용 그룹 관계 테이블 이름. */
type GroupRelationTable = GroupRelationSpec["table"];

/** Selected row of any shared group relation table. 공용 그룹 관계 테이블의 조회 행. */
type GroupRelationRow = Selectable<CharacterTables[GroupRelationTable]>;

function groupColumnOf(
  key: keyof GroupChatFields,
): keyof CharactersTable | undefined {
  return Object.hasOwn(GROUP_COLUMN_INDEX, key)
    ? GROUP_COLUMN_INDEX[key]
    : undefined;
}

function isGroupAttributeKey(key: keyof GroupChatFields): boolean {
  return (
    key !== "chaId" &&
    key !== "type" &&
    groupColumnOf(key) === undefined &&
    !GROUP_RELATION_KEY_SET.has(key) &&
    !GROUP_MEMBER_KEYS.has(key)
  );
}

function setPropertyValue<T extends object>(
  target: T,
  key: string,
  value: unknown,
): T {
  return { ...target, [key]: value };
}

function setNullableColumn(
  target: Updateable<CharactersTable>,
  column: keyof CharactersTable,
  value: unknown,
): Updateable<CharactersTable> {
  return { ...target, [column]: value === undefined ? null : value };
}

/** Row payload loaded for one group projection. 단일 그룹 투영을 위해 로드한 행 페이로드. */
type GroupReadLoad = {
  attributes: readonly AttributeRow[];
  relations: Partial<Record<GroupSharedRelationKey, GroupRelationRow[]>>;
  members: Selectable<GroupMembersTable>[];
};

/** Selected `character.characters` row projected by a group read. 그룹 읽기에서 투영할 `character.characters` 행. */
type GroupReadRow = Partial<Selectable<CharactersTable>>;

function memberProjection(
  key: keyof GroupChatFields,
  members: Selectable<GroupMembersTable>[],
): string[] | number[] | boolean[] {
  if (key === "characterTalks") {
    return members.map((m) =>
      m.talk_weight === null ? 0 : Number(m.talk_weight),
    );
  }
  if (key === "characterActive") {
    return members.map((m) => m.active ?? true);
  }
  return members.map((m) => m.character_id);
}

function relationProjection(
  row: GroupReadRow,
  relations: Partial<Record<GroupSharedRelationKey, GroupRelationRow[]>>,
  key: GroupSharedRelationKey,
): unknown {
  const rel = GROUP_RELATION_INDEX[key];
  const rows = relations[key] ?? [];
  if (rows.length === 0) return groupChatDefault(key);
  const sorted = [...rows].sort(
    (a, b) => Number(a.position) - Number(b.position),
  );
  return rebuildCharacter(row, { [rel.related]: sorted })[key];
}

function projectGroupKey(
  key: keyof GroupChatFields,
  row: GroupReadRow,
  loaded: GroupReadLoad,
): unknown {
  if (GROUP_MEMBER_KEYS.has(key)) {
    return memberProjection(key, loaded.members);
  }
  const column = groupColumnOf(key);
  if (column !== undefined) {
    const raw = row[column];
    if (raw != null) {
      return GROUP_BIGINT_COLUMNS.has(column) ? Number(raw) : raw;
    }
    return groupChatDefault(key);
  }
  const relationKey = GROUP_RELATION_KEYS.find((candidate) => candidate === key);
  if (relationKey !== undefined) {
    return relationProjection(row, loaded.relations, relationKey);
  }
  if (isGroupAttributeKey(key)) {
    const attribute = loaded.attributes.find((entry) => entry.key === key);
    if (attribute !== undefined) return decodeJsonValue(attribute.value);
  }
  return groupChatDefault(key);
}

/**
 * Projects requested group chat fields from a PostgreSQL row plus loaded
 * attributes, shared relations, and `character.group_members` rows.
 * PostgreSQL 행과 로드된 속성·공용 관계·`character.group_members` 행에서 요청된 그룹 채팅 필드를 투영한다.
 *
 * @param row - Selected columns from `character.characters`. `character.characters`에서 조회한 컬럼.
 * @param keys - Field keys to project. 투영할 필드 키 목록.
 * @param loaded - Loaded attributes, shared relations, and member rows. 로드된 속성·공용 관계·멤버 행.
 * @returns Projected group chat fields. 투영된 그룹 채팅 필드.
 */
function decodeGroupReadRow<K extends keyof GroupChatFields>(
  row: GroupReadRow,
  keys: readonly K[],
  loaded: GroupReadLoad,
): Pick<GroupChatFields, K> {
  let values = groupChatFieldsBase();
  for (const key of keys) {
    let value: unknown = projectGroupKey(key, row, loaded);
    if (
      key === "viewScreen" &&
      (typeof value !== "string" || !VALID_GROUP_VIEW_SCREENS.has(value))
    ) {
      value = "none";
    }
    if (key === "chaId") value = row.id;
    if (key === "type") value = "group";
    values = withProperty(values, String(key), value);
  }
  return projectFields(values, keys);
}

/**
 * PostgreSQL `ISqlStorage["group"]` implementation.
 * PostgreSQL `ISqlStorage["group"]` 구현체다.
 */
export class GroupStorage implements ISqlStorageDomain<"group"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }

  /**
   * Batch-loads `character.attributes` grouped by `character_id`.
   * `character.attributes`를 `character_id`별로 묶어 배치 로드한다.
   */
  private async readAttributesMany(
    ids: readonly string[],
    keys: readonly (keyof GroupChatFields)[],
  ): Promise<Map<string, AttributeRow[]>> {
    const map = new Map<string, AttributeRow[]>();
    if (ids.length === 0 || keys.length === 0) return map;
    const rows = await this.ctx.db
      .selectFrom("character.attributes")
      .select(["character_id", "key", "value"])
      .where("character_id", "in", ids)
      .where("key", "in", keys)
      .execute();
    for (const row of rows) {
      const entry = map.get(row.character_id) ?? [];
      entry.push({ key: row.key, value: row.value });
      map.set(row.character_id, entry);
    }
    return map;
  }

  /**
   * Batch-loads `character.group_members` grouped by `group_id`.
   * `character.group_members`를 `group_id`별로 묶어 배치 로드한다.
   */
  private async readMembersMany(
    ids: readonly string[],
    needed: boolean,
  ): Promise<Map<string, Selectable<GroupMembersTable>[]>> {
    const map = new Map<string, Selectable<GroupMembersTable>[]>();
    if (!needed || ids.length === 0) return map;
    const rows = await this.ctx.db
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

  private async loadSharedRelationRows(
    ids: readonly string[],
    rel: GroupRelationSpec,
  ): Promise<GroupRelationRow[]> {
    if (rel.table === "character.greetings") {
      return this.ctx.db
        .selectFrom("character.greetings")
        .selectAll()
        .where("character_id", "in", ids)
        .where("greeting_type", "=", rel.discriminator[1])
        .orderBy("character_id", "asc")
        .orderBy("position", "asc")
        .execute();
    }
    if (rel.table === "character.scripts") {
      return this.ctx.db
        .selectFrom("character.scripts")
        .selectAll()
        .where("character_id", "in", ids)
        .where("script_kind", "=", rel.discriminator[1])
        .orderBy("character_id", "asc")
        .orderBy("position", "asc")
        .execute();
    }
    if (rel.table === "character.emotions") {
      return this.ctx.db
        .selectFrom("character.emotions")
        .selectAll()
        .where("character_id", "in", ids)
        .orderBy("character_id", "asc")
        .orderBy("position", "asc")
        .execute();
    }
    return this.ctx.db
      .selectFrom("character.lore_entries")
      .selectAll()
      .where("character_id", "in", ids)
      .orderBy("character_id", "asc")
      .orderBy("position", "asc")
      .execute();
  }

  /**
   * Batch-loads shared character relation tables grouped by `character_id`.
   * 공용 캐릭터 관계 테이블을 `character_id`별로 묶어 배치 로드한다.
   */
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

    const loaded = await Promise.all(
      keys.map(async (key) => {
        const rows = await this.loadSharedRelationRows(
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
    trx: Transaction<PostgresDatabase>,
  ): Promise<boolean> {
    const existing = await trx
      .selectFrom("character.characters")
      .select("id")
      .where("id", "=", id)
      .where("kind", "=", "group")
      .executeTakeFirst();
    return Boolean(existing);
  }

  /**
   * Splits read keys into column, member, and attribute projections.
   * 읽기 키를 컬럼·멤버·속성 투영으로 나눈다.
   */
  private planGroupKeys(
    unique: readonly (keyof GroupChatFields)[],
  ): {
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
    const relationKeys = GROUP_RELATION_KEYS.filter((key) =>
      uniqueSet.has(key),
    );
    return { columns, relationKeys, attributeKeys, needMembers };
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
    groupLog.debug("group.load start", { id });
    const row = await this.ctx.db
      .selectFrom("character.characters")
      .select(["id", "kind"])
      .where("id", "=", id)
      .executeTakeFirst();
    if (row?.kind !== "group") {
      throw new Error(`Group chat not found: ${id}`);
    }
    groupLog.debug("group.load done", { id, ms: Date.now() - startedAt });
    return this.ref(id);
  }

  /**
   * Creates a new group chat row (`kind = 'group'`) and returns its handle.
   * 새 그룹 채팅 행(`kind = 'group'`)을 생성하고 핸들을 반환한다.
   */
  async create(name: string, chaId?: string): Promise<GroupChat> {
    const startedAt = Date.now();
    groupLog.debug("group.create start", { name, chaId: chaId ?? null });
    const { id, revision } = await this.ctx.db
      .transaction()
      .execute(async (trx) => {
        const nextRevision = await beginRevision(trx, "group:create");
        const maxRow = await trx
          .selectFrom("character.characters")
          .select((eb) =>
            eb.fn.coalesce(eb.fn.max<number>("position"), eb.lit(-1)).as("max"),
          )
          .executeTakeFirstOrThrow();
        const nextPosition = Number(maxRow.max) + 1;
        const nextId = chaId && chaId.length > 0 ? chaId : randomUuid();
        await trx
          .insertInto("character.characters")
          .values({
            id: nextId,
            position: nextPosition,
            kind: "group",
            name,
          })
          .execute();
        return { id: nextId, revision: nextRevision };
      });
    this.ctx.setCurrentRevision(revision);
    groupLog.debug("group.create done", { id, ms: Date.now() - startedAt });
    return this.ref(id);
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
    groupLog.debug("group.read start", { id, keys });
    validateGroupChatKeys(keys);
    const unique = [...new Set(keys)];
    const { columns, relationKeys, attributeKeys, needMembers } =
      this.planGroupKeys(unique);

    const row = (await this.ctx.db
      .selectFrom("character.characters")
      .select([...columns])
      .where("id", "=", id)
      .executeTakeFirst()) satisfies Partial<Selectable<CharactersTable>> | undefined;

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
    groupLog.debug("group.read done", { id, ms: Date.now() - startedAt });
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
      this.planGroupKeys(uniqueKeys);

    const rows = await this.ctx.db
      .selectFrom("character.characters")
      .select([...columns])
      .where("id", "in", uniqueIds)
      .where("kind", "=", "group")
      .execute();

    if (rows.length === 0) return [];
    const foundIds = rows.map((r) => String(r.id));

    const [attributesByGroup, relationsByGroup, membersByGroup] =
      await Promise.all([
        this.readAttributesMany(foundIds, attributeKeys),
        this.readRelationsMany(foundIds, relationKeys),
        this.readMembersMany(foundIds, needMembers),
      ]);

    const items = rows.map((row) => {
      const groupId = String(row.id);
      return {
        ...decodeGroupReadRow(row, uniqueKeys, {
          attributes: attributesByGroup.get(groupId) ?? [],
          relations: relationsByGroup.get(groupId) ?? {},
          members: membersByGroup.get(groupId) ?? [],
        }),
        chaId: groupId,
      };
    });

    groupLog.debug("group.readMany done", {
      count: items.length,
      ms: Date.now() - startedAt,
    });
    return items;
  }

  private async applyGroupRelationPatches(
    trx: Transaction<PostgresDatabase>,
    id: string,
    relationKeys: readonly GroupSharedRelationKey[],
    encodedRelations: CharacterRelationPatchRows,
  ): Promise<void> {
    for (const key of relationKeys) {
      const rel = CHARACTER_RELATIONS[key];
      let deletion = trx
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
      const rows = encodedRelations[key];
      if (rows?.length) {
        await insertBatched(trx, rel.table, rows);
      }
    }
  }

  private async applyMemberPatch(
    trx: Transaction<PostgresDatabase>,
    id: string,
    patch: GroupChatUpdate,
  ): Promise<void> {
    let nextChars = patch.characters;
    let nextTalks = patch.characterTalks;
    let nextActive = patch.characterActive;

    if (
      nextChars === undefined ||
      nextTalks === undefined ||
      nextActive === undefined
    ) {
      const existing = await trx
        .selectFrom("character.group_members")
        .selectAll()
        .where("group_id", "=", id)
        .orderBy("position", "asc")
        .execute();
      nextChars ??= existing.map((m) => m.character_id);
      nextTalks ??= existing.map((m) =>
        m.talk_weight === null ? 0 : Number(m.talk_weight),
      );
      nextActive ??= existing.map((m) => m.active ?? true);
    }

    await trx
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
      await insertBatched(trx, "character.group_members", memberRows);
    }
  }

  private async applyAttributePatches(
    trx: Transaction<PostgresDatabase>,
    id: string,
    attributesDelete: readonly string[],
    attributesUpsert: Insertable<CharacterTables["character.attributes"]>[],
  ): Promise<void> {
    if (attributesDelete.length > 0) {
      await trx
        .deleteFrom("character.attributes")
        .where("character_id", "=", id)
        .where("key", "in", attributesDelete)
        .execute();
    }

    if (attributesUpsert.length > 0) {
      await trx
        .insertInto("character.attributes")
        .values(attributesUpsert)
        .onConflict((oc) =>
          oc
            .columns(["character_id", "key"])
            .doUpdateSet((eb) => ({ value: eb.ref("excluded.value") }))
            .where((eb) =>
              eb(
                eb.ref("character.attributes.value"),
                "is not",
                eb.ref("excluded.value"),
              ),
            ),
        )
        .execute();
    }
  }

  /**
   * Classifies a group patch into column, relation, and attribute deltas.
   * 그룹 패치를 컬럼·관계·속성 변경분으로 분류한다.
   */
  private classifyGroupPatch(
    id: string,
    patch: GroupChatUpdate,
    patchKeys: readonly (keyof GroupChatFields)[],
  ): {
    columnPatch: Updateable<CharactersTable>;
    relationKeys: GroupSharedRelationKey[];
    attributesUpsert: Insertable<CharacterTables["character.attributes"]>[];
    attributesDelete: string[];
  } {
    let columnPatch: Updateable<CharactersTable> = {};
    const patchKeySet = new Set<string>(patchKeys);
    const relationKeys = GROUP_RELATION_KEYS.filter((key) =>
      patchKeySet.has(key),
    );
    const attributesUpsert: Insertable<CharacterTables["character.attributes"]>[] = [];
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

  /**
   * Atomically updates a group chat, merging partial member array patches into `character.group_members`.
   * 그룹 채팅을 원자적으로 부분 수정하며, 멤버 배열의 부분 패치를 `character.group_members`에 병합한다.
   */
  async update(id: string, patch: GroupChatUpdate): Promise<void> {
    const startedAt = Date.now();
    const patchKeys = typedKeys(patch);
    groupLog.debug("group.update start", { id, patchKeys });
    validateGroupChatUpdate(id, patch);
    if (patchKeys.length === 0) return;

    if (containsNul(patch)) {
      throw new Error("includes \\0.");
    }

    const { columnPatch, relationKeys, attributesUpsert, attributesDelete } =
      this.classifyGroupPatch(id, patch, patchKeys);
    const hasMemberPatch =
      "characters" in patch ||
      "characterTalks" in patch ||
      "characterActive" in patch;

    let relationPatch: CharacterUpdate = {};
    for (const key of relationKeys) {
      relationPatch = setPropertyValue(relationPatch, key, patch[key]);
    }
    const encodedRelations: CharacterRelationPatchRows = relationKeys.length
      ? Relation.fromPatch(id, relationPatch)
      : {};

    await this.ctx.db.transaction().execute(async (trx) => {
      if (!(await this.groupExists(id, trx))) {
        throw new Error(`Group chat not found: ${id}`);
      }

      await beginRevision(trx, "group:update");

      await trx
        .updateTable("character.characters")
        .set({ ...columnPatch, updated_at: sqliteNow() })
        .where("id", "=", id)
        .execute();

      await this.applyGroupRelationPatches(
        trx,
        id,
        relationKeys,
        encodedRelations,
      );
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

    groupLog.debug("group.update done", { id, ms: Date.now() - startedAt });
  }

  /**
   * Permanently deletes a group chat row and its cascading child records.
   * 그룹 채팅 행과 종속된 하위 레코드를 영구 삭제한다.
   *
   * @param id - Group chat ID to delete. 삭제할 그룹 채팅 ID.
   */
  async delete(id: string): Promise<void> {
    const startedAt = Date.now();
    groupLog.debug("group.delete start", { id });
    const revision = await this.ctx.db.transaction().execute(async (trx) => {
      const nextRevision = await beginRevision(trx, "group:delete");

      const result = await trx
        .deleteFrom("character.characters")
        .where("id", "=", id)
        .where("kind", "=", "group")
        .executeTakeFirst();

      if (result.numDeletedRows === 0n) {
        throw new Error(`Group chat not found: ${id}`);
      }
      return nextRevision;
    });
    this.ctx.setCurrentRevision(revision);
    groupLog.debug("group.delete done", { id, ms: Date.now() - startedAt });
  }
}