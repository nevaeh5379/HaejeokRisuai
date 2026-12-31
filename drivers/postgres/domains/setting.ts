import { settingKeySchema } from "../../../shared/protocol/domain/settingSchema.ts";
import type { SettingFields } from "../../../shared/protocol/domain/setting.ts";
import * as settingUtils from "../utils/setting.ts";
import { type ISqlStorageDomain, namespaceLogger, type PostgresDomainContext } from "./shared.ts";

const settingLog = namespaceLogger("setting");

/**
 * PostgreSQL `ISqlStorage["setting"]` implementation.
 * PostgreSQL `ISqlStorage["setting"]` 구현체다.
 */

export class SettingStorage implements ISqlStorageDomain<"setting"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Reads a setting value; returns `undefined` when missing.
   * 설정 값을 읽는다. 키가 없으면 `undefined`를 반환한다.
   */
  async get<K extends keyof SettingFields>(
      key: K,
    ): Promise<SettingFields[K] | undefined> {
    settingLog.debug("setting.get: ", { key });
    const value = await settingUtils.readSettingInTrx(this.ctx.db, key);
    if (value === undefined) {
      settingLog.error("settings.get: value is undefined.");
    }
    return value;
  }

  async set<K extends keyof SettingFields>(
      key: K,
      value: SettingFields[K],
    ): Promise<void> {
    const startedAt = Date.now();
    settingLog.debug("setting.set start", { key });
    await settingUtils.setSetting(
      this.ctx.db,
      key,
      value,
      this.ctx.setCurrentRevision,
    );
    settingLog.debug("setting.set done", { key, ms: Date.now() - startedAt });
  }

  /**
   * Writes multiple root setting values from a partial patch.
   * 부분 패치로부터 여러 루트 설정 값을 저장한다.
   */
  async setMany(patch: Partial<SettingFields>): Promise<void> {
    for (const [rawKey, value] of Object.entries(patch)) {
      if (typeof value === "undefined") continue;
      const parsedKey = settingKeySchema.safeParse(rawKey);
      if (!parsedKey.success) continue;
      await settingUtils.setSetting(
        this.ctx.db,
        parsedKey.data,
        value,
        this.ctx.setCurrentRevision,
      );
    }
  }

  async delete<K extends keyof SettingFields>(key: K): Promise<void> {
    const startedAt = Date.now();
    settingLog.debug("setting.delete start", { key });
    await settingUtils.deleteSetting(this.ctx.db, key, this.ctx.setCurrentRevision);
    settingLog.debug("setting.delete done", {
      key,
      ms: Date.now() - startedAt,
    });
  }

  async keys(): Promise<Array<keyof SettingFields>> {
    const startedAt = Date.now();
    settingLog.debug("setting.keys start");
    const keys = await settingUtils.listSettingKeys(this.ctx.db);
    settingLog.debug("setting.keys done", {
      count: keys.length,
      ms: Date.now() - startedAt,
    });
    return keys;
  }

  async getMany<K extends keyof SettingFields>(
      keys: readonly K[],
    ): Promise<Partial<Pick<SettingFields, K>>> {
    const startedAt = Date.now();
    settingLog.debug("setting.getMany start", { count: keys.length });
    const values = await settingUtils.readSettingsManyInTrx(this.ctx.db, keys);
    settingLog.debug("setting.getMany done", {
      found: Object.keys(values).length,
      ms: Date.now() - startedAt,
    });
    return values;
  }

}
