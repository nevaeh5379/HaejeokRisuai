import { AuthorNote, type AuthorNoteFields } from "@risuai/protocol/domain/authorNote.ts";
import { AuthorNoteError } from "@risuai/protocol/src/authorNotes.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { getSqlStorage } from "../sqlStorageFactory";
import { onStorageChanged } from "../storageEvents.svelte";

interface CachedAuthorNoteEntry {
  note: AuthorNote | null;
  fields: AuthorNoteFields | null;
}

const authorNoteCache = new Map<string, CachedAuthorNoteEntry>();
const inFlightReads = new Map<string, Promise<CachedAuthorNoteEntry>>();

/**
 * Clears the in-memory author note read cache.
 * 메모리 내 저자 노트 읽기 캐시를 비웁니다.
 */
export function invalidateAuthorNoteCache(): void {
  authorNoteCache.clear();
  inFlightReads.clear();
}

onStorageChanged("authorNote", invalidateAuthorNoteCache);

/**
 * Reads a global author note through a bounded read-through cache with
 * in-flight deduplication, avoiding per-message RPC storms when display
 * triggers or scripts evaluate across visible messages.
 * 진행 중 요청 병합이 적용된 읽기 캐시를 통해 글로벌 저자 노트를 조회하여,
 * 화면의 메시지마다 디스플레이 트리거·스크립트가 실행될 때 발생하는 RPC 폭주를
 * 방지합니다.
 *
 * @param noteId - Global author note ID. 글로벌 저자 노트 ID입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 * @returns Handle and fields, or nulls when the note is missing. 핸들과 필드이며, 없으면 null입니다.
 */
export async function getCachedAuthorNote(
  noteId: string,
  storage?: ISqlStorage,
): Promise<CachedAuthorNoteEntry> {
  const cached = authorNoteCache.get(noteId);
  if (cached) return cached;

  const existing = inFlightReads.get(noteId);
  if (existing) return existing;

  const task = (async (): Promise<CachedAuthorNoteEntry> => {
    const sql = storage ?? (await getSqlStorage());
    try {
      const fields = await sql.authorNote.read(noteId);
      const entry: CachedAuthorNoteEntry = {
        note: sql.authorNote.ref(noteId),
        fields,
      };
      // Keep cache bounded for 4GB RAM targets.
      if (authorNoteCache.size >= 32) {
        const oldest = authorNoteCache.keys().next().value;
        if (oldest !== undefined) authorNoteCache.delete(oldest);
      }
      authorNoteCache.set(noteId, entry);
      return entry;
    } catch (error) {
      if (error instanceof AuthorNoteError && error.code === "missing") {
        const missing: CachedAuthorNoteEntry = { note: null, fields: null };
        authorNoteCache.set(noteId, missing);
        return missing;
      }
      throw error;
    } finally {
      inFlightReads.delete(noteId);
    }
  })();

  inFlightReads.set(noteId, task);
  return task;
}
