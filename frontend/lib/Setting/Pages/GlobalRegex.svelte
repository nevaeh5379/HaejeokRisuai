<script lang="ts">
    import { DownloadIcon, HardDriveUploadIcon, PlusIcon } from "@lucide/svelte";
    import { language } from "src/lang";
    import Help from "src/lib/Others/Help.svelte";
    
    import { exportRegex, importRegex } from "src/ts/process/scripts";
    import RegexList from "src/lib/SideBars/Scripts/RegexList.svelte";
    import { createSettingsQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import type { customscript } from "@risuai/protocol/domain/database.ts";
    import { untrack } from "svelte";

    const settingsQuery = createSettingsQuery(
        ["globalscript"] as const,
        { globalscript: [] },
    );
    let globalscript = $state<customscript[]>([]);
    let hydrated = $state(false);
    let lastPersistedJson = "";
    let pendingWrites = 0;

    $effect(() => {
        if (!settingsQuery.loaded) return;
        const incoming = settingsQuery.values.globalscript ?? [];
        const incomingJson = JSON.stringify(incoming) ?? "";
        if (!untrack(() => hydrated)) {
            globalscript = incoming.map((script) => ({ ...script }));
            lastPersistedJson = incomingJson;
            hydrated = true;
            return;
        }
        if (pendingWrites > 0) return;
        const localJson = untrack(() => JSON.stringify(globalscript) ?? "");
        if (incomingJson !== localJson) {
            globalscript = incoming.map((script) => ({ ...script }));
            lastPersistedJson = incomingJson;
        }
    });

    $effect(() => {
        if (!hydrated) return;
        const json = JSON.stringify(globalscript) ?? "";
        if (json === lastPersistedJson) return;
        lastPersistedJson = json;
        const snapshot = globalscript.map((script) => ({ ...script }));
        pendingWrites += 1;
        void getSqlStorage()
            .then((sql) => sql.setting.set("globalscript", snapshot))
            .finally(() => {
                pendingWrites -= 1;
            });
    });
</script>
<h2 class="mb-2 text-2xl font-bold mt-2">{language.globalRegexScript} <Help key="regexScript" /></h2>
<RegexList bind:value={globalscript} />
<div class="text-textcolor2 mt-2 flex gap-2">
    <button class="font-medium cursor-pointer hover:text-green-500" onclick={() => {
        globalscript = [
            ...globalscript,
            {
                comment: "",
                in: "",
                out: "",
                type: "editinput"
            },
        ];
    }}><PlusIcon /></button>
    <button class="font-medium cursor-pointer hover:text-green-500" onclick={() => {
        exportRegex(globalscript)
    }}><DownloadIcon /></button>
    <button class="font-medium cursor-pointer hover:text-green-500" onclick={async () => {
        globalscript = await importRegex(globalscript.map((script) => ({ ...script })))
    }}><HardDriveUploadIcon /></button>
</div>