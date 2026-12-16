import type { PersonaFields } from "@risuai/protocol/domain/persona.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { getSqlStorage, hasSqlStorage } from "./sqlStorageFactory";
import { onStorageChanged } from "./storageEvents.svelte";

/**
 * Lightweight reactive read mirror of the currently active persona (and
 * optionally the currently chat-bound persona). Holds no full persona list and
 * owns no write path; all writes go directly through {@link ISqlStorage.persona}.
 */
export const activePersonaState = $state<{
  active: PersonaFields | null;
  boundById: Record<string, PersonaFields>;
}>({
  active: null,
  boundById: {},
});

let refreshInFlight: Promise<void> | null = null;

/**
 * Loads the active persona fields directly from {@link ISqlStorage.persona}.
 *
 * @param storage - Optional SQL storage instance; resolves singleton if omitted.
 */
export async function refreshActivePersona(
  storage?: ISqlStorage,
): Promise<PersonaFields | null> {
  const sql = storage ?? (hasSqlStorage() ? await getSqlStorage() : null);
  if (!sql) return activePersonaState.active;

  const task = (async () => {
    try {
      const handle = await sql.persona.active.get();
      if (handle) {
        activePersonaState.active = await handle.get();
      } else {
        const first = await sql.persona.list(
          { offset: 0, limit: 1 },
          "name",
          "icon",
          "personaPrompt",
          "note",
          "largePortrait",
        );
        activePersonaState.active = first[0] ?? null;
      }
      // Re-fetch any currently cached bound personas so edits stay fresh.
      const boundIds = Object.keys(activePersonaState.boundById);
      if (boundIds.length > 0) {
        const nextBound: Record<string, PersonaFields> = {};
        for (const id of boundIds) {
          try {
            nextBound[id] = await sql.persona.read(id);
          } catch {
            // Deleted bound persona is dropped from the cache.
          }
        }
        activePersonaState.boundById = nextBound;
      }
    } catch {
      // Storage may not be initialized yet during early boot.
    }
  })();

  refreshInFlight = task;
  await task;
  if (refreshInFlight === task) refreshInFlight = null;
  return activePersonaState.active;
}

/**
 * Ensures a chat-bound persona is loaded into the lightweight bound cache for
 * synchronous template/macro reads.
 *
 * @param personaId - Persisted persona identifier.
 */
export async function ensureBoundPersonaLoaded(
  personaId: string | undefined,
): Promise<PersonaFields | null> {
  if (!personaId) return null;
  const cached = activePersonaState.boundById[personaId];
  if (cached) return cached;
  if (!hasSqlStorage()) return null;
  try {
    const sql = await getSqlStorage();
    const fields = await sql.persona.read(personaId);
    activePersonaState.boundById[personaId] = fields;
    return fields;
  } catch {
    return null;
  }
}

/**
 * Synchronously looks up a persona by ID from the active or bound cache.
 *
 * @param personaId - Persisted persona identifier.
 */
export function getCachedPersonaById(
  personaId: string | undefined,
): PersonaFields | null {
  if (!personaId) return null;
  if (activePersonaState.active?.id === personaId) {
    return activePersonaState.active;
  }
  const bound = activePersonaState.boundById[personaId];
  if (bound) return bound;
  // Trigger lazy background load for next reactive pass.
  void ensureBoundPersonaLoaded(personaId);
  return null;
}

onStorageChanged("persona", () => {
  return refreshActivePersona();
});
