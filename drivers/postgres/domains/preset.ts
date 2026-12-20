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
 * PostgreSQL `PresetStorage` implementation conforming to `ISqlStorage["preset"]`.
 * `ISqlStorage["preset"]` 계약을 구현하는 PostgreSQL `PresetStorage` 클래스입니다.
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
        .select([
          "bp.name",
          sql<unknown>`CASE WHEN bp.name = '' AND bp.data ? 'name' THEN bp.data -> 'name' END`.as(
            "__name_data",
          ),
        ])
        .$castTo<presetUtils.PresetQueryRow>();
    }
    if (plan.includeImage) {
      query = query
        .select([
          "bp.image",
          sql<unknown>`CASE WHEN bp.image = '' AND bp.data ? 'image' THEN bp.data -> 'image' END`.as(
            "__image_data",
          ),
        ])
        .$castTo<presetUtils.PresetQueryRow>();
    }
    if (plan.includeApiType) {
      query = query
        .select([
          "bp.api_type",
          sql<unknown>`CASE WHEN bp.api_type = '' AND bp.data ? 'apiType' THEN bp.data -> 'apiType' END`.as(
            "__api_type_data",
          ),
        ])
        .$castTo<presetUtils.PresetQueryRow>();
    }
    if (plan.includeAiModel) {
      query = query
        .select([
          "bp.ai_model",
          sql<unknown>`CASE WHEN bp.ai_model = '' AND bp.data ? 'aiModel' THEN bp.data -> 'aiModel' END`.as(
            "__ai_model_data",
          ),
        ])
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
   * Creates a handle without querying or checking existence
   */
  ref(id: string): Preset {
    return new Preset(
      id,
      (...keys) => this.read(id, ...keys),
      (patch) => this.update(id, patch),
    );
  }

  /**
   * Checks existence; rejects if missing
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
   * Reads only requested fields, excluding unrelated prompts and model settings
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
   * Update preset fields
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

    await this.ctx.db.transaction().execute(async (trx) => {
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

      await beginRevision(trx, "preset:update");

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
    });
    presetLog.debug("preset.update done", {
      id,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Create new preset
   */
  async create(name: string): Promise<Preset> {
    const startedAt = Date.now();
    presetLog.debug("preset.create start", { name });
    presetUtils.validateCreateName(name);

    const id = randomUUID();
    const record = presetUtils.buildInitialPresetRecord(name);

    await this.ctx.db.transaction().execute(async (trx) => {
      await lockStorageRevision(trx);

      const maxRow = await trx
        .selectFrom("system.bot_presets")
        .select((eb) => eb.fn.max<number>("position").as("maxPosition"))
        .executeTakeFirstOrThrow();
      const nextPosition = (maxRow.maxPosition ?? -1) + 1;

      await beginRevision(trx, "preset:create");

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
    });

    presetLog.debug("preset.create done", {
      id,
      ms: Date.now() - startedAt,
    });
    return this.ref(id);
  }

  /**
   * Delete preset
   */
  async delete(id: string): Promise<void> {
    const startedAt = Date.now();
    presetLog.debug("preset.delete start", { id });
    await this.ctx.db.transaction().execute(async (trx) => {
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
      const maxPosition = maxRow.maxPosition ?? existing.position;

      await beginRevision(trx, "preset:delete");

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
    });
    presetLog.debug("preset.delete done", {
      id,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Count total presets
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
   * Ordered by position then ID; always includes identity and ordering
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
   * Move preset to new position
   */
  async move(id: string, position: number): Promise<void> {
    presetUtils.validateMovePosition(position);
    const startedAt = Date.now();
    presetLog.debug("preset.move start", { id, position });

    await this.ctx.db.transaction().execute(async (trx) => {
      await lockStorageRevision(trx);

      const current = await trx
        .selectFrom("system.bot_presets")
        .select("position")
        .where("preset_id", "=", id)
        .executeTakeFirst();

      if (!current) {
        throw new Error(`Preset not found: ${id}`);
      }

      const maxRow = await trx
        .selectFrom("system.bot_presets")
        .select((eb) => eb.fn.max<number>("position").as("maxPosition"))
        .executeTakeFirstOrThrow();
      const maxPosition = maxRow.maxPosition ?? -1;

      if (position > maxPosition) {
        throw new PostgresPayloadError(
          `Invalid position: must not exceed ${maxPosition}`,
        );
      }
      if (position === current.position) {
        return;
      }

      await beginRevision(trx, "preset:move");

      const minAffected = Math.min(current.position, position);
      const maxAffected = Math.max(current.position, position);
      const offset = maxPosition + 1;
      const shift = position < current.position ? 1 : -1;

      await trx
        .updateTable("system.bot_presets")
        .set((eb) => ({
          position: eb("position", "+", offset),
        }))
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
    });
    presetLog.debug("preset.move done", {
      id,
      position,
      ms: Date.now() - startedAt,
    });
  }

  readonly active = {
    /**
     * Get active preset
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
     * Set active preset
     */
    set: async (id: string): Promise<void> => {
      const startedAt = Date.now();
      presetLog.debug("preset.active.set start", { id });
      await this.ctx.db.transaction().execute(async (trx) => {
        await lockStorageRevision(trx);

        const existing = await trx
          .selectFrom("system.bot_presets")
          .select("preset_id")
          .where("preset_id", "=", id)
          .executeTakeFirst();

        if (!existing) {
          throw new Error(`Preset not found: ${id}`);
        }

        await beginRevision(trx, "preset:active");
        await presetUtils.writeActivePresetId(trx, id);
      });
      presetLog.debug("preset.active.set done", {
        id,
        ms: Date.now() - startedAt,
      });
    },
  };

}
