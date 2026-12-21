import type { customscript } from "../../../shared/protocol/domain/database.ts";
import * as settingUtils from "../utils/setting.ts";
import { type ISqlStorageDomain, namespaceLogger, type PostgresDomainContext } from "./shared.ts";

const scriptLog = namespaceLogger("script");

/**
 * PostgreSQL `ISqlStorage["script"]` implementation.
 * PostgreSQL `ISqlStorage["script"]` 구현체다.
 */

export class ScriptStorage implements ISqlStorageDomain<"script"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Counts total global scripts.
   * 전체 전역 스크립트 수를 반환한다.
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
   * Lists scripts ordered by position; rule input/output text loads only through `read()`.
   * 위치순으로 스크립트를 조회한다. 규칙 입출력 텍스트는 `read()`에서만 로드한다.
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
   * Reads a custom script by position.
   * 위치로 커스텀 스크립트를 읽는다.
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
   * Updates the custom script at the given position.
   * 지정한 위치의 커스텀 스크립트를 수정한다.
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
   * Creates a script, appending when position is omitted, and returns its inserted position.
   * 스크립트를 생성한다. 위치 생략 시 끝에 추가하며 삽입 위치를 반환한다.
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
   * Deletes the script at the given position.
   * 지정한 위치의 스크립트를 삭제한다.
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
   * Moves a script from one position to another.
   * 스크립트를 다른 위치로 이동한다.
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
