import { writable } from "svelte/store";
import type { AuthorNote } from "@risuai/protocol/domain/authorNote.ts";
import { onBoundaryError } from "@risuai/protocol/boundaries/error.ts";

/** Drafts and debounce belong to editing sessions, never to the SQL store. */
export class AuthorNoteEditor {
  draft = "";
  private saved = "";
  error: Error | null = null;
  detached = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending: Promise<void> | null = null;
  private ready = false;
  private loading: Promise<void> | null = null;
  get isReady() {
    return this.ready;
  }
  get hasUnsavedChanges() {
    return this.ready && (this.draft !== this.saved || this.pending !== null);
  }
  constructor(
    readonly note: AuthorNote,
    private readonly changed: () => void = () => undefined,
  ) {
    editors.add(this);
  }
  private notify() {
    this.changed();
    const failed: AuthorNoteEditor[] = [];
    for (const editor of editors) {
      if (editor.detached && editor.error) failed.push(editor);
    }

    failedAuthorNoteDrafts.set(failed);
  }
  load(): Promise<void> {
    const operation = this.note
      .get()
      .then(({ content }) => {
        this.draft = this.saved = content;
        this.ready = true;
        this.notify();
      })
      .finally(() => {
        this.loading = null;
      });
    this.loading = operation;
    return operation;
  }
  input(content: string) {
    this.draft = content;
    if (this.timer) clearTimeout(this.timer);
    if (!this.error) {
      this.timer = setTimeout(() => {
        this.timer = null;
        void this.flush().catch(() => undefined);
      }, 100);
    }
    this.notify();
  }
  /**
   * Cancels any pending debounce timer so a flush runs immediately.
   * 대기 중인 디바운스 타이머를 취소해 flush가 즉시 실행되도록 함.
   */
  private cancelTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
  /**
   * Starts (or reuses) the pending note save for the given draft and tracks
   * its outcome on `this.error`.
   * 주어진 초안에 대한 저장 대기를 시작(또는 재사용)하고 결과를 `this.error`에
   * 추적함.
   */
  private startPendingSave(draft: string): Promise<void> {
    return this.note
      .update({ content: draft })
      .then(() => {
        this.saved = draft;
        this.error = null;
      })
      .catch(
        onBoundaryError((error) => {
          this.error = error;
          throw this.error;
        }),
      )
      .finally(() => {
        this.pending = null;
        this.notify();
      });
  }
  async flush(force = false): Promise<void> {
    this.cancelTimer();
    if (this.loading) await this.loading.catch(() => undefined);
    if (this.pending) {
      await this.pending;
      return this.flush(force);
    }
    if (this.error && !force) throw this.error;
    if (!this.ready || (!force && this.draft === this.saved)) return;
    const draft = this.draft;
    this.pending = this.startPendingSave(draft);
    await this.pending;
    if (this.draft !== this.saved) await this.flush();
  }
  async retry() {
    this.error = null;
    this.notify();
    await this.flush();
  }
  async reload() {
    this.cancelTimer();
    if (this.pending) await this.pending.catch(() => undefined);
    const { content } = await this.note.get();
    this.draft = this.saved = content;
    this.error = null;
    this.ready = true;
    this.notify();
    if (this.detached) this.release();
  }
  async overwrite() {
    await this.flush(true);
    if (this.detached) this.release();
  }
  async detach() {
    this.detached = true;
    try {
      await this.flush();
      this.release();
    } catch {
      this.notify();
    }
  }
  /** Only call after the user explicitly confirms discarding this draft. */
  discard() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.error = null;
    this.release();
  }
  private release() {
    editors.delete(this);
    this.draft = this.saved = "";
    this.notify();
  }
}
const editors = new Set<AuthorNoteEditor>();
export const failedAuthorNoteDrafts = writable<AuthorNoteEditor[]>([]);
export async function flushAuthorNoteEditors(): Promise<void> {
  await Promise.all(Array.from(editors, (editor) => editor.flush()));
}

export function hasUnsavedAuthorNoteDrafts(): boolean {
  for (const editor of editors) if (editor.hasUnsavedChanges) return true;

  return false;
}
