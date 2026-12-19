import type { SettingFields } from "../../../shared/protocol/domain/setting.ts";
import * as settingUtils from "../utils/setting.ts";
import { type ISqlStorageDomain, namespaceLogger, type PostgresDomainContext } from "./shared.ts";

const settingLog = namespaceLogger("setting");

/**
 * PostgreSQL `SettingStorage` implementation conforming to `ISqlStorage["setting"]`.
 * `ISqlStorage["setting"]` 계약을 구현하는 PostgreSQL `SettingStorage` 클래스입니다.
 */

export class SettingStorage implements ISqlStorageDomain<"setting"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Missing keys return undefined
   */
  async get<K extends keyof SettingFields>(
      key: K,
    ): Promise<SettingFields[K] | undefined> {
    const startedAt = Date.now();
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
