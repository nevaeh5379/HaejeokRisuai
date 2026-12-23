<script lang="ts">
  import { failedAuthorNoteDrafts, hasUnsavedAuthorNoteDrafts, flushAuthorNoteEditors } from "src/ts/chat/authorNoteEditor";
  import * as m from "src/paraglide/messages";
  import { alertConfirm, alertError } from "src/ts/gui/alert";
  import { onMount } from "svelte";
  import { isTauri } from "src/ts/core/platform";
  onMount(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!hasUnsavedAuthorNoteDrafts()) return;
      void flushAuthorNoteEditors().catch(() => undefined);
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    let unlisten: (() => void) | undefined;
    let disposed = false;
    if (isTauri) {
      void import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
        const current = getCurrentWindow();
        const cleanup = await current.onCloseRequested(async (event) => {
          if (!hasUnsavedAuthorNoteDrafts()) return;
          event.preventDefault();
          try { await flushAuthorNoteEditors(); await current.destroy(); }
          catch (error) { void alertError(String(error)); }
        });
        if (disposed) cleanup(); else unlisten = cleanup;
      });
    }
    return () => { disposed = true; unlisten?.(); window.removeEventListener("beforeunload", beforeUnload); };
  });
  let hidden = $state(false);
  $effect(() => { void $failedAuthorNoteDrafts; hidden = false; });
</script>
{#if $failedAuthorNoteDrafts.length}
  <div class="fixed bottom-4 right-4 z-[10000] max-w-md rounded border border-draculared bg-bgcolor p-4 text-textcolor shadow-lg" role="alert">
    {#if hidden}
      <button onclick={() => hidden = false}>{m.globalAuthorNote_unsaved()}</button>
    {:else}
      <p>{m.globalAuthorNote_saveFailed()}</p>
      {#each $failedAuthorNoteDrafts as editor (editor.note.id)}
        {#await editor.note.get() then fields}
          <p class="mt-2">{fields.name}</p>
        {:catch}
          <p class="mt-2">{editor.note.id}</p>
        {/await}
        <textarea class="mt-1 w-full bg-darkbg" readonly value={editor.draft} aria-label={m.globalAuthorNote_unsaved()}></textarea>
        <div class="flex flex-wrap gap-2">
          <button onclick={async () => { try { if (await alertConfirm(m.globalAuthorNote_discardConfirm())) await editor.reload(); } catch (e) { void alertError(String(e)); } }}>{m.globalAuthorNote_reload()}</button>
          <button onclick={async () => { try { if (await alertConfirm(m.globalAuthorNote_overwriteConfirm())) await editor.overwrite(); } catch (e) { void alertError(String(e)); } }}>{m.globalAuthorNote_overwrite()}</button>
          <button onclick={async () => { if (await alertConfirm(m.globalAuthorNote_discardDraftConfirm())) editor.discard(); }}>{m.globalAuthorNote_discard()}</button>
          <button onclick={() => hidden = true}>{m.cancel()}</button>
        </div>
      {/each}
    {/if}
  </div>
{/if}
