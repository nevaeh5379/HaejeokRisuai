import {
  Persona,
  type PersonaFields,
  type PersonaUpdate,
} from "../../../shared/protocol/domain/persona.ts";
import * as settingUtils from "../utils/setting.ts";
import { type ISqlStorageDomain, namespaceLogger, type PostgresDomainContext } from "./shared.ts";

const personaLog = namespaceLogger("persona");

/**
 * PostgreSQL `ISqlStorage["persona"]` implementation.
 * PostgreSQL `ISqlStorage["persona"]` 구현체다.
 */

export class PersonaStorage implements ISqlStorageDomain<"persona"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Creates a handle without querying or checking existence.
   * 조회나 존재 확인 없이 핸들을 생성한다.
   */
  ref(id: string): Persona {
    return new Persona(
      id,
      () => this.read(id),
      (patch) => this.update(id, patch),
    );
  }

  /**
   * Checks existence and returns a handle; rejects if missing.
   * 존재를 확인해 핸들을 반환하며, 없으면 거부한다.
   */
  async load(id: string): Promise<Persona> {
    const startedAt = Date.now();
    personaLog.debug("persona.load start", { id });
    await settingUtils.assertPersonaExists(this.ctx.db, id);
    personaLog.debug("persona.load done", { id, ms: Date.now() - startedAt });
    return this.ref(id);
  }

  /**
   * Reads all fields of a persona.
   * 페르소나의 모든 필드를 읽는다.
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
   * Updates persona fields.
   * 페르소나 필드를 수정한다.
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
   * Creates a new persona.
   * 새 페르소나를 생성한다.
   */
  async create(name: string, initial?: PersonaUpdate): Promise<Persona> {
    const startedAt = Date.now();
    personaLog.debug("persona.create start", { name });
    const id = await settingUtils.createPersona(
      this.ctx.db,
      name,
      initial,
      this.ctx.setCurrentRevision,
    );
    personaLog.debug("persona.create done", {
      id,
      ms: Date.now() - startedAt,
    });
    return this.ref(id);
  }

  /**
   * Deletes a persona.
   * 페르소나를 삭제한다.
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
   * Counts total personas.
   * 전체 페르소나 수를 반환한다.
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
   * Lists personas ordered by position then ID; icons and embedded modules load only when requested.
   * 위치·ID 순으로 페르소나를 조회한다. 아이콘과 내장 모듈은 요청 시에만 읽는다.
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
   * Moves a persona to a new position.
   * 페르소나를 새 위치로 이동한다.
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
     * Gets the active persona.
     * 현재 활성 페르소나를 조회한다.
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
     * Sets the active persona.
     * 현재 활성 페르소나를 설정한다.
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
