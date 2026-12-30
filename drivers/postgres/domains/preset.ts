import { sql } from "kysely";
import { randomUUID } from "node:crypto";
import {
  Preset,
  type PresetFields,
  type PresetUpdate,
} from "../../../shared/protocol/domain/preset.ts";
import type { JsonObject } from "../../../shared/protocol/json.ts";
import { PostgresPayloadError } from "../../common/storageErrors.ts";
import * as presetUtils from "../utils/preset.ts";
import { beginRevision, lockStorageRevision } from "../utils/revision.ts";
import { type ISqlStorageDomain, namespaceLogger, type PostgresDomainContext } from "./shared.ts";

const presetLog = namespaceLogger("preset");

/**
 * PostgreSQL `ISqlStorage["preset"]` implementation.
 * PostgreSQL `ISqlStorage["preset"]` 구현체다.
 */

export class PresetStorage implements ISqlStorageDomain<"preset"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }

  private selectPresets(plan: presetUtils.PresetReadPlan) {
    let query = this.ctx.db
      .selectFrom("system.bot_presets as bp")
      .select("bp.preset_id")
      .$castTo<presetUtils.PresetQueryRow>();

    if (plan.includePosition) {
      query = query.select("bp.position").$castTo<presetUtils.PresetQueryRow>();
    }
    if (plan.includeName) {
      query = query
        .select(["bp.name", sql<unknown>`CASE WHEN bp.name = '' AND bp.data ? 'name' THEN bp.data -> 'name' END`.as("__name_data")])
        .$castTo<presetUtils.PresetQueryRow>();
    }
    if (plan.includeImage) {
      query = query
        .select(["bp.image", sql<unknown>`CASE WHEN bp.image = '' AND bp.data ? 'image' THEN bp.data -> 'image' END`.as("__image_data")])
        .$castTo<presetUtils.PresetQueryRow>();
    }
    if (plan.includeApiType) {
      query = query
        .select(["bp.api_type", sql<unknown>`CASE WHEN bp.api_type = '' AND bp.data ? 'apiType' THEN bp.data -> 'apiType' END`.as("__api_type_data")])
        .$castTo<presetUtils.PresetQueryRow>();
    }
    if (plan.includeAiModel) {
      query = query
        .select(["bp.ai_model", sql<unknown>`CASE WHEN bp.ai_model = '' AND bp.data ? 'aiModel' THEN bp.data -> 'aiModel' END`.as("__ai_model_data")])
        .$castTo<presetUtils.PresetQueryRow>();
    }
    if (plan.jsonKeys.length > 0) {
      query = query
        .select(
          sql<JsonObject>`(
            SELECT coalesce(jsonb_object_agg(k, bp.data -> k), '{}'::jsonb)
            FROM unnest(${plan.jsonKeys}::text[]) AS k
            WHERE bp.data ? k
          )`.as("__data"),
        )
        .$castTo<presetUtils.PresetQueryRow>();
    }

    return query;
  }


  /**
   * Creates a handle without querying or checking existence.
   * 조회나 존재 확인 없이 핸들을 생성한다.
   */
  ref(id: string): Preset {
    return new Preset(
      id,
      (...keys) => this.read(id, ...keys),
      (patch) => this.update(id, patch),
    );
  }

  /**
   * Checks existence and returns a handle; rejects if missing.
   * 존재를 확인해 핸들을 반환하며, 없으면 거부한다.
   */
  async load(id: string): Promise<Preset> {
    const startedAt = Date.now();
    presetLog.debug("preset.load start", { id });
    const row = await this.ctx.db
      .selectFrom("system.bot_presets")
      .select("preset_id")
      .where("preset_id", "=", id)
      .executeTakeFirst();

    if (!row) {
      throw new Error(`Preset not found: ${id}`);
    }

    presetLog.debug("preset.load done", { id, ms: Date.now() - startedAt });
    return this.ref(id);
  }

  /**
   * Reads only requested fields, excluding unrelated prompts and model settings.
   * 무관한 프롬프트와 모델 설정을 제외하고 요청된 필드만 읽는다.
   */
  async read<K extends keyof PresetFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<PresetFields, K>> {
    const startedAt = Date.now();
    presetLog.debug("preset.read start", { id, keys });
    // const uniqueKeys = presetUtils.validateReadKeys(keys);
    if (keys.length === 0) {
      throw new PostgresPayloadError("At least one preset field is required");
    }
    const plan = presetUtils.planPresetRead(keys, false);

    const row = await this.selectPresets(plan)
      .where("bp.preset_id", "=", id)
      .executeTakeFirst();

    if (!row) {
      throw new Error(`Preset not found: ${id}`);
    }

    const fields = presetUtils.decodePresetRow(row, keys);
    presetLog.debug("preset.read done", {
      id,
      ms: Date.now() - startedAt,
    });
    return fields;
  }

  /**
   * Updates preset fields.
   * 프리셋 필드를 수정한다.
   */
  async update(id: string, patch: PresetUpdate): Promise<void> {
    const startedAt = Date.now();
    presetLog.debug("preset.update start", {
      id,
      patchKeys: Object.keys(patch),
    });
    const parsed = presetUtils.parseUpdatePatch(patch);
    if (parsed.setEntries.length === 0 && parsed.clearedKeys.length === 0) {
      presetLog.debug("preset.update skipped: empty patch", { id });
      return;
    }

    const revision = await this.ctx.db.transaction().execute(async (trx) => {
      await lockStorageRevision(trx);

      const existing = await trx
        .selectFrom("system.bot_presets")
        .select(["preset_id", "data"])
        .where("preset_id", "=", id)
        .forUpdate()
        .executeTakeFirst();

      if (!existing) {
        throw new Error(`Preset not found: ${id}`);
      }

      const next = presetUtils.applyPresetPatch(existing.data, parsed);

      const nextRevision = await beginRevision(trx, "preset:update");

      await trx
        .updateTable("system.bot_presets")
        .set({
          ...next.columnUpdates,
          data: next.serializedData,
          content_hash: next.contentHash,
          updated_at: sql`now()`,
        })
        .where("preset_id", "=", id)
        .execute();
      return nextRevision;
    });
    this.ctx.setCurrentRevision(revision);
    presetLog.debug("preset.update done", {
      id,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Creates a new preset.
   * 새 프리셋을 생성한다.
   */
  async create(name: string): Promise<Preset> {
    const startedAt = Date.now();
    presetLog.debug("preset.create start", { name });
    presetUtils.validateCreateName(name);

    const id = randomUUID();
    const record = presetUtils.buildInitialPresetRecord(name);

    const revision = await this.ctx.db.transaction().execute(async (trx) => {
      await lockStorageRevision(trx);

      const maxRow = await trx
        .selectFrom("system.bot_presets")
        .select((eb) => eb.fn.max<number>("position").as("maxPosition"))
        .executeTakeFirstOrThrow();
      const nextPosition = (Number.isFinite(maxRow.maxPosition) ? maxRow.maxPosition : -1) + 1;

      const nextRevision = await beginRevision(trx, "preset:create");

      await trx
        .insertInto("system.bot_presets")
        .values({
          preset_id: id,
          position: nextPosition,
          name: record.nameColumn,
          image: record.imageColumn,
          api_type: record.apiTypeColumn,
          ai_model: record.aiModelColumn,
          data: record.serializedData,
          content_hash: record.contentHash,
          updated_at: sql`now()`,
        })
        .execute();
      return nextRevision;
    });
    this.ctx.setCurrentRevision(revision);

    presetLog.debug("preset.create done", {
      id,
      ms: Date.now() - startedAt,
    });
    return this.ref(id);
  }

  /**
   * Deletes a preset.
   * 프리셋을 삭제한다.
   */
  async delete(id: string): Promise<void> {
    const startedAt = Date.now();
    presetLog.debug("preset.delete start", { id });
    const revision = await this.ctx.db.transaction().execute(async (trx) => {
      await lockStorageRevision(trx);

      const existing = await trx
        .selectFrom("system.bot_presets")
        .select("position")
        .where("preset_id", "=", id)
        .executeTakeFirst();

      if (!existing) {
        throw new Error(`Preset not found: ${id}`);
      }

      const maxRow = await trx
        .selectFrom("system.bot_presets")
        .select((eb) => eb.fn.max<number>("position").as("maxPosition"))
        .executeTakeFirstOrThrow();
      const maxPosition = Number.isFinite(maxRow.maxPosition) ? maxRow.maxPosition : existing.position;

      const nextRevision = await beginRevision(trx, "preset:delete");

      await trx
        .deleteFrom("system.bot_presets")
        .where("preset_id", "=", id)
        .execute();

      if (existing.position < maxPosition) {
        const offset = maxPosition + 1;
        await trx
          .updateTable("system.bot_presets")
          .set((eb) => ({
            position: eb("position", "+", offset),
          }))
          .where("position", ">", existing.position)
          .execute();

        await trx
          .updateTable("system.bot_presets")
          .set((eb) => ({
            position: eb("position", "-", offset + 1),
          }))
          .where("position", ">", existing.position + offset)
          .execute();
      }

      const activeId = await presetUtils.readActivePresetId(trx);
      if (activeId === id) {
        await presetUtils.clearActivePresetId(trx);
      }
      return nextRevision;
    });
    this.ctx.setCurrentRevision(revision);
    presetLog.debug("preset.delete done", {
      id,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Counts total presets.
   * 전체 프리셋 수를 반환한다.
   */
  async count(): Promise<number> {
    const startedAt = Date.now();
    presetLog.debug("preset.count start");
    const result = await this.ctx.db
      .selectFrom("system.bot_presets")
      .select((eb) => eb.fn.countAll<string>().as("count"))
      .executeTakeFirstOrThrow();
    const count = Number(result.count);
    presetLog.debug("preset.count done", {
      count,
      ms: Date.now() - startedAt,
    });
    return count;
  }

  /**
   * Lists presets ordered by position then ID; always includes identity and ordering.
   * 위치·ID 순으로 프리셋을 조회하며, 항상 식별자와 정렬 정보를 포함한다.
   */
  async list<K extends keyof PresetFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<
      Array<Pick<PresetFields, K> & { id: string; position: number }>
    > {
    const startedAt = Date.now();
    presetLog.debug("preset.list start", {
      offset: options.offset,
      limit: options.limit,
      keys,
    });
    const { offset, limit } = presetUtils.validateListPagination(options);
    const uniqueKeys = presetUtils.validateListKeys(keys);
    if (limit === 0) {
      presetLog.debug("preset.list done", {
        count: 0,
        ms: Date.now() - startedAt,
      });
      return [];
    }

    const plan = presetUtils.planPresetRead(uniqueKeys, true);
    const rows = await this.selectPresets(plan)
      .orderBy("bp.position", "asc")
      .orderBy("bp.preset_id", "asc")
      .offset(offset)
      .limit(limit)
      .execute();

    const items = rows.map((row) =>
      presetUtils.decodePresetListRow(row, uniqueKeys),
    );
    presetLog.debug("preset.list done", {
      count: items.length,
      ms: Date.now() - startedAt,
    });
    return items;
  }

  /**
   * Moves a preset to a new position.
   * 프리셋을 새 위치로 이동한다.
   */
  async move(id: string, position: number): Promise<void> {
    presetUtils.validateMovePosition(position);
    const startedAt = Date.now();
    presetLog.debug("preset.move start", { id, position });

    const revision = await this.ctx.db.transaction().execute(async (trx) => {
      await lockStorageRevision(trx);

      const current = await trx
        .selectFrom("system.bot_presets")
        .select("position")
        .where("preset_id", "=", id)
        .executeTakeFirst();

      if (!current) throw new Error(`Preset not found: ${id}`);

      const maxRow = await trx
        .selectFrom("system.bot_presets")
        .select((eb) => eb.fn.max<number>("position").as("maxPosition"))
        .executeTakeFirstOrThrow();
      const maxPosition = Number.isFinite(maxRow.maxPosition) ? maxRow.maxPosition : -1;

      if (position > maxPosition) {
        throw new PostgresPayloadError(`Invalid position: must not exceed ${maxPosition}`);
      }
      if (position === current.position) return undefined;

      const nextRevision = await beginRevision(trx, "preset:move");

      const minAffected = Math.min(current.position, position);
      const maxAffected = Math.max(current.position, position);
      const offset = maxPosition + 1;
      const shift = position < current.position ? 1 : -1;

      await trx
        .updateTable("system.bot_presets")
        .set((eb) => ({ position: eb("position", "+", offset) }))
        .where("position", ">=", minAffected)
        .where("position", "<=", maxAffected)
        .execute();

      await trx
        .updateTable("system.bot_presets")
        .set((eb) => ({
          position: eb
            .case()
            .when("preset_id", "=", id)
            .then(position)
            .else(eb("position", "-", offset - shift))
            .end(),
        }))
        .where("position", ">=", minAffected + offset)
        .where("position", "<=", maxAffected + offset)
        .execute();
      return nextRevision;
    });
    if (revision !== undefined) this.ctx.setCurrentRevision(revision);
    presetLog.debug("preset.move done", {
      id,
      position,
      ms: Date.now() - startedAt,
    });
  }

  readonly active = {
    /**
     * Gets the active preset.
     * 활성 프리셋을 조회한다.
     */
    get: async (): Promise<Preset | null> => {
      const startedAt = Date.now();
      presetLog.debug("preset.active.get start");
      const activeId = await presetUtils.readActivePresetId(this.ctx.db);
      if (activeId === null) {
        presetLog.debug("preset.active.get done", {
          id: null,
          ms: Date.now() - startedAt,
        });
        return null;
      }

      const row = await this.ctx.db
        .selectFrom("system.bot_presets")
        .select("preset_id")
        .where("preset_id", "=", activeId)
        .executeTakeFirst();

      presetLog.debug("preset.active.get done", {
        id: row?.preset_id ?? null,
        ms: Date.now() - startedAt,
      });
      return row ? this.ref(row.preset_id) : null;
    },

    /**
     * Sets the active preset.
     * 활성 프리셋을 설정한다.
     */
    set: async (id: string): Promise<void> => {
      const startedAt = Date.now();
      presetLog.debug("preset.active.set start", { id });
      const revision = await this.ctx.db.transaction().execute(async (trx) => {
        await lockStorageRevision(trx);

        const existing = await trx
          .selectFrom("system.bot_presets")
          .select("preset_id")
          .where("preset_id", "=", id)
          .executeTakeFirst();

        if (!existing) {
          throw new Error(`Preset not found: ${id}`);
        }

        const nextRevision = await beginRevision(trx, "preset:active");
        await presetUtils.writeActivePresetId(trx, id);
        return nextRevision;
      });
      this.ctx.setCurrentRevision(revision);
      presetLog.debug("preset.active.set done", {
        id,
        ms: Date.now() - startedAt,
      });
    },
  };

}
