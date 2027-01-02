import { insertOrdered, type CreateRows, type WriteTables } from "../../common/writes/records.ts";
import { sql, type RawBuilder } from "kysely";
import {
  Preset,
  type PresetFields,
  type PresetUpdate,
} from "../../../shared/protocol/domain/preset.ts";
import {
  parseStoredBotPresetData,
  type BotPresetPayload,
  type StoredBotPresetData,
} from "../../common/domainSchemas.ts";
import { PostgresPayloadError } from "../../common/storageErrors.ts";
import { randomUuid } from "../kysely/binaryEncoding.ts";
import { sqliteNow } from "../kysely/sqlHelpers.ts";
import * as presetUtils from "../utils/preset.ts";
import { beginRevision, lockStorageRevision } from "../utils/revision.ts";
import { writeBatch, type ISqlStorageDomain, namespaceLogger, type PostgresDomainContext } from "./shared.ts";

const presetLog = namespaceLogger("preset");

/**
 * Raw column shape selected from `system.bot_presets` before JSON projection.
 * JSON 투영 이전에 `system.bot_presets`에서 조회하는 원시 컬럼 형태.
 */
interface RawPresetRow {
  preset_id: string;
  position?: number;
  name?: string;
  image?: string;
  api_type?: string;
  ai_model?: string;
  data?: StoredBotPresetData | null;
}

/**
 * Determines whether `row.data` must be parsed for the given preset read plan.
 * 주어진 프리셋 읽기 계획에서 `row.data` 파싱이 필요한지 판별한다.
 *
 * @param row - Selected raw preset row. 조회된 원시 프리셋 행.
 * @param plan - Projection plan for requested fields. 요청 필드의 투영 계획.
 * @returns `true` when JSON fallback or requested JSON keys require parsing `data`. JSON 폴백 또는 요청된 JSON 키 때문에 `data` 파싱이 필요하면 `true`.
 */
function needsPresetDataParsing(
  row: RawPresetRow,
  plan: presetUtils.PresetReadPlan,
): boolean {
  if (plan.jsonKeys.length > 0) return true;
  if (plan.includeName && row.name === "") return true;
  if (plan.includeImage && row.image === "") return true;
  if (plan.includeApiType && row.api_type === "") return true;
  return plan.includeAiModel && row.ai_model === "";
}

/**
 * Returns `fallback` when the indexed column string is empty, otherwise `undefined`.
 * 인덱스 컬럼 문자열이 비어 있으면 `fallback`을, 아니면 `undefined`를 반환한다.
 */
function fallbackString(
  columnValue: string | undefined,
  fallback: string | undefined,
): string | undefined {
  return columnValue === "" ? fallback : undefined;
}

/**
 * Copies dedicated string columns and their parsed JSON fallbacks into the projected row.
 * 전용 문자열 컬럼과 파싱된 JSON 폴백을 투영된 행에 복사한다.
 */
function assignDedicatedColumns(
  projected: presetUtils.PresetQueryRow,
  row: RawPresetRow,
  plan: presetUtils.PresetReadPlan,
  parsedData: BotPresetPayload | undefined,
): void {
  if (plan.includeName) {
    projected.name = row.name;
    projected.__name_data = fallbackString(row.name, parsedData?.name);
  }
  if (plan.includeImage) {
    projected.image = row.image;
    projected.__image_data = fallbackString(row.image, parsedData?.image);
  }
  if (plan.includeApiType) {
    projected.api_type = row.api_type;
    projected.__api_type_data = fallbackString(row.api_type, parsedData?.apiType);
  }
  if (plan.includeAiModel) {
    projected.ai_model = row.ai_model;
    projected.__ai_model_data = fallbackString(row.ai_model, parsedData?.aiModel);
  }
}

/**
 * Projects a raw SQLite `system.bot_presets` row into the shape expected by
 * `presetUtils.decodePresetRow` and `presetUtils.decodePresetListRow`.
 * 원시 SQLite `system.bot_presets` 행을 `presetUtils.decodePresetRow` 및
 * `presetUtils.decodePresetListRow`가 기대하는 형태로 투영한다.
 *
 * @param row - Selected preset row including optional raw JSON `data`. 선택적 원시 JSON `data`가 포함된 조회 프리셋 행.
 * @param plan - Projection plan specifying requested columns and JSON keys. 요청된 컬럼과 JSON 키를 지정한 투영 계획.
 * @returns Projected preset query row. 투영된 프리셋 쿼리 행.
 */
function projectPresetQueryRow(
  row: RawPresetRow,
  plan: presetUtils.PresetReadPlan,
): presetUtils.PresetQueryRow {
  const parsedData = needsPresetDataParsing(row, plan)
    ? parseStoredBotPresetData(row.data)
    : undefined;
  const projected: presetUtils.PresetQueryRow = { preset_id: row.preset_id };

  if (plan.includePosition) projected.position = row.position;
  assignDedicatedColumns(projected, row, plan, parsedData);
  if (plan.jsonKeys.length > 0 && parsedData !== undefined) {
    projected.__data = parsedData;
  }
  return projected;
}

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
    const cols: Array<
      | "bp.position"
      | "bp.name"
      | "bp.image"
      | "bp.api_type"
      | "bp.ai_model"
      | "bp.data"
    > = [];
    const fallbackConditions: RawBuilder<boolean>[] = [];

    if (plan.includePosition) cols.push("bp.position");
    if (plan.includeName) {
      cols.push("bp.name");
      fallbackConditions.push(sql<boolean>`bp.name = ''`);
    }
    if (plan.includeImage) {
      cols.push("bp.image");
      fallbackConditions.push(sql<boolean>`bp.image = ''`);
    }
    if (plan.includeApiType) {
      cols.push("bp.api_type");
      fallbackConditions.push(sql<boolean>`bp.api_type = ''`);
    }
    if (plan.includeAiModel) {
      cols.push("bp.ai_model");
      fallbackConditions.push(sql<boolean>`bp.ai_model = ''`);
    }
    if (plan.jsonKeys.length > 0) {
      cols.push("bp.data");
    }

    let query = this.ctx.db
      .selectFrom("system.bot_presets as bp")
      .select("bp.preset_id");

    if (cols.length > 0) {
      query = query.select(cols);
    }
    if (plan.jsonKeys.length === 0 && fallbackConditions.length > 0) {
      query = query.select(
        sql<string | null>`CASE WHEN ${sql.join(fallbackConditions, sql` OR `)} THEN bp.data ELSE NULL END`.as("data"),
      );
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

    const fields = presetUtils.decodePresetRow(
      projectPresetQueryRow(row, plan),
      keys,
    );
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
    const { id: suppliedId, position, ...fields } = patch;
    if (suppliedId !== undefined && suppliedId !== id) throw new Error("Preset ID mismatch");
    const parsed = presetUtils.parseUpdatePatch(fields);
    if (position === undefined && parsed.setEntries.length === 0 && parsed.clearedKeys.length === 0) {
      presetLog.debug("preset.update skipped: empty patch", { id });
      return;
    }

    await this.ctx.db.transaction().execute(async (trx) => {
      await lockStorageRevision(trx);

      const existing = await trx
        .selectFrom("system.bot_presets")
        .select(["preset_id", "data"])
        .where("preset_id", "=", id)
        .executeTakeFirst();

      if (!existing) {
        throw new Error(`Preset not found: ${id}`);
      }

      const next = await presetUtils.applyPresetPatch(existing.data, parsed);

      await beginRevision(trx, "preset:update");

      await trx
        .updateTable("system.bot_presets")
        .set({
          ...next.columnUpdates,
          position,
          data: next.serializedData,
          content_hash: next.contentHash,
          updated_at: sqliteNow(),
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
   * Creates a new preset.
   * 새 프리셋을 생성한다.
   */
  async create(name: string, initial?: PresetUpdate): Promise<Preset> {
    const id = initial?.id ?? randomUuid();
    await this.createMany([{ ...initial, name, id }]);
    return this.ref(id);
  }

  /** Creates records under a single revision. 단일 리비전에서 레코드를 일괄 생성한다. */
  async createMany(rows: CreateRows<"preset">): Promise<void> {
    if (rows.length === 0) return;
    await writeBatch(this.ctx, "preset:create", async trx => {
      await insertOrdered(trx.$pickTables<keyof WriteTables>(), "system.bot_presets", rows,
        async ({ id = randomUuid(), ...fields }, position) => {
          presetUtils.validateCreateName(fields.name);
          const record = await presetUtils.buildInitialPresetRecord(fields);
          await trx
        .insertInto("system.bot_presets")
        .values({
          preset_id: id,
          position,
          name: record.nameColumn,
          image: record.imageColumn,
          api_type: record.apiTypeColumn,
          ai_model: record.aiModelColumn,
          data: record.serializedData,
          content_hash: record.contentHash,
          updated_at: sqliteNow(),
        })
        .execute();
        });
    });
  }


  /**
   * Deletes a preset.
   * 프리셋을 삭제한다.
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
      const maxPosition = Number.isFinite(maxRow.maxPosition) ? maxRow.maxPosition : existing.position;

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
      presetUtils.decodePresetListRow(
        projectPresetQueryRow(row, plan),
        uniqueKeys,
      ),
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
      const maxPosition = Number.isFinite(maxRow.maxPosition) ? maxRow.maxPosition : -1;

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
