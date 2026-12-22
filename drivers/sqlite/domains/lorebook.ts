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
 * PostgreSQL `ISqlStorage["lorebook"]` implementation.
 * PostgreSQL `ISqlStorage["lorebook"]` 구현체다.
 */
export class LorebookStorage implements ISqlStorageDomain<"lorebook"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Counts total global lorebooks.
   * 전체 전역 로어북 수를 반환한다.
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
   * Lists book names ordered by position without loading entries.
   * 항목을 로드하지 않고 위치순으로 로어북 이름을 조회한다.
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
   * Reads a full lorebook by position.
   * 위치로 전체 로어북을 읽는다.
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
   * Updates a lorebook by position.
   * 위치로 로어북을 수정한다.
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
   * Appends an empty book and returns its position.
   * 빈 로어북을 끝에 추가하고 위치를 반환한다.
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
   * Deletes the lorebook at the given position.
   * 지정한 위치의 로어북을 삭제한다.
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
   * Moves a lorebook from one position to another.
   * 로어북을 다른 위치로 이동한다.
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
