import { type Insertable, type Selectable, sql, type Transaction, type Updateable } from "kysely";
import {
  GroupChat,
  groupChatDefault,
  type GroupChatFields,
  type GroupChatUpdate,
  validateGroupChatKeys,
  validateGroupChatUpdate,
} from "../../../shared/protocol/domain/groupChat.ts";
import type { CharacterTables, CharactersTable, GroupMembersTable } from "../../../shared/protocol/tables/character.ts";
import type { JsonObject, JsonRecord, JsonValue } from "../../../shared/protocol/json.ts";
import { decodeJsonValue, encodeJsonValue } from "../jsonCodec.ts";
import {
  CHARACTER_RELATIONS,
  containsNul,
  rebuildCharacter,
} from "../relationalCodec.ts";
import { Relation } from "../patch/character/relation.ts";
import type { PostgresDatabase } from "../type.ts";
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

const GROUP_RELATION_KEYS = new Set<keyof GroupChatFields>([
  "alternateGreetings",
  "emotionImages",
  "customscript",
  "globalLore",
]);

const VALID_GROUP_VIEW_SCREENS = new Set(["single", "multiple", "none", "emp"]);

type GroupSharedRelationKey =
  | "alternateGreetings"
  | "emotionImages"
  | "customscript"
  | "globalLore";

function isGroupColumnKey(
  key: keyof GroupChatFields,
): key is keyof typeof GROUP_FIELD_COLUMNS {
  return Object.hasOwn(GROUP_FIELD_COLUMNS, key);
}

function isGroupRelationKey(
  key: keyof GroupChatFields,
): key is GroupSharedRelationKey {
  return GROUP_RELATION_KEYS.has(key);
}

function isGroupAttributeKey(key: keyof GroupChatFields): boolean {
  return (
    key !== "chaId" &&
    key !== "type" &&
    !isGroupColumnKey(key) &&
    !isGroupRelationKey(key) &&
    !GROUP_MEMBER_KEYS.has(key)
  );
}

/**
 * Projects requested group chat fields from a PostgreSQL row plus loaded
 * attributes, shared relations, and `character.group_members` rows.
 * PostgreSQL 행과 로드된 속성, 공용 관계, `character.group_members` 행에서
 * 요청된 그룹 채팅 필드를 투영합니다.
 *
 * @param row - Selected columns from `character.characters`. `character.characters`에서 조회한 컬럼입니다.
 * @param keys - Validated field keys to project. 투영할 검증된 필드 키 목록입니다.
 * @param attributes - Loaded `character.attributes` map. 로드된 `character.attributes` 맵입니다.
 * @param relations - Loaded shared relation rows keyed by field name. 필드 이름별 공용 관계 행 맵입니다.
 * @param members - Loaded `character.group_members` rows ordered by position. 위치순으로 정렬된 `character.group_members` 행입니다.
 * @returns Projected group chat fields. 투영된 그룹 채팅 필드입니다.
 */
function decodeGroupReadRow<K extends keyof GroupChatFields>(
  row: Partial<Selectable<CharactersTable>> & { id: string; kind: string },
  keys: readonly K[],
  attributes: JsonRecord,
  relations: Partial<Record<GroupSharedRelationKey, JsonObject[]>>,
  members: Selectable<GroupMembersTable>[],
): Pick<GroupChatFields, K> {
  const values: { [K in keyof GroupChatFields]?: unknown } = {};
  for (const key of keys) {
    let value: unknown = groupChatDefault(key);
    if (isGroupColumnKey(key)) {
      const column = GROUP_FIELD_COLUMNS[key];
      const raw = row[column];
      if (raw != null) {
        value = GROUP_BIGINT_COLUMNS.has(column) ? Number(raw) : raw;
      }
    } else if (key === "characters") {
      value = members.map((m) => m.character_id);
    } else if (key === "characterTalks") {
      value = members.map((m) =>
        m.talk_weight === null ? 0 : Number(m.talk_weight),
      );
    } else if (key === "characterActive") {
      value = members.map((m) => m.active ?? true);
    } else if (isGroupRelationKey(key)) {
      const rel = CHARACTER_RELATIONS[key];
      const rows = relations[key] ?? [];
      if (rows.length > 0) {
        const sorted = [...rows].sort(
          (a, b) => Number(a.position) - Number(b.position),
        );
        value = rebuildCharacter(row, { [rel.related]: sorted })[key];
      }
    } else if (isGroupAttributeKey(key) && Object.hasOwn(attributes, key)) {
      value = decodeJsonValue(attributes[key]);
    }

    if (
      key === "viewScreen" &&
      (typeof value !== "string" || !VALID_GROUP_VIEW_SCREENS.has(value))
    ) {
      value = "none";
    }
    if (key === "chaId") value = row.id;
    if (key === "type") value = "group";
    values[key] = value;
  }
  return values as Pick<GroupChatFields, K>;
}

/**
 * PostgreSQL `GroupStorage` implementation conforming to `ISqlStorage["group"]`.
 * `ISqlStorage["group"]` 계약을 구현하는 PostgreSQL `GroupStorage` 클래스입니다.
 */
export class GroupStorage implements ISqlStorageDomain<"group"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }

  /**
   * Batch loader of `character.attributes` grouped by `character_id`.
   * `character_id`별로 묶인 `character.attributes` 배치 로더입니다.
   */
  private async readAttributesMany(
    ids: readonly string[],
    keys: readonly (keyof GroupChatFields)[],
  ): Promise<Map<string, JsonRecord>> {
    const map = new Map<string, JsonRecord>();
    if (ids.length === 0 || keys.length === 0) return map;
    const rows = await this.ctx.db
      .selectFrom("character.attributes")
      .select(["character_id", "key", "value"])
      .where("character_id", "in", ids)
      .where("key", "in", keys)
      .execute();
    for (const row of rows) {
      const entry = map.get(row.character_id) ?? {};
      entry[row.key] = row.value;
      map.set(row.character_id, entry);
    }
    return map;
  }

  /**
   * Batch loader of `character.group_members` grouped by `group_id`.
   * `group_id`별로 묶인 `character.group_members` 배치 로더입니다.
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

  /**
   * Batch loader of shared character relation tables grouped by `character_id`.
   * `character_id`별로 묶인 공용 캐릭터 관계 테이블 배치 로더입니다.
   */
  private async readRelationsMany(
    ids: readonly string[],
    keys: readonly GroupSharedRelationKey[],
  ): Promise<
    Map<string, Partial<Record<GroupSharedRelationKey, JsonObject[]>>>
  > {
    const result = new Map<
      string,
      Partial<Record<GroupSharedRelationKey, JsonObject[]>>
    >();
    if (ids.length === 0 || keys.length === 0) return result;
    const loaded = await Promise.all(
      keys.map(async (key) => {
        const rel = CHARACTER_RELATIONS[key];
        let rows: Array<{ character_id: string } & JsonObject>;
        if (rel.table === "character.greetings") {
          rows = await this.ctx.db
            .selectFrom("character.greetings")
            .selectAll()
            .where("character_id", "in", ids)
            .where("greeting_type", "=", rel.discriminator[1])
            .orderBy("character_id", "asc")
            .orderBy("position", "asc")
            .execute();
        } else if (rel.table === "character.scripts") {
          rows = await this.ctx.db
            .selectFrom("character.scripts")
            .selectAll()
            .where("character_id", "in", ids)
            .where("script_kind", "=", rel.discriminator[1])
            .orderBy("character_id", "asc")
            .orderBy("position", "asc")
            .execute();
        } else if (rel.table === "character.emotions") {
          rows = await this.ctx.db
            .selectFrom("character.emotions")
            .selectAll()
            .where("character_id", "in", ids)
            .orderBy("character_id", "asc")
            .orderBy("position", "asc")
            .execute();
        } else {
          rows = await this.ctx.db
            .selectFrom("character.lore_entries")
            .selectAll()
            .where("character_id", "in", ids)
            .orderBy("character_id", "asc")
            .orderBy("position", "asc")
            .execute();
        }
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
   * Creates a lazy group chat handle without querying the database.
   * 데이터베이스를 조회하지 않고 지연 그룹 채팅 핸들을 생성합니다.
   */
  ref(id: string): GroupChat {
    return new GroupChat(
      id,
      (...keys) => this.read(id, ...keys),
      (patch) => this.update(id, patch),
    );
  }

  /**
   * Loads a group chat handle after verifying that the row exists with `kind = 'group'`.
   * `kind = 'group'` 행의 존재를 확인한 뒤 그룹 채팅 핸들을 반환합니다.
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
   * 새 그룹 채팅 행(`kind = 'group'`)을 생성하고 핸들을 반환합니다.
   */
  async create(name: string, chaId?: string): Promise<GroupChat> {
    const startedAt = Date.now();
    groupLog.debug("group.create start", { name, chaId: chaId ?? null });
    const query = this.ctx.db
      .selectFrom(
        sql<{ id: string; storage_revision: string }>`
          system.group_apply_create(
            ${JSON.stringify(encodeJsonValue(name))}::jsonb,
            ${JSON.stringify(encodeJsonValue(chaId ?? ""))}::jsonb
          )
        `.as("result"),
      )
      .selectAll()
      .compile();
    const { id } = (await this.ctx.db.executeQuery(query)).rows[0];
    groupLog.debug("group.create done", { id, ms: Date.now() - startedAt });
    return this.ref(id);
  }

  /**
   * Reads only the requested fields of a group chat.
   * 그룹 채팅에서 요청된 필드만 읽습니다.
   */
  async read<K extends keyof GroupChatFields>(
    id: string,
    ...keys: [K, ...K[]]
  ): Promise<Pick<GroupChatFields, K>> {
    const startedAt = Date.now();
    groupLog.debug("group.read start", { id, keys });
    const unique = validateGroupChatKeys(keys) as K[];
    const columns = new Set<keyof CharactersTable>(["id", "kind"]);
    const attributeKeys: (keyof GroupChatFields)[] = [];
    const relationKeys: GroupSharedRelationKey[] = [];
    let needMembers = false;

    for (const key of unique) {
      if (isGroupColumnKey(key)) columns.add(GROUP_FIELD_COLUMNS[key]);
      if (isGroupRelationKey(key)) relationKeys.push(key);
      if (GROUP_MEMBER_KEYS.has(key)) needMembers = true;
      if (isGroupAttributeKey(key)) attributeKeys.push(key);
    }

    const row = (await this.ctx.db
      .selectFrom("character.characters")
      .select([...columns])
      .where("id", "=", id)
      .executeTakeFirst()) as
      | (Partial<Selectable<CharactersTable>> & { id: string; kind: string })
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

    const values = decodeGroupReadRow(
      row,
      unique,
      attributesByGroup.get(id) ?? {},
      relationsByGroup.get(id) ?? {},
      membersByGroup.get(id) ?? [],
    );
    groupLog.debug("group.read done", { id, ms: Date.now() - startedAt });
    return values;
  }

  /**
   * Batch-reads requested fields for multiple group chats; missing and non-group IDs are omitted.
   * 여러 그룹 채팅의 요청된 필드를 일괄 조회하며, 없거나 그룹이 아닌 ID는 제외됩니다.
   */
  async readMany<K extends keyof GroupChatFields>(
    ids: readonly string[],
    keys: readonly K[],
  ): Promise<Array<Pick<GroupChatFields, K> & { chaId: string }>> {
    const startedAt = Date.now();
    const uniqueIds = [...new Set(ids.filter(Boolean))];
    if (uniqueIds.length === 0) return [];
    const uniqueKeys = validateGroupChatKeys(keys) as K[];
    const columns = new Set<keyof CharactersTable>(["id", "kind"]);
    const attributeKeys: (keyof GroupChatFields)[] = [];
    const relationKeys: GroupSharedRelationKey[] = [];
    let needMembers = false;

    for (const key of uniqueKeys) {
      if (isGroupColumnKey(key)) columns.add(GROUP_FIELD_COLUMNS[key]);
      if (isGroupRelationKey(key)) relationKeys.push(key);
      if (GROUP_MEMBER_KEYS.has(key)) needMembers = true;
      if (isGroupAttributeKey(key)) attributeKeys.push(key);
    }

    const rows = (await this.ctx.db
      .selectFrom("character.characters")
      .select([...columns])
      .where("id", "in", uniqueIds)
      .where("kind", "=", "group")
      .execute()) as Array<
      Partial<Selectable<CharactersTable>> & { id: string; kind: string }
    >;

    if (rows.length === 0) return [];
    const foundIds = rows.map((r) => r.id);

    const [attributesByGroup, relationsByGroup, membersByGroup] =
      await Promise.all([
        this.readAttributesMany(foundIds, attributeKeys),
        this.readRelationsMany(foundIds, relationKeys),
        this.readMembersMany(foundIds, needMembers),
      ]);

    const items = rows.map((row) => ({
      ...decodeGroupReadRow(
        row,
        uniqueKeys,
        attributesByGroup.get(row.id) ?? {},
        relationsByGroup.get(row.id) ?? {},
        membersByGroup.get(row.id) ?? [],
      ),
      chaId: row.id,
    }));

    groupLog.debug("group.readMany done", {
      count: items.length,
      ms: Date.now() - startedAt,
    });
    return items;
  }

  /**
   * Partially updates a group chat atomically, safely merging partial member array patches
   * into `character.group_members`.
   * 그룹 채팅을 원자적으로 부분 수정하며, 멤버 배열의 부분 패치도 `character.group_members`에
   * 안전하게 병합합니다.
   */
  async update(id: string, patch: GroupChatUpdate): Promise<void> {
    const startedAt = Date.now();
    const patchKeys = Object.keys(patch) as (keyof GroupChatFields)[];
    groupLog.debug("group.update start", { id, patchKeys });
    validateGroupChatUpdate(id, patch);
    if (patchKeys.length === 0) return;

    if (containsNul(patch)) {
      throw new Error("includes \\0.");
    }

    const columnPatch: Updateable<CharactersTable> = {};
    const relationKeys: GroupSharedRelationKey[] = [];
    const attributesUpsert: Insertable<CharacterTables["character.attributes"]>[] = [];
    const attributesDelete: string[] = [];
    const hasMemberPatch =
      "characters" in patch ||
      "characterTalks" in patch ||
      "characterActive" in patch;

    for (const key of patchKeys) {
      if (key === "chaId" || key === "type") continue;
      const value = patch[key];
      if (isGroupColumnKey(key)) {
        const col = GROUP_FIELD_COLUMNS[key];
        (columnPatch as Record<string, JsonValue>)[col] =
          (value === undefined ? null : value) as JsonValue;
      } else if (isGroupRelationKey(key)) {
        relationKeys.push(key);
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

    const encodedRelations = relationKeys.length
      ? Relation.fromPatch(
          id,
          Object.fromEntries(
            relationKeys.map((k) => [k, patch[k]]),
          ) as Parameters<typeof Relation.fromPatch>[1],
        )
      : {};

    await this.ctx.db.transaction().execute(async (trx) => {
      if (!(await this.groupExists(id, trx))) {
        throw new Error(`Group chat not found: ${id}`);
      }

      await beginRevision(trx, "group:update");

      await trx
        .updateTable("character.characters")
        .set({ ...columnPatch, updated_at: sql`now()` })
        .where("id", "=", id)
        .execute();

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

      if (hasMemberPatch) {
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
                  "is distinct from",
                  eb.ref("excluded.value"),
                ),
              ),
          )
          .execute();
      }
    });

    groupLog.debug("group.update done", { id, ms: Date.now() - startedAt });
  }
}
