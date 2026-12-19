import type {
  LorebookFields,
  LorebookUpdate,
} from "../../../shared/protocol/domain/lorebook.ts";
import * as settingUtils from "../utils/setting.ts";
import {
  namespaceLogger,
  type ISqlStorageDomain,
  type PostgresDomainContext,
} from "./shared.ts";

const lorebookLog = namespaceLogger("lorebook");

/**
 * PostgreSQL `LorebookStorage` implementation conforming to `ISqlStorage["lorebook"]`.
 * `ISqlStorage["lorebook"]` 계약을 구현하는 PostgreSQL `LorebookStorage` 클래스입니다.
 */
export class LorebookStorage implements ISqlStorageDomain<"lorebook"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Count total global lorebooks
   */
  async count(): Promise<number> {
    const startedAt = Date.now();
    lorebookLog.debug("lorebook.count start");
    const count = await settingUtils.countLorebooks(this.ctx.db);
    lorebookLog.debug("lorebook.count done", {
      count,
      ms: Date.now() - startedAt,
    });
    return count;
  }

  /**
   * Book names only; entries remain unloaded. Ordered by position
   */
  async list(options: {
      offset: number;
      limit: number;
    }): Promise<Array<Pick<LorebookFields, "position" | "name">>> {
    const startedAt = Date.now();
    lorebookLog.debug("lorebook.list start", {
      offset: options.offset,
      limit: options.limit,
    });
    const books = await settingUtils.listLorebooks(this.ctx.db, options);
    lorebookLog.debug("lorebook.list done", {
      count: books.length,
      ms: Date.now() - startedAt,
    });
    return books;
  }

  /**
   * Read full lorebook by position
   */
  async read(position: number): Promise<LorebookFields> {
    const startedAt = Date.now();
    lorebookLog.debug("lorebook.read start", { position });
    const fields = await settingUtils.readLorebook(this.ctx.db, position);
    lorebookLog.debug("lorebook.read done", {
      position,
      ms: Date.now() - startedAt,
    });
    return fields;
  }

  /**
   * Update lorebook by position
   */
  async update(position: number, patch: LorebookUpdate): Promise<void> {
    const startedAt = Date.now();
    lorebookLog.debug("lorebook.update start", {
      position,
      patchKeys: Object.keys(patch),
    });
    await settingUtils.updateLorebook(
      this.ctx.db,
      position,
      patch,
      this.ctx.setCurrentRevision,
    );
    lorebookLog.debug("lorebook.update done", {
      position,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Appends an empty book and returns its position
   */
  async create(name: string): Promise<number> {
    const startedAt = Date.now();
    lorebookLog.debug("lorebook.create start", { name });
    const position = await settingUtils.createLorebook(
      this.ctx.db,
      name,
      this.ctx.setCurrentRevision,
    );
    lorebookLog.debug("lorebook.create done", {
      position,
      ms: Date.now() - startedAt,
    });
    return position;
  }

  /**
   * Delete lorebook at position
   */
  async delete(position: number): Promise<void> {
    const startedAt = Date.now();
    lorebookLog.debug("lorebook.delete start", { position });
    await settingUtils.deleteLorebook(
      this.ctx.db,
      position,
      this.ctx.setCurrentRevision,
    );
    lorebookLog.debug("lorebook.delete done", {
      position,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Move lorebook from one position to another
   */
  async move(position: number, to: number): Promise<void> {
    const startedAt = Date.now();
    lorebookLog.debug("lorebook.move start", { position, to });
    await settingUtils.moveLorebook(
      this.ctx.db,
      position,
      to,
      this.ctx.setCurrentRevision,
    );
    lorebookLog.debug("lorebook.move done", {
      position,
      to,
      ms: Date.now() - startedAt,
    });
  }

}
