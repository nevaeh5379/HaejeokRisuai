import { sql, type Selectable, type Transaction } from "kysely";
import {
  Character,
  validateCharacterKeys,
  validateCharacterUpdate,
  type CharacterFields,
  type CharacterUpdate,
} from "../../../shared/protocol/domain/character.ts";
import type { NodePostgresCharacterSearchResult } from "../../../shared/protocol/databaseApi.ts";
import type {
  SqlCharacterListItem,
} from "../../../shared/storage/src/sqlStorage.ts";
import type { CharacterTables, CharactersTable } from "../../../shared/protocol/tables/character.ts";
import type { AttributeRow } from "../../common/relationalRows.ts";
import {
  CHARACTER_FIELD_COLUMNS,
  CHARACTER_RELATIONS,
  containsNul,
  decodeCharacterReadRow,
  isCharacterAttributeKey,
} from "../codecs/relationalCodec.ts";
import { randomUuid } from "../kysely/binaryEncoding.ts";
import { sqliteIlike, sqliteNow } from "../kysely/sqlHelpers.ts";
import type { PostgresDatabase } from "../kysely/type.ts";
import { characterPatch } from "../patch/character/index.ts";
import type { Rows as CharacterAttributePatchRows } from "../patch/character/attributes.ts";
import type { Rows as CharacterRelationPatchRows } from "../patch/character/relation.ts";
import * as characterUtils from "../utils/character.ts";
import { typedKeys } from "../utils/keys.ts";
import { beginRevision } from "../utils/revision.ts";
import { type ISqlStorageDomain,
  insertBatched,
  namespaceLogger,
  type PostgresDomainContext,
} from "./shared.ts";

const characterLog = namespaceLogger("character");

/** Keyed lookup over the character column schema constant. 캐릭터 컬럼 스키마 상수의 키 조회 맵. */
const FIELD_COLUMN_INDEX: { [key: string]: keyof CharactersTable } =
  CHARACTER_FIELD_COLUMNS;

/** Relation keys of the schema constant, in declaration order. 선언 순서의 스키마 상수 관계 키. */
const RELATION_KEYS = typedKeys(CHARACTER_RELATIONS);

/** One member of the `CHARACTER_RELATIONS` schema constant. `CHARACTER_RELATIONS` 스키마 상수의 단일 멤버. */
type CharacterRelationSpec =
  (typeof CHARACTER_RELATIONS)[keyof typeof CHARACTER_RELATIONS];

/** Table name of any character relation. 캐릭터 관계 테이블 이름. */
type CharacterRelationTable =
  (typeof CHARACTER_RELATIONS)[keyof typeof CHARACTER_RELATIONS]["table"];

/** Selected row of any character relation table. 캐릭터 관계 테이블의 조회 행. */
type CharacterRelationRow = Selectable<CharacterTables[CharacterRelationTable]>;

/**
 * Converts loaded attribute rows into the key/value record expected by the character read decoder.
 * 로드된 속성 행을 캐릭터 읽기 디코더가 기대하는 키/값 레코드로 변환한다.
 *
 * @param rows - Attribute rows loaded for one character. 한 캐릭터에 대해 로드된 속성 행.
 * @returns Attribute key/value record for decoding. 디코딩용 속성 키/값 레코드.
 */
function attributeRecordOf(rows: readonly AttributeRow[] | undefined): object {
  const entries = (rows ?? []).map(
    (row): [string, AttributeRow["value"]] => [row.key, row.value],
  );
  return Object.fromEntries(entries);
}

/** Column, relation, and attribute keys requested by one read projection. 단일 읽기 투영이 요청한 컬럼·관계·속성 키. */
type CharacterKeyPlan = {
  columns: Set<keyof CharactersTable>;
  relationKeys: (keyof typeof CHARACTER_RELATIONS)[];
  attributeKeys: (keyof CharacterFields)[];
};

function planCharacterKeys(
  keys: readonly (keyof CharacterFields)[],
): CharacterKeyPlan {
  const columns = new Set<keyof CharactersTable>(["id", "kind"]);
  const unique = new Set<string>(keys);
  const relationKeys = RELATION_KEYS.filter((key) => unique.has(key));
  const attributeKeys = keys.filter((key) => isCharacterAttributeKey(key));
  for (const key of keys) {
    if (Object.hasOwn(FIELD_COLUMN_INDEX, key)) {
      columns.add(FIELD_COLUMN_INDEX[key]);
    }
  }
  return { columns, relationKeys, attributeKeys };
}

/**
 * PostgreSQL `ISqlStorage["character"]` implementation.
 * PostgreSQL `ISqlStorage["character"]` 구현체다.
 */

export class CharacterStorage implements ISqlStorageDomain<"character"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }

  /**
   * Batch-loads character attributes grouped by `character_id`.
   * 캐릭터 속성을 `character_id`별로 묶어 배치 로드한다.
   *
   * @param ids - Character IDs to load. 조회할 캐릭터 ID 목록.
   * @param keys - Attribute keys to select. 조회할 속성 키 목록.
   * @returns Map of character ID to key/value attribute object. 캐릭터 ID별 속성 키/값 맵.
   */
  private async readCharacterAttributesMany(
    ids: readonly string[],
    keys: readonly (keyof CharacterFields)[],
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

  private async loadRelationRows(
    ids: readonly string[],
    relation: CharacterRelationSpec,
  ): Promise<CharacterRelationRow[]> {
    switch (relation.table) {
      case "character.greetings":
        return this.ctx.db
          .selectFrom("character.greetings")
          .selectAll()
          .where("character_id", "in", ids)
          .where("greeting_type", "=", relation.discriminator[1])
          .orderBy("character_id", "asc")
          .orderBy("position", "asc")
          .execute();
      case "character.scripts":
        return this.ctx.db
          .selectFrom("character.scripts")
          .selectAll()
          .where("character_id", "in", ids)
          .where("script_kind", "=", relation.discriminator[1])
          .orderBy("character_id", "asc")
          .orderBy("position", "asc")
          .execute();
      case "character.assets":
        return this.ctx.db
          .selectFrom("character.assets")
          .selectAll()
          .where("character_id", "in", ids)
          .where("asset_source", "=", relation.discriminator[1])
          .orderBy("character_id", "asc")
          .orderBy("position", "asc")
          .execute();
      default:
        return this.ctx.db
          .selectFrom(relation.table)
          .selectAll()
          .where("character_id", "in", ids)
          .orderBy("character_id", "asc")
          .orderBy("position", "asc")
          .execute();
    }
  }

  /**
   * Batch-loads requested character relation tables grouped by `character_id`.
   * 요청된 캐릭터 관계 테이블을 `character_id`별로 묶어 배치 조회한다.
   *
   * @param ids - Character IDs to load. 조회할 캐릭터 ID 목록.
   * @param keys - Relation field keys to load. 조회할 관계 필드 키 목록.
   * @returns Map of character ID to relation rows keyed by field name. 캐릭터 ID별 관계 행 맵.
   */
  private async readCharacterRelationsMany(
    ids: readonly string[],
    keys: readonly (keyof typeof CHARACTER_RELATIONS)[],
  ): Promise<
    Map<
      string,
      Partial<Record<keyof typeof CHARACTER_RELATIONS, CharacterRelationRow[]>>
    >
  > {
    const result = new Map<
      string,
      Partial<Record<keyof typeof CHARACTER_RELATIONS, CharacterRelationRow[]>>
    >();
    if (ids.length === 0 || keys.length === 0) return result;

    const entries = await Promise.all(
      keys.map(async (key) => {
        const rows = await this.loadRelationRows(ids, CHARACTER_RELATIONS[key]);
        return [key, rows] as const;
      }),
    );

    for (const [key, rows] of entries) {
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

  /**
   * Checks whether a character row exists, locking the row inside a transaction.
   * 캐릭터 행 존재 여부를 확인하며, 트랜잭션 내부에서는 행을 잠근다.
   *
   * @param id - Character ID to check. 확인할 캐릭터 ID.
   * @param trx - Optional active transaction. 선택적 활성 트랜잭션.
   * @returns `true` if the character exists. 캐릭터 존재 여부.
   */
  private async characterExists(
    id: string,
    trx?: Transaction<PostgresDatabase>,
  ): Promise<boolean> {
    const startedAt = Date.now();
    characterLog.debug("character.exists start", { id });
    const query = (trx ?? this.ctx.db)
      .selectFrom("character.characters")
      .select("id")
      .where("id", "=", id)
      .where("kind", "=", "character");

    const exists = (await query.executeTakeFirst()) !== undefined;
    characterLog.debug("character.exists done", {
      id,
      exists,
      ms: Date.now() - startedAt,
    });
    return exists;
  }


  /**
   * Returns the number of stored character and group rows without hydrating documents.
   * 문서를 로드하지 않고 저장된 캐릭터 및 그룹 행 수를 반환한다.
   */
  async count(): Promise<number> {
    const startedAt = Date.now();
    characterLog.debug("character.count start");
    const result = await this.ctx.db
      .selectFrom("character.characters")
      .select((eb) => eb.fn.countAll<string>().as("count"))
      .executeTakeFirstOrThrow();
    const count = Number(result.count);
    characterLog.debug("character.count done", {
      count,
      ms: Date.now() - startedAt,
    });
    return count;
  }

  /**
   * Lists a bounded range ordered by position then ID without chats or detailed fields.
   * 채팅이나 상세 필드 없이 위치·ID 순으로 정렬된 범위를 조회한다.
   */
  async list(options: {
      offset: number;
      limit: number;
    }): Promise<SqlCharacterListItem[]> {
    const startedAt = Date.now();
    characterLog.debug("character.list start", {
      offset: options.offset,
      limit: options.limit,
    });
    const { offset, limit } = characterUtils.validateListPagination(options);
    if (limit === 0) {
      characterLog.debug("character.list done", {
        count: 0,
        ms: Date.now() - startedAt,
      });
      return [];
    }

    const rows = await this.ctx.db
      .selectFrom("character.characters as c")
      .select([
        "c.id",
        "c.position",
        "c.name",
        "c.image",
        "c.kind",
        "c.trash_time",
        "c.last_interaction_time",
      ])
      .orderBy("c.position", "asc")
      .orderBy("c.id", "asc")
      .offset(offset)
      .limit(limit)
      .execute();

    const items = rows.map((row) => {
      return {
        chaId: row.id,
        position: row.position,
        name: row.name,
        image: row.image,
        type: row.kind,
        // Normalize bigint timestamp strings to numbers.
        // bigint 타임스탬프 문자열을 숫자로 정규화한다.
        trashTime: row.trash_time === null ? null : Number(row.trash_time),
        lastInteraction:
          row.last_interaction_time === null
            ? null
            : Number(row.last_interaction_time),
      };
    });
    characterLog.debug("character.list done", {
      count: items.length,
      ms: Date.now() - startedAt,
    });
    return items;
  }

  /**
   * Searches characters by tag.
   * 태그로 캐릭터를 검색한다.
   */
  async searchByTag(
      tag: string,
      limit?: number,
    ): Promise<NodePostgresCharacterSearchResult[]> {
    const startedAt = Date.now();
    characterLog.debug("character.searchByTag start", {
      tagLength: tag.length,
      limit: limit ?? null,
    });
    const normalized = characterUtils.normalizeSearchQuery(tag, "tag");
    const maxRows = characterUtils.normalizeSearchLimit(limit);
    if (normalized.includes("\0")) return [];

    const pattern = `%${characterUtils.escapeLikePattern(normalized)}%`;
    const rows = await this.ctx.db
      .selectFrom("character.characters as c")
      .select(["c.id", "c.name", "c.image", "c.kind"])
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom("character.tags as t")
            .select(sql.lit(1).as("one"))
            .whereRef("t.character_id", "=", "c.id")
            .where(sqliteIlike(sql.ref("t.tag"), pattern)),
        ),
      )
      .orderBy("c.name", "asc")
      .orderBy("c.id", "asc")
      .limit(maxRows)
      .execute();

    const results = rows.map((row) => {
      return {
        id: row.id,
        name: row.name,
        image: row.image,
        kind: row.kind,
      };
    });
    characterLog.debug("character.searchByTag done", {
      count: results.length,
      ms: Date.now() - startedAt,
    });
    return results;
  }

  /**
   * Searches characters by name.
   * 이름으로 캐릭터를 검색한다.
   */
  async searchByName(
      name: string,
      limit?: number,
    ): Promise<NodePostgresCharacterSearchResult[]> {
    const startedAt = Date.now();
    characterLog.debug("character.searchByName start", {
      nameLength: name.length,
      limit: limit ?? null,
    });
    const normalized = characterUtils.normalizeSearchQuery(name, "name");
    const maxRows = characterUtils.normalizeSearchLimit(limit);
    if (normalized.includes("\0")) return [];

    const pattern = `%${characterUtils.escapeLikePattern(normalized)}%`;
    const rows = await this.ctx.db
      .selectFrom("character.characters as c")
      .select(["c.id", "c.name", "c.image", "c.kind"])
      .where(sqliteIlike(sql.ref("c.name"), pattern))
      .orderBy("c.name", "asc")
      .orderBy("c.id", "asc")
      .limit(maxRows)
      .execute();

    const results = rows.map((row) => {
      return {
        id: row.id,
        name: row.name,
        image: row.image,
        kind: row.kind,
      };
    });
    characterLog.debug("character.searchByName done", {
      count: results.length,
      ms: Date.now() - startedAt,
    });
    return results;
  }

  ref(id: string): Character {
    return new Character(
      id,
      (...keys) => this.read(id, ...keys),
      (patch) => this.update(id, patch),
    );
  }
  async load(id: string): Promise<Character> {
    const startedAt = Date.now();
    characterLog.debug("character.load start", { id });
    const query = this.ctx.db
      .selectFrom("character.characters")
      .select(["id", "kind"])
      .where("id", "=", id)
      .compile();

    if ((await this.ctx.db.executeQuery(query)).rows[0]?.kind !== "character") {
      throw new Error(`Character not found: ${id}`);
    }
    characterLog.debug("character.load done", {
      id,
      ms: Date.now() - startedAt,
    });
    return this.ref(id);
  }
  async create(name: string, chaId?: string): Promise<Character> {
    const startedAt = Date.now();
    characterLog.debug("character.create start", {
      name,
      chaId: chaId ?? null,
    });
    const { id, revision } = await this.ctx.db
      .transaction()
      .execute(async (trx) => {
        const nextRevision = await beginRevision(trx, "character:create");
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
            kind: "character",
            name,
          })
          .execute();
        return { id: nextId, revision: nextRevision };
      });
    this.ctx.setCurrentRevision(revision);
    characterLog.debug("character.create done", {
      id,
      ms: Date.now() - startedAt,
    });
    return this.ref(id);
  }
  async read<K extends keyof CharacterFields>(
      id: string,
      ...keys: K[]
    ): Promise<Pick<CharacterFields, K>> {
    const startedAt = Date.now();
    characterLog.debug("character.read start", { id, keys });
    validateCharacterKeys(keys);
    const unique = [...new Set(keys)];
    const { columns, relationKeys, attributeKeys } = planCharacterKeys(unique);
    const row = (await this.ctx.db
      .selectFrom("character.characters")
      .select([...columns])
      .where("id", "=", id)
      .executeTakeFirst()) satisfies
      Partial<Selectable<CharactersTable>> | undefined;
    if (row?.kind !== "character") {
      throw new Error(`Character not found: ${id}`);
    }

    const [attributesByChar, relationsByChar] = await Promise.all([
      this.readCharacterAttributesMany([id], attributeKeys),
      this.readCharacterRelationsMany([id], relationKeys),
    ]);
    const values = decodeCharacterReadRow(
      {
        ...row,
        ...relationsByChar.get(id),
        id,
        kind: "character",
        __attributes: attributeRecordOf(attributesByChar.get(id)),
        __revision: 0,
      },
      unique,
    );
    characterLog.debug("character.read done", {
      id,
      ms: Date.now() - startedAt,
    });
    return structuredClone(values);
  }
  async readMany<K extends keyof CharacterFields>(
      ids: readonly string[],
      keys: readonly K[],
    ): Promise<Array<Pick<CharacterFields, K> & { chaId: string }>> {
    const startedAt = Date.now();
    characterLog.debug("character.readMany start", {
      count: ids.length,
      keys,
    });
    validateCharacterKeys(keys);
    const unique = [...new Set(keys)];
    const uniqueIds = [...new Set(ids.filter(Boolean))];
    if (uniqueIds.length === 0) {
      characterLog.debug("character.readMany done", {
        count: 0,
        ms: Date.now() - startedAt,
      });
      return [];
    }

    const { columns, relationKeys, attributeKeys } = planCharacterKeys(unique);

    const rows = await this.ctx.db
      .selectFrom("character.characters")
      .select([...columns])
      .where("id", "in", uniqueIds)
      .where("kind", "=", "character")
      .execute();
    if (rows.length === 0) {
      characterLog.debug("character.readMany done", {
        count: 0,
        ms: Date.now() - startedAt,
      });
      return [];
    }

    const foundIds = rows.map((row) => String(row.id));
    const [attributesByChar, relationsByChar] = await Promise.all([
      this.readCharacterAttributesMany(foundIds, attributeKeys),
      this.readCharacterRelationsMany(foundIds, relationKeys),
    ]);
    const items = rows.map((row) => {
      const chaId = String(row.id);
      const values = decodeCharacterReadRow(
        {
          ...row,
          ...relationsByChar.get(chaId),
          id: chaId,
          kind: "character",
          __attributes: attributeRecordOf(attributesByChar.get(chaId)),
          __revision: 0,
        },
        unique,
      );
      return structuredClone({ ...values, chaId });
    });
    characterLog.debug("character.readMany done", {
      count: items.length,
      ms: Date.now() - startedAt,
    });
    return items;
  }
  private async deleteEncodedRelations(
    trx: Transaction<PostgresDatabase>,
    id: string,
    relations: CharacterRelationPatchRows,
  ): Promise<void> {
    for (const key of typedKeys(relations)) {
      const relation = CHARACTER_RELATIONS[key];
      let deletion = trx
        .deleteFrom(relation.table)
        .where(sql.ref("character_id"), "=", id);
      if ("discriminator" in relation) {
        deletion = deletion.where(
          sql.ref(relation.discriminator[0]),
          "=",
          relation.discriminator[1],
        );
      }
      await deletion.execute();
    }
  }

  private async nextAssetOffset(
    trx: Transaction<PostgresDatabase>,
    id: string,
  ): Promise<number> {
    const remaining = await trx
      .selectFrom("character.assets")
      .select((eb) => eb.fn.max<number>("position").as("position"))
      .where("character_id", "=", id)
      .executeTakeFirstOrThrow();
    return (Number.isFinite(remaining.position) ? remaining.position : -1) + 1;
  }

  private async insertEncodedRelations(
    trx: Transaction<PostgresDatabase>,
    id: string,
    relations: CharacterRelationPatchRows,
  ): Promise<void> {
    for (const key of typedKeys(relations)) {
      const relation = CHARACTER_RELATIONS[key];
      const rows = relations[key];
      if (!rows?.length) continue;
      let offset = 0;
      if (relation.table === "character.assets") {
        offset = await this.nextAssetOffset(trx, id);
      }
      if (relation.table === "character.assets" && offset) {
        for (const row of rows) row.position += offset;
      }
      await insertBatched(trx, relation.table, rows);
    }
  }

  private async upsertEncodedAttributes(
    trx: Transaction<PostgresDatabase>,
    attributes: CharacterAttributePatchRows,
  ): Promise<void> {
    if (!attributes.length) return;
    await trx
      .insertInto("character.attributes")
      .values(attributes)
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

  async update(id: string, patch: CharacterUpdate): Promise<void> {
    const startedAt = Date.now();
    const patchKeys = Object.keys(patch);
    characterLog.debug("character.update start", { id, patchKeys });
    validateCharacterUpdate(id, patch);
    if (patchKeys.length === 0) {
      characterLog.warn(
        "character.update: patch has no keys; skipping character update.",
        { id },
      );
      return;
    }

    if (containsNul(patch)) {
      throw new Error("includes \\0.");
    }

    const encoded = characterPatch(id, patch);
    await this.ctx.db.transaction().execute(async (trx) => {
      if (!(await this.characterExists(id, trx))) {
        throw new Error(`Character not found: ${id}`);
      }

      await beginRevision(trx, "character:update");

      await trx
        .updateTable("character.characters")
        .set({ ...encoded.columns, updated_at: sqliteNow() })
        .where("id", "=", id)
        .execute();

      // Delete all patched relations first so asset kinds can share position keys.
      await this.deleteEncodedRelations(trx, id, encoded.relations);
      await this.insertEncodedRelations(trx, id, encoded.relations);
      await this.upsertEncodedAttributes(trx, encoded.attributes);
    });
    characterLog.debug("character.update done", {
      id,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Permanently deletes a character row and its cascading child records.
   * 캐릭터 행과 종속된 하위 레코드를 영구 삭제한다.
   *
   * @param id - Character ID to delete. 삭제할 캐릭터 ID.
   */
  async delete(id: string): Promise<void> {
    const startedAt = Date.now();
    characterLog.debug("character.delete start", { id });
    const revision = await this.ctx.db.transaction().execute(async (trx) => {
      const nextRevision = await beginRevision(trx, "character:delete");

      const result = await trx
        .deleteFrom("character.characters")
        .where("id", "=", id)
        .where("kind", "=", "character")
        .executeTakeFirst();

      if (result.numDeletedRows === 0n) {
        throw new Error(`Character not found: ${id}`);
      }
      return nextRevision;
    });
    this.ctx.setCurrentRevision(revision);
    characterLog.debug("character.delete done", {
      id,
      ms: Date.now() - startedAt,
    });
  }

  readonly position = {
    max: async (): Promise<number> => {
      const startedAt = Date.now();
      characterLog.debug("character.position.max start");
      const query = this.ctx.db
        .selectFrom("character.characters")
        .select((eb) =>
          eb.fn.coalesce(eb.fn.max<number>("position"), eb.lit(-1)).as("max"),
        )
        .compile();
      const max = Number((await this.ctx.db.executeQuery(query)).rows[0].max);
      characterLog.debug("character.position.max done", {
        max,
        ms: Date.now() - startedAt,
      });
      return max;
    },
  };

}
