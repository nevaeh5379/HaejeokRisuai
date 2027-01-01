import { randomUuid } from "../kysely/binaryEncoding.ts";
import { insertOrdered, type CreateRows, type WriteTables } from "../../common/writes/records.ts";
import {
  Module,
  type ModuleFields,
  type ModuleUpdate,
} from "../../../shared/protocol/domain/module.ts";
import * as moduleUtils from "../utils/module.ts";
import { writeBatch, type ISqlStorageDomain, namespaceLogger, type PostgresDomainContext } from "./shared.ts";

const moduleLog = namespaceLogger("module");

/**
 * PostgreSQL `ISqlStorage["module"]` implementation.
 * PostgreSQL `ISqlStorage["module"]` 구현체다.
 */

export class ModuleStorage implements ISqlStorageDomain<"module"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Creates a handle without querying or checking existence.
   * 조회나 존재 확인 없이 핸들을 생성한다.
   */
  ref(id: string): Module {
    return new Module(
      id,
      () => this.read(id),
      (patch) => this.update(id, patch),
    );
  }

  /**
   * Checks existence and returns a handle; rejects if missing.
   * 존재를 확인해 핸들을 반환하며, 없으면 거부한다.
   */
  async load(id: string): Promise<Module> {
    const startedAt = Date.now();
    moduleLog.debug("module.load start", { id });
    await moduleUtils.assertModuleExists(this.ctx.db, id);
    moduleLog.debug("module.load done", { id, ms: Date.now() - startedAt });
    return this.ref(id);
  }

  /**
   * Reads full module fields.
   * 전체 모듈 필드를 읽는다.
   */
  async read(id: string): Promise<ModuleFields> {
    const startedAt = Date.now();
    moduleLog.debug("module.read start", { id });
    const fields = await moduleUtils.readModule(this.ctx.db, id);
    moduleLog.debug("module.read done", {
      id,
      ms: Date.now() - startedAt,
    });
    return fields;
  }

  /**
   * Batch-reads full module fields for multiple IDs.
   * 여러 ID의 전체 모듈 필드를 일괄 조회한다.
   */
  async readMany(ids: readonly string[]): Promise<ModuleFields[]> {
    const startedAt = Date.now();
    moduleLog.debug("module.readMany start", { count: ids.length });
    const items = await moduleUtils.readManyModules(this.ctx.db, ids);
    moduleLog.debug("module.readMany done", {
      count: items.length,
      ms: Date.now() - startedAt,
    });
    return items;
  }

  /**
   * Updates a module.
   * 모듈을 수정한다.
   */
  async update(id: string, patch: ModuleUpdate): Promise<void> {
    const startedAt = Date.now();
    moduleLog.debug("module.update start", {
      id,
      patchKeys: Object.keys(patch),
    });
    await moduleUtils.updateModule(
      this.ctx.db,
      id,
      patch,
      this.ctx.setCurrentRevision,
    );
    moduleLog.debug("module.update done", {
      id,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Creates a module.
   * 모듈을 생성한다.
   */
  async create(name: string, initial?: ModuleUpdate): Promise<Module> {
    const id = initial?.id ?? randomUuid();
    await this.createMany([{ ...initial, name, id }]);
    return this.ref(id);
  }

  /** Creates records under a single revision. 단일 리비전에서 레코드를 일괄 생성한다. */
  async createMany(rows: CreateRows<"module">): Promise<void> {
    if (rows.length === 0) return;
    await writeBatch(this.ctx, "module:create", async trx => {
      await insertOrdered(trx.$pickTables<keyof WriteTables>(), "system.module_records", rows,
        ({ id = randomUuid(), ...fields }, position) =>
          moduleUtils.insertModuleInTrx(trx, id, position, {
            description: "", lorebook: [], regex: [], cjs: "", trigger: [], ...fields,
          }));
    });
  }


  /**
   * Deletes a module.
   * 모듈을 삭제한다.
   */
  async delete(id: string): Promise<void> {
    const startedAt = Date.now();
    moduleLog.debug("module.delete start", { id });
    await moduleUtils.deleteModule(this.ctx.db, id, this.ctx.setCurrentRevision);
    moduleLog.debug("module.delete done", {
      id,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Counts total modules.
   * 전체 모듈 수를 반환한다.
   */
  async count(): Promise<number> {
    const startedAt = Date.now();
    moduleLog.debug("module.count start");
    const count = await moduleUtils.countModules(this.ctx.db);
    moduleLog.debug("module.count done", {
      count,
      ms: Date.now() - startedAt,
    });
    return count;
  }

  /**
   * Lists modules ordered by position then ID; scripts, lore, and assets load only when requested.
   * 위치·ID 순으로 모듈을 조회한다. 스크립트·로어·에셋은 요청 시에만 읽는다.
   */
  async list<K extends keyof ModuleFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<
      Array<Pick<ModuleFields, K> & { id: string; position: number }>
    > {
    const startedAt = Date.now();
    moduleLog.debug("module.list start", {
      offset: options.offset,
      limit: options.limit,
      keys,
    });
    const items = await moduleUtils.listModules(this.ctx.db, options, keys);
    moduleLog.debug("module.list done", {
      count: items.length,
      ms: Date.now() - startedAt,
    });
    return items;
  }

  /**
   * Moves a module to a new position.
   * 모듈을 새 위치로 이동한다.
   */
  async move(id: string, position: number): Promise<void> {
    const startedAt = Date.now();
    moduleLog.debug("module.move start", { id, position });
    await moduleUtils.moveModule(
      this.ctx.db,
      id,
      position,
      this.ctx.setCurrentRevision,
    );
    moduleLog.debug("module.move done", {
      id,
      position,
      ms: Date.now() - startedAt,
    });
  }

}
