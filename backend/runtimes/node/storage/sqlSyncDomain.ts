"use strict";

/**
 * Shared `sync()` domain blocks.
 *
 * Ordering rules are identical across vendors, so they live here once while
 * each dialect supplies the statements.
 * `sync()` 블록은 벤더와 무관한 순서 규칙으로 이루어지므로 여기서 한 번만
 * 구현하고, 문장은 방언이 생성한다.
 */

import { z } from "zod";
import type { RisuModule } from "../../../../shared/protocol/domain/modules.ts";
import type { SqlDialect, SqlRow } from "../../../../drivers/common/sqlDialect.ts";
import { withProperty } from "../../../../drivers/common/fieldProjection.ts";
import {
  mergeLegacyModulesIntoPayload,
  rebuildPluginRecords,
} from "../../../../drivers/common/sqlStorageCommon.ts";
import type { SettingValueRow } from "../../../../drivers/common/relationalRows.ts";
import { moduleRecordRowSchema, settingScalarRowSchema, settingValueRowSchema } from "../../../../drivers/common/rowSchemas.ts";
import { rebuildSettings, splitSetting } from "../../../../drivers/postgres/settingsCodec.ts";

/** Position bump applied before reordering, large enough to avoid collisions. */
const POSITION_BUMP = 1000000000;

/** Shape of the `modules` section of a validated sync payload. */
export type ModuleSyncPayload = {
  deletes: readonly string[];
  upserts: readonly {
    id: string;
    position?: number;
    data: Partial<RisuModule>;
  }[];
  order?: readonly string[];
};

const legacyModulesSettingSchema = z.strictObject({
  modules: z.array(z.strictObject({ id: z.string() })).optional(),
});

/**
 * Parses raw SQL rows with the given Zod row schema.
 * 원시 SQL 행 목록을 지정된 Zod 행 스키마로 파싱한다.
 */
function parseRows<TRow>(
  rows: readonly SqlRow[],
  schema: z.ZodType<TRow>,
): TRow[] {
  return rows.map((row) => schema.parse(row));
}

/** Context every domain block needs. */
export type SyncBlockContext = {
  /** Whether the payload replaces the whole database. */
  replaceAll: boolean;
  /** False when a storage-sync import already owns the legacy shape. */
  legacyMergeAllowed: boolean;
};

/**
 * Reads one root setting with its value rows and rebuilds the stored object.
 * `rebuildSettings` ignores value rows whose key was not selected, so the
 * scalar fallback only covers settings stored without value rows.
 */
async function readSettingValue(
  dialect: SqlDialect,
  key: string,
): Promise<SqlRow> {
  const settingRows = parseRows(
    await dialect.selectByKey("system.settings", "key", key),
    settingScalarRowSchema,
  );
  const valueRows = parseRows(
    await dialect.selectByKey("system.setting_values", "setting_key", key),
    settingValueRowSchema,
  );
  let rebuilt: SqlRow = rebuildSettings(settingRows, valueRows);
  for (const row of settingRows) {
    if (!Object.prototype.hasOwnProperty.call(rebuilt, row.key)) {
      rebuilt = withProperty(rebuilt, row.key, row.text_val);
    }
  }

  return rebuilt;
}

/**
 * Writes an upserted module record together with its replaced value rows.
 * 업서트된 모듈 레코드와 교체된 값 행들을 함께 기록한다.
 */
async function upsertModuleWithValues(
  dialect: SqlDialect,
  modules: ModuleSyncPayload,
  positions: Map<string, number>,
): Promise<void> {
  await dialect.upsertRows(
    "system.module_records",
    modules.upserts.map((entry) => ({
      module_id: entry.id,
      position: entry.position ?? positions.get(entry.id) ?? 0,
    })),
  );
  await dialect.deleteByKeys(
    "system.module_values",
    ["module_id"],
    modules.upserts.map((entry) => [entry.id]),
  );
  await dialect.insertRows(
    "system.module_values",
    modules.upserts.flatMap((entry) =>
      splitSetting(entry.id, entry.data).values.map(
        (row: SettingValueRow) => ({
          ...row,
          module_id: row.setting_key,
        }),
      ),
    ),
  );
}

/**
 * Applies the `modules` section: legacy settings import, deletes, position
 * bump, record upserts, value replacement and the final ordering.
 */
export async function syncModuleRecords(
  dialect: SqlDialect,
  modules: ModuleSyncPayload,
  context: SyncBlockContext,
  payload: Parameters<typeof mergeLegacyModulesIntoPayload>[0],
): Promise<void> {
  const existing = parseRows(
    await dialect.selectOrdered("system.module_records"),
    moduleRecordRowSchema,
  );
  if (
    !context.replaceAll &&
    existing.length === 0 &&
    context.legacyMergeAllowed
  ) {
    const legacy = await readSettingValue(dialect, "modules");
    const parsedLegacy = legacyModulesSettingSchema.parse(legacy);
    mergeLegacyModulesIntoPayload(payload, parsedLegacy.modules);
  }

  if (modules.deletes.length > 0) {
    await dialect.deleteByKeys(
      "system.module_records",
      ["module_id"],
      modules.deletes.map((id) => [id]),
    );
  }

  if (modules.order) {
    await dialect.bumpPositions("system.module_records", POSITION_BUMP);
  }

  const positions = new Map<string, number>(
    existing.map((row): [string, number] => [
      row.module_id,
      Number(row.position),
    ]),
  );
  if (modules.upserts.length > 0) {
    await upsertModuleWithValues(dialect, modules, positions);
  }

  if (modules.order) {
    await dialect.setPositions(
      "system.module_records",
      "module_id",
      modules.order,
    );
  }
}

export { POSITION_BUMP, readSettingValue };
export type { SqlRow };

/** Rebuilds plugin metadata rows; re-exported so drivers import from one place. */
export { rebuildPluginRecords };
