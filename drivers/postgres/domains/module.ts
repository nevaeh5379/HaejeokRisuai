import {
  Module,
  type ModuleFields,
  type ModuleUpdate,
} from "../../../shared/protocol/domain/module.ts";
import * as moduleUtils from "../utils/module.ts";
import { type ISqlStorageDomain, namespaceLogger, type PostgresDomainContext } from "./shared.ts";

const moduleLog = namespaceLogger("module");

/**
 * PostgreSQL `ModuleStorage` implementation conforming to `ISqlStorage["module"]`.
 * `ISqlStorage["module"]` 계약을 구현하는 PostgreSQL `ModuleStorage` 클래스입니다.
 */

export class ModuleStorage implements ISqlStorageDomain<"module"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Creates a handle without querying or checking existence
   */
  ref(id: string): Module {
    return new Module(
      id,
      () => this.read(id),
      (patch) => this.update(id, patch),
    );
  }

  /**
   * Checks existence; rejects if missing
   */
  async load(id: string): Promise<Module> {
    const startedAt = Date.now();
    moduleLog.debug("module.load start", { id });
    await moduleUtils.assertModuleExists(this.ctx.db, id);
    moduleLog.debug("module.load done", { id, ms: Date.now() - startedAt });
    return this.ref(id);
  }

  /**
   * Read full module fields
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
   * 여러 ID의 전체 모듈 필드를 일괄 조회합니다.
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
   * Update module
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
   * Create module
   */
  async create(name: string): Promise<Module> {
    const startedAt = Date.now();
    moduleLog.debug("module.create start", { name });
    const id = await moduleUtils.createModule(
      this.ctx.db,
      name,
      this.ctx.setCurrentRevision,
    );
    moduleLog.debug("module.create done", {
      id,
      ms: Date.now() - startedAt,
    });
    return this.ref(id);
  }

  /**
   * Delete module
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
   * Count total modules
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
   * Ordered by position then ID; scripts, lore and assets are read only if requested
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
   * Move module to new position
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
