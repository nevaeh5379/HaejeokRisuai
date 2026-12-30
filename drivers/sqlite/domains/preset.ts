import { sql, type RawBuilder } from "kysely";
import {
  Preset,
  type PresetFields,
  type PresetUpdate,
} from "../../../shared/protocol/domain/preset.ts";
import type { JsonObject, JsonValue } from "../../../shared/protocol/json.ts";
import { parseJsonObject } from "../../../shared/protocol/jsonValue.ts";
import { PostgresPayloadError } from "../../common/storageErrors.ts";
import { randomUuid } from "../kysely/binaryEncoding.ts";
import { sqliteNow } from "../kysely/sqlHelpers.ts";
import * as presetUtils from "../utils/preset.ts";
import { beginRevision, lockStorageRevision } from "../utils/revision.ts";
import { type ISqlStorageDomain, namespaceLogger, type PostgresDomainContext } from "./shared.ts";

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
  data?: unknown;
}

/**
 * Parses a stored `system.bot_presets.data` JSON value (text or object) into a `JsonObject`.
 * 저장된 `system.bot_presets.data` JSON 값(문자열 또는 객체)을 `JsonObject`로 파싱한다.
 *
 * @param value - Raw JSON column value from SQLite. SQLite에서 읽은 원시 JSON 컬럼 값.
 * @returns Parsed JSON object, or an empty object when invalid or absent. 파싱된 JSON 객체, 유효하지 않거나 없으면 빈 객체.
 */
function parsePresetDataObject(value: unknown): JsonObject {
  if (typeof value === "string") {
    const parsed: unknown = JSON.parse(value);
    return parseJsonObject(parsed) ?? {};
  }
  return parseJsonObject(value) ?? {};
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
 * Copies a fallback value from parsed JSON `data` when the indexed column is empty.
 * 인덱스된 컬럼이 비어 있으면 파싱된 JSON `data`에서 폴백 값을 복사한다.
 *
 * @param parsedData - Parsed preset JSON payload, if loaded. 로드된 프리셋 JSON 페이로드.
 * @param columnValue - Indexed column value from SQLite. SQLite의 인덱스 컬럼 값.
 * @param jsonKey - Property name in the JSON payload. JSON 페이로드의 속성 이름.
 * @param assign - Callback storing the fallback value on the projected row. 투영된 행에 폴백 값을 저장하는 콜백.
 */
function assignFallbackFromData(
  parsedData: JsonObject | undefined,
  columnValue: string | undefined,
  jsonKey: string,
  assign: (value: JsonValue) => void,
): void {
  if (
    columnValue === "" &&
    parsedData !== undefined &&
    Object.hasOwn(parsedData, jsonKey)
  ) {
    assign(parsedData[jsonKey]);
  }
}

/**
 * Extracts only the requested JSON keys from parsed preset `data`.
 * 파싱된 프리셋 `data`에서 요청된 JSON 키만 추출한다.
 *
 * @param parsedData - Parsed preset JSON payload, if loaded. 로드된 프리셋 JSON 페이로드.
 * @param jsonKeys - Keys to copy into the projected `__data` object. 투영된 `__data` 객체에 복사할 키 목록.
 * @returns Subset object containing present requested keys. 존재하는 요청 키만 담은 부분 객체.
 */
function pickPresetJsonKeys(
  parsedData: JsonObject | undefined,
  jsonKeys: readonly string[],
): JsonObject {
  const subset: JsonObject = {};
  if (parsedData === undefined) return subset;
  for (const key of jsonKeys) {
    if (Object.hasOwn(parsedData, key)) {
      subset[key] = parsedData[key];
    }
  }
  return subset;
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
    ? parsePresetDataObject(row.data)
    : undefined;
  const projected: presetUtils.PresetQueryRow = { preset_id: row.preset_id };

  if (plan.includePosition) projected.position = row.position;
  if (plan.includeName) {
    projected.name = row.name;
    assignFallbackFromData(parsedData, row.name, "name", (value) => {
      projected.__name_data = value;
    });
  }
  if (plan.includeImage) {
    projected.image = row.image;
    assignFallbackFromData(parsedData, row.image, "image", (value) => {
      projected.__image_data = value;
    });
  }
  if (plan.includeApiType) {
    projected.api_type = row.api_type;
    assignFallbackFromData(parsedData, row.api_type, "apiType", (value) => {
      projected.__api_type_data = value;
    });
  }
  if (plan.includeAiModel) {
    projected.ai_model = row.ai_model;
    assignFallbackFromData(parsedData, row.ai_model, "aiModel", (value) => {
      projected.__ai_model_data = value;
    });
  }
  if (plan.jsonKeys.length > 0) {
    projected.__data = pickPresetJsonKeys(parsedData, plan.jsonKeys);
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
        .executeTakeFirst();

      if (!existing) {
        throw new Error(`Preset not found: ${id}`);
      }

      const next = await presetUtils.applyPresetPatch(existing.data, parsed);

      const nextRevision = await beginRevision(trx, "preset:update");

      await trx
        .updateTable("system.bot_presets")
        .set({
          ...next.columnUpdates,
          data: next.serializedData,
          content_hash: next.contentHash,
          updated_at: sqliteNow(),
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

    const id = randomUuid();
    const record = await presetUtils.buildInitialPresetRecord(name);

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
          updated_at: sqliteNow(),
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
