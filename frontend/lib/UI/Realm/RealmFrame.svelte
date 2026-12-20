<script lang="ts">
    import { alertMd, alertRisuServiceTOS } from "src/ts/gui/alert";
    import { shareRealmCardData } from "src/ts/realm/realm";
    import { downloadPreset } from "../../../ts/storage/presets/presetService";
    
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { ShowRealmFrameStore } from "src/ts/core/stores.svelte";
    import { sleep } from "src/ts/util/util";
    import { onDestroy, onMount } from "svelte";

    const close =  () => {
        $ShowRealmFrameStore = ''
    }
    let iframe = $state<HTMLIFrameElement | null>(null)
    let loadingStage = $state(0)
    let pongGot = false

    const activeCharacterQuery = createSqlQuery({
        domains: ["character"],
        query: async () => {
            const chaId = activeSelection.chaId
            if (!chaId) return null
            try {
                const sql = await getSqlStorage()
                return await sql.character.read(chaId, "type", "realmId")
            } catch {
                return null
            }
        },
    })

    const pmfunc = async (e:MessageEvent) => {
        if(e.data.type === 'filedata' && e.data.success){
            loadingStage = 2
        }
        if(e.data.type === 'pong'){
            pongGot = true
        }
        if(e.data.type === 'close'){
            close()
        }
        if(e.data.type === 'success'){
            alertMd(`## Upload Success\n\nYour character has been uploaded to Realm successfully.\n\n${"```\nhttps://realm.risuai.net/character/" +  e.data.id + "\n```"}`)
            if($ShowRealmFrameStore.startsWith('preset') || $ShowRealmFrameStore.startsWith('module')){
                //TODO, add preset edit
            }
            else {
                const chaId = activeSelection.chaId
                if (chaId) {
                    try {
                        const sql = await getSqlStorage()
                        const fields = await sql.character.read(chaId, "type")
                        if (fields.type === 'character') {
                            loadingStage = 0
                            await sql.character.update(chaId, { realmId: e.data.id })
                        }
                    } catch {
                        // Ignore non-character or missing selections.
                    }
                }
            }
            close()
        }
    }

    const waitPing = async () => {
        const frame = iframe
        if(frame){
            while(!pongGot){
                frame.contentWindow?.postMessage({
                    type: 'ping'
                }, '*')
                await sleep(300)
            }
        }
    }

    onMount(async () => {
        if (!(await alertRisuServiceTOS())) {
            close()
            return
        }

        window.addEventListener('message', pmfunc)

        let data:{
            data: ArrayBuffer,
            name: ArrayBuffer
        }

        const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
            return new Uint8Array(bytes).buffer
        }
        
        if($ShowRealmFrameStore.startsWith('preset')){
            const predata = await downloadPreset(Number($ShowRealmFrameStore.split(':')[1]), 'return')
            const encodedPredata = predata.buf
            if (!encodedPredata) return
            const encodedPredataName = new TextEncoder().encode(predata.data.name + '.risup')
            data = {
                data: toArrayBuffer(encodedPredata),
                name: toArrayBuffer(encodedPredataName)
            }
        }
        else if($ShowRealmFrameStore.startsWith('module')){
            const sql = await getSqlStorage()
            const total = await sql.module.count()
            const catalog = total > 0
                ? await sql.module.list(
                    { offset: 0, limit: total },
                    "name",
                    "description",
                    "namespace",
                    "folderId",
                    "hideIcon",
                    "icon",
                    "mcp",
                    "subModel",
                    "lowLevelAccess",
                    "subModelRequestRules",
                )
                : []
            const entry = catalog[Number($ShowRealmFrameStore.split(':')[1])]
            if (!entry) return
            const { position: _entryPosition, ...entryData } = entry
            let predata = entryData
            try {
                const { position: _position, ...module } = await sql.module.read(entry.id)
                predata = module
            } catch {
                // Fall back to the catalog entry when the full module cannot be read.
            }
            const encodedPredata = new TextEncoder().encode(JSON.stringify({
                ...predata,
                type: 'risuModule'
            }))
            const encodedPredataName = new TextEncoder().encode(predata.name + '.json')
            data = {
                data: toArrayBuffer(encodedPredata),
                name: toArrayBuffer(encodedPredataName)
            }
        }
        else{
            data = await shareRealmCardData()
        }

        if(iframe){
            const frame = iframe
            await waitPing()
            loadingStage = 1
            frame.contentWindow?.postMessage({
                type: 'filedata',
                buf: [data.data, data.name]
            }, '*', [data.data, data.name])
        }
    })

    const getUrl = () => {
        const url = new URL('https://realm.risuai.net/upload')
        if($ShowRealmFrameStore.startsWith('preset') || $ShowRealmFrameStore.startsWith('module')){
            //TODO, add preset edit
        }
        else {
            const activeCharacter = activeCharacterQuery.data
            if(activeCharacter?.type === 'character' && activeCharacter.realmId){
                url.searchParams.set('edit', activeCharacter.realmId)
                url.searchParams.set('edit-type', 'normal')
            }
        }
        url.hash = 'noLayout'
        return url.toString()
    }

    onDestroy(() => {
        window.removeEventListener('message', pmfunc)
    })
</script>

<div class="top-0 left-0 z-[930] fixed w-full h-full flex flex-col justify-center items-center text-textcolor bg-white">
    <div class="bg-darkbg border-b border-b-darkborderc w-full flex p-2">
        <h1 class="text-2xl font-bold max-w-full overflow-hidden whitespace-nowrap text-ellipsis">Upload to Realm</h1>
        <button class="text-textcolor text-lg hover:text-red-500 ml-auto" onclick={close}>&times;</button>
    </div>
    {#if loadingStage < 1}
    <div class="w-full flex justify-center items-center p-4 flex-1">
        <div class="loadmove"></div>
    </div>
    {/if}
    <iframe bind:this={iframe}
        src={getUrl()}
        title="upload" class="w-full flex-1" class:hidden={loadingStage < 1}
></iframe>
</div>
