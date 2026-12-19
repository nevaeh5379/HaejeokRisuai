import type { customscript } from "../../../shared/protocol/domain/database.ts";
import * as settingUtils from "../utils/setting.ts";
import { type ISqlStorageDomain, namespaceLogger, type PostgresDomainContext } from "./shared.ts";

const scriptLog = namespaceLogger("script");

/**
 * PostgreSQL `ScriptStorage` implementation conforming to `ISqlStorage["script"]`.
 * `ISqlStorage["script"]` 계약을 구현하는 PostgreSQL `ScriptStorage` 클래스입니다.
 */

export class ScriptStorage implements ISqlStorageDomain<"script"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Count total global scripts
   */
  async count(): Promise<number> {
    const startedAt = Date.now();
    scriptLog.debug("script.count start");
    const count = await settingUtils.countScripts(this.ctx.db);
    scriptLog.debug("script.count done", {
      count,
      ms: Date.now() - startedAt,
    });
    return count;
  }

  /**
   * Ordered by position; rule input/output text is loaded only through read()
   */
  async list(options: {
      offset: number;
      limit: number;
    }): Promise<
      Array<
        Pick<customscript, "comment" | "type" | "ableFlag"> & {
          position: number;
        }
      >
    > {
    const startedAt = Date.now();
    scriptLog.debug("script.list start", {
      offset: options.offset,
      limit: options.limit,
    });
    const scripts = await settingUtils.listScripts(this.ctx.db, options);
    scriptLog.debug("script.list done", {
      count: scripts.length,
      ms: Date.now() - startedAt,
    });
    return scripts;
  }

  /**
   * Read custom script by position
   */
  async read(position: number): Promise<customscript> {
    const startedAt = Date.now();
    scriptLog.debug("script.read start", { position });
    const script = await settingUtils.readScript(this.ctx.db, position);
    scriptLog.debug("script.read done", {
      position,
      ms: Date.now() - startedAt,
    });
    return script;
  }

  /**
   * Update custom script at position
   */
  async update(
      position: number,
      patch: Partial<customscript>,
    ): Promise<void> {
    const startedAt = Date.now();
    scriptLog.debug("script.update start", {
      position,
      patchKeys: Object.keys(patch),
    });
    await settingUtils.updateScript(
      this.ctx.db,
      position,
      patch,
      this.ctx.setCurrentRevision,
    );
    scriptLog.debug("script.update done", {
      position,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Appends when position is omitted and returns the inserted position
   */
  async create(value: customscript, position?: number): Promise<number> {
    const startedAt = Date.now();
    scriptLog.debug("script.create start", {
      position: position ?? null,
      valueKeys: Object.keys(value),
    });
    const created = await settingUtils.createScript(
      this.ctx.db,
      value,
      position,
      this.ctx.setCurrentRevision,
    );
    scriptLog.debug("script.create done", {
      position: created,
      ms: Date.now() - startedAt,
    });
    return created;
  }

  /**
   * Delete script at position
   */
  async delete(position: number): Promise<void> {
    const startedAt = Date.now();
    scriptLog.debug("script.delete start", { position });
    await settingUtils.deleteScript(
      this.ctx.db,
      position,
      this.ctx.setCurrentRevision,
    );
    scriptLog.debug("script.delete done", {
      position,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Move script from one position to another
   */
  async move(position: number, to: number): Promise<void> {
    const startedAt = Date.now();
    scriptLog.debug("script.move start", { position, to });
    await settingUtils.moveScript(
      this.ctx.db,
      position,
      to,
      this.ctx.setCurrentRevision,
    );
    scriptLog.debug("script.move done", {
      position,
      to,
      ms: Date.now() - startedAt,
    });
  }

}
