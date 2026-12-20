<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import { language } from "src/lang";
  import { NoteSource } from "src/ts/chat/authorNote";
  import { AuthorNoteEditor } from "src/ts/chat/authorNoteEditor";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { AuthorNoteError } from "@risuai/protocol/src/authorNotes.ts";
  import { getAuthorNoteDefaultText } from "src/ts/util/util";
  import { alertConfirm, alertInput } from "src/ts/gui/alert";
  import TextAreaInput from "../UI/GUI/TextAreaInput.svelte";
  type AuthorNoteListItem = { id: string; name: string; updatedAt: number };
  let { chatId }: { chatId: string } = $props();
  let notes = $state<readonly AuthorNoteListItem[]>([]);
  let editor = $state.raw<AuthorNoteEditor | null>(null);
  let version = $state(0);
  let inputText = $state("");
  let localNote = $state("");
  let defaultNoteText = $state("");
  $effect(() => { inputText = draft; });
  $effect(() => {
    let cancelled = false;
    void getAuthorNoteDefaultText().then((text) => {
      if (!cancelled) defaultNoteText = text;
    });
    return () => { cancelled = true; };
  });
  let error = $state("");
  let busy = $state(false);
  let selection = $state("local");
  let disposed = false;
  const draft = $derived.by(() => { version; return editor?.draft ?? ""; });
  const saveError = $derived.by(() => { version; return editor?.error; });
  const editorReady = $derived.by(() => { version; return editor?.isReady ?? false; });
  const buttonClass = "rounded bg-darkbutton px-3 py-1 text-textcolor hover:bg-selected disabled:opacity-50";
  async function loadNoteList(): Promise<AuthorNoteListItem[]> {
    const storage = await getSqlStorage();
    return storage.authorNote.list({ offset: 0, limit: 1000 }, "name", "updatedAt");
  }
  async function load() {
    busy = true;
    try {
      const storage = await getSqlStorage();
      const [noteList, chatFields] = await Promise.all([
        storage.authorNote.list({ offset: 0, limit: 1000 }, "name", "updatedAt"),
        storage.chat.read(chatId, "note", "globalAuthorNoteId"),
      ]);
      notes = noteList;
      localNote = chatFields.note ?? "";
      if (disposed) return;
      const source = NoteSource.get(chatFields);
      selection = source.mode === "local" ? "local" : notes.some((note) => note.id === source.noteId) ? source.noteId : "__none__";
      if (selection !== "local" && selection !== "__none__") {
        let note = null;
        try {
          note = await storage.authorNote.load(selection);
        } catch (err) {
          if (!(err instanceof AuthorNoteError && err.code === "missing")) throw err;
        }
        if (note && !disposed) { editor = new AuthorNoteEditor(note, () => version++); const loading = editor; await loading.load(); if (disposed) await loading.detach(); }
      }
    } catch (e) { error = String(e); }
    finally { busy = false; }
  }
  async function action(task: () => Promise<void>) {
    busy = true; error = "";
    try { await task(); } catch (e) { error = String(e); } finally { busy = false; }
  }
  async function switchTo(id: string) {
    await editor?.flush();
    await editor?.detach(); editor = null;
    await NoteSource.set(chatId, id === "local" ? { mode: "local" } : { mode: "global", noteId: id });
    await load();
  }
  async function saveLocalNote() {
    const storage = await getSqlStorage();
    await storage.chat.update(chatId, { note: localNote });
  }
  $effect(() => { chatId; untrack(() => void load()); });
  onDestroy(() => { disposed = true; if (editor) void editor.detach(); });
</script>

<div class="flex min-h-0 flex-1 flex-col gap-2 text-textcolor">
  <select class="rounded border border-borderc bg-bgcolor p-2" aria-label={language.authorNote} value={selection} disabled={busy} onchange={(event) => { const id = event.currentTarget.value; event.currentTarget.value = selection; void action(() => switchTo(id)); }}>
    <option value="local">{language.globalAuthorNote.local}</option>
    {#each notes as note (note.id)}
      <option value={note.id}>{note.id === '__none__' ? language.none : note.name}</option>
    {/each}
  </select>
  <div class="flex flex-wrap gap-2">
    <button class={buttonClass} disabled={busy} onclick={() => action(async () => {
      await editor?.flush();
      const name = await alertInput(language.globalAuthorNote.name);
      if (name == null || name === '') return;
      const storage = await getSqlStorage();
      const note = await storage.authorNote.create(name);
      await switchTo(note.id);
    })}>{language.globalAuthorNote.create}</button>
    {#if selection !== 'local' && selection !== '__none__'}
      <button class={buttonClass} disabled={busy} onclick={() => action(async () => {
        const name = await alertInput(language.globalAuthorNote.name);
        if (name == null || name === '') return;
        const storage = await getSqlStorage();
        await storage.authorNote.update(selection, { name });
        notes = await loadNoteList();
      })}>{language.globalAuthorNote.rename}</button>
      <button class={buttonClass} disabled={busy} onclick={() => action(async () => {
        if (!(await alertConfirm(language.globalAuthorNote.deleteConfirm))) return;
        await editor?.flush();
        const storage = await getSqlStorage();
        await storage.authorNote.delete(selection);
        await editor?.detach(); editor = null;
        await switchTo('__none__');
      })}>{language.delete}</button>
    {/if}
  </div>
  {#if selection === 'local'}
    <TextAreaInput height="full" className="flex-1 min-h-0" highlight autocomplete="off" bind:value={localNote} onInput={() => void saveLocalNote()} placeholder={defaultNoteText} />
  {:else if selection !== '__none__' && editor && editorReady}
    <div class="flex min-h-0 flex-1" inert={busy}>
      <TextAreaInput height="full" className="flex-1 min-h-0" highlight autocomplete="off" bind:value={inputText} onInput={() => editor?.input(inputText)} placeholder={defaultNoteText} />
    </div>
  {/if}
  {#if saveError}
    <div role="alert" class="rounded border border-draculared p-2">
      <p>{language.globalAuthorNote.saveFailed}</p>
      <div class="mt-2 flex flex-wrap gap-2">
        <button class={buttonClass} onclick={() => action(async () => { if (await alertConfirm(language.globalAuthorNote.discardConfirm)) await editor?.reload(); })}>{language.globalAuthorNote.reload}</button>
        <button class={buttonClass} onclick={() => action(async () => { if (await alertConfirm(language.globalAuthorNote.overwriteConfirm)) await editor?.overwrite(); })}>{language.globalAuthorNote.overwrite}</button>
        <button class={buttonClass} onclick={() => { error = ''; }}>{language.cancel}</button>
      </div>
    </div>
  {/if}
  {#if error}<p role="alert" class="text-draculared">{error}</p>{/if}
</div>
