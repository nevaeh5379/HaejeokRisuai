import type { RisuPersona } from "@risuai/protocol/domain/legacy/persona.ts";
import {
  PERSONA_DATA_KEYS,
  type PersonaFields,
  type PersonaUpdate,
} from "@risuai/protocol/domain/persona.ts";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { fromLegacyPersona, toLegacyPersona } from "../../legacyObjects";
import {
  LegacyCollectionSync,
  type LegacyCollectionSyncOptions,
} from "./LegacyCollectionSync";

/**
 * Legacy Plugin V3 collection synchronizer for user personas.
 * Sends only changed persona fields, reorders only moved personas, and removes
 * personas omitted from `setDatabase({ personas })`.
 *
 * 사용자 페르소나를 위한 플러그인 V3 레거시 컬렉션 동기화기. 변경된
 * 필드만 업데이트하고, 위치가 바뀐 페르소나만 이동하며, `setDatabase({ personas })`에서
 * 제외된 페르소나만 삭제함.
 */
export class PersonaCollectionSync extends LegacyCollectionSync<
  RisuPersona,
  PersonaFields,
  PersonaUpdate
> {
  protected readonly patchKeys = PERSONA_DATA_KEYS;

  constructor(options?: LegacyCollectionSyncOptions) {
    super("persona", options);
  }

  protected getId(item: RisuPersona | PersonaFields): string | undefined {
    return item.id || undefined;
  }

  protected async loadExisting(): Promise<PersonaFields[]> {
    const storage = await getSqlStorage();
    const count = await storage.persona.count();
    if (count === 0) return [];
    return await storage.persona.list(
      { offset: 0, limit: count },
      ...PERSONA_DATA_KEYS,
    );
  }

  protected toLegacy(existing: PersonaFields): RisuPersona {
    return toLegacyPersona(existing);
  }

  protected async updateItem(
    id: string,
    patch: Partial<Pick<RisuPersona, keyof PersonaUpdate & keyof RisuPersona>>,
    incoming: RisuPersona,
    existing: PersonaFields,
  ): Promise<void> {
    const storage = await getSqlStorage();
    const nextPatch: PersonaUpdate = { ...patch };
    if ("embeddedModule" in nextPatch) {
      nextPatch.embeddedModule = fromLegacyPersona(
        incoming,
        existing,
      ).embeddedModule;
    }
    await storage.persona.update(id, nextPatch);
  }

  protected shouldMove(existing: PersonaFields, index: number): boolean {
    return existing.position !== index;
  }

  protected async moveItem(id: string, index: number): Promise<void> {
    const storage = await getSqlStorage();
    await storage.persona.move(id, index);
  }

  protected async createItem(
    incoming: RisuPersona,
    index: number,
  ): Promise<string> {
    const storage = await getSqlStorage();
    const converted = fromLegacyPersona(incoming);
    const created = await storage.persona.create(converted.name);
    await created.update({
      icon: converted.icon,
      personaPrompt: converted.personaPrompt,
      note: converted.note,
      largePortrait: converted.largePortrait,
      embeddedModule: converted.embeddedModule,
    });
    await storage.persona.move(created.id, index);
    return created.id;
  }

  protected async deleteItem(id: string): Promise<void> {
    const storage = await getSqlStorage();
    await storage.persona.delete(id);
  }
}
