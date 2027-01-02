<script lang="ts">
  import { onBoundaryError } from "@risuai/protocol/boundaries/error.ts";
  import { onMount } from "svelte";
  import * as m from "src/paraglide/messages";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { alertError } from "src/ts/gui/alert";
  let enabled = $state(false);
  let ready = $state(false);
  onMount(() => {
    void getSqlStorage()
      .then((storage) => storage.authorNote.scriptWrite.get())
      .then((value) => { enabled = value; ready = true; })
      .catch(onBoundaryError((e) => alertError(e.message)));
  });
</script>
<label class="my-3 flex items-center gap-2 text-textcolor">
  <input type="checkbox" checked={enabled} disabled={!ready} onchange={async (event) => {
    const value = event.currentTarget.checked;
    event.currentTarget.checked = enabled;
    ready = false;
    try {
      const storage = await getSqlStorage();
      await storage.authorNote.scriptWrite.set(value);
      enabled = value;
    }
    catch (e) { void alertError(String(e)); }
    finally { ready = true; }
  }} />
  {m.globalAuthorNote_allowScriptWrite()}
</label>
