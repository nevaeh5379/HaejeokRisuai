import {
  Persona,
  type PersonaFields,
  type PersonaUpdate,
} from "../../../shared/protocol/domain/persona.ts";
import * as settingUtils from "../utils/setting.ts";
import { type ISqlStorageDomain, namespaceLogger, type PostgresDomainContext } from "./shared.ts";

const personaLog = namespaceLogger("persona");

/**
 * PostgreSQL `PersonaStorage` implementation conforming to `ISqlStorage["persona"]`.
 * `ISqlStorage["persona"]` 계약을 구현하는 PostgreSQL `PersonaStorage` 클래스입니다.
 */

export class PersonaStorage implements ISqlStorageDomain<"persona"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Creates a handle without querying or checking existence
   */
  ref(id: string): Persona {
    return new Persona(
      id,
      () => this.read(id),
      (patch) => this.update(id, patch),
    );
  }

  /**
   * Checks existence; rejects if missing
   */
  async load(id: string): Promise<Persona> {
    const startedAt = Date.now();
    personaLog.debug("persona.load start", { id });
    await settingUtils.assertPersonaExists(this.ctx.db, id);
    personaLog.debug("persona.load done", { id, ms: Date.now() - startedAt });
    return this.ref(id);
  }

  /**
   * Read all fields of a persona
   */
  async read(id: string): Promise<PersonaFields> {
    const startedAt = Date.now();
    personaLog.debug("persona.read start", { id });
    const fields = await settingUtils.readPersona(this.ctx.db, id);
    personaLog.debug("persona.read done", {
      id,
      ms: Date.now() - startedAt,
    });
    return fields;
  }

  /**
   * Update persona fields
   */
  async update(id: string, patch: PersonaUpdate): Promise<void> {
    const startedAt = Date.now();
    personaLog.debug("persona.update start", {
      id,
      patchKeys: Object.keys(patch),
    });
    await settingUtils.updatePersona(
      this.ctx.db,
      id,
      patch,
      this.ctx.setCurrentRevision,
    );
    personaLog.debug("persona.update done", {
      id,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Create a new persona
   */
  async create(name: string): Promise<Persona> {
    const startedAt = Date.now();
    personaLog.debug("persona.create start", { name });
    const id = await settingUtils.createPersona(
      this.ctx.db,
      name,
      this.ctx.setCurrentRevision,
    );
    personaLog.debug("persona.create done", {
      id,
      ms: Date.now() - startedAt,
    });
    return this.ref(id);
  }

  /**
   * Delete a persona
   */
  async delete(id: string): Promise<void> {
    const startedAt = Date.now();
    personaLog.debug("persona.delete start", { id });
    await settingUtils.deletePersona(this.ctx.db, id, this.ctx.setCurrentRevision);
    personaLog.debug("persona.delete done", {
      id,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Count total personas
   */
  async count(): Promise<number> {
    const startedAt = Date.now();
    personaLog.debug("persona.count start");
    const count = await settingUtils.countPersonas(this.ctx.db);
    personaLog.debug("persona.count done", {
      count,
      ms: Date.now() - startedAt,
    });
    return count;
  }

  /**
   * Ordered by position then ID; no icon or embedded module is read unless requested
   */
  async list<K extends keyof PersonaFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<
      Array<Pick<PersonaFields, K> & { id: string; position: number }>
    > {
    const startedAt = Date.now();
    personaLog.debug("persona.list start", {
      offset: options.offset,
      limit: options.limit,
      keys,
    });
    const items = await settingUtils.listPersonas(this.ctx.db, options, keys);
    personaLog.debug("persona.list done", {
      count: items.length,
      ms: Date.now() - startedAt,
    });
    return items;
  }

  /**
   * Move persona to new position
   */
  async move(id: string, position: number): Promise<void> {
    const startedAt = Date.now();
    personaLog.debug("persona.move start", { id, position });
    await settingUtils.movePersona(
      this.ctx.db,
      id,
      position,
      this.ctx.setCurrentRevision,
    );
    personaLog.debug("persona.move done", {
      id,
      position,
      ms: Date.now() - startedAt,
    });
  }

  readonly active = {
    /**
     * Get currently selected active persona
     */
    get: async (): Promise<Persona | null> => {
      const startedAt = Date.now();
      personaLog.debug("persona.active.get start");
      const activeId = await settingUtils.getActivePersonaId(this.ctx.db);
      personaLog.debug("persona.active.get done", {
        id: activeId ?? null,
        ms: Date.now() - startedAt,
      });
      return activeId ? this.ref(activeId) : null;
    },

    /**
     * Set currently selected active persona
     */
    set: async (id: string): Promise<void> => {
      const startedAt = Date.now();
      personaLog.debug("persona.active.set start", { id });
      await settingUtils.setActivePersonaId(
        this.ctx.db,
        id,
        this.ctx.setCurrentRevision,
      );
      personaLog.debug("persona.active.set done", {
        id,
        ms: Date.now() - startedAt,
      });
    },
  };

}
