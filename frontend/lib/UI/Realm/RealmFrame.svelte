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
    import { SvelteURL } from "svelte/reactivity";
    import {
        isPresetOrModuleTarget,
        normalizeBytes,
        omitPosition,
        parseRealmFrameMessage,
        toArrayBuffer,
    } from "./realmFrameHelpers";

    interface FrameUploadData {
        data: ArrayBuffer;
        name: ArrayBuffer;
    }

    const close = () => {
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

    /**
     * Writes the uploaded Realm id onto the selected character row.
     * 업로드된 Realm id를 선택된 캐릭터 행에 기록합니다.
     *
     * @param realmId - Uploaded Realm character id. 업로드된 Realm 캐릭터 id입니다.
     */
    async function updateActiveCharacterRealm(realmId: string): Promise<void> {
        const chaId = activeSelection.chaId
        if (!chaId) return
        try {
            const sql = await getSqlStorage()
            await sql.character.read(chaId, "type")
            loadingStage = 0
            await sql.character.update(chaId, { realmId })
        } catch {
            // Ignore non-character or missing selections.
        }
    }

    /**
     * Handles the upload-success message, updates the active character, and closes the frame.
     * 업로드 성공 메시지를 처리하고 활성 캐릭터를 갱신한 뒤 프레임을 닫습니다.
     *
     * @param realmId - Uploaded Realm character id. 업로드된 Realm 캐릭터 id입니다.
     */
    async function handleSuccess(realmId: string): Promise<void> {
        alertMd(`## Upload Success\n\nYour character has been uploaded to Realm successfully.\n\n${"```\nhttps://realm.risuai.net/character/" + realmId + "\n```"}`)
        if (!isPresetOrModuleTarget($ShowRealmFrameStore)) {
            await updateActiveCharacterRealm(realmId)
        }
        close()
    }

    /**
     * Routes one validated iframe message to the matching loading-stage update.
     * 검증된 iframe 메시지 하나를 해당 로딩 단계 갱신으로 전달합니다.
     *
     * @param event - Incoming window message event. 수신된 window 메시지 이벤트입니다.
     */
    function handleMessage(event: MessageEvent): void {
        const message = parseRealmFrameMessage(event.data)
        if (!message) return
        switch (message.type) {
            case 'filedata':
                if (message.success) loadingStage = 2
                break
            case 'pong':
                pongGot = true
                break
            case 'close':
                close()
                break
            case 'success':
                void handleSuccess(message.id)
                break
        }
    }

    /**
     * Polls the upload iframe until it acknowledges the ping message.
     * 업로드 iframe이 ping 메시지에 응답할 때까지 폴링합니다.
     */
    const waitPing = async () => {
        const frame = iframe
        if (frame) {
            while (!pongGot) {
                frame.contentWindow?.postMessage({
                    type: 'ping'
                }, '*')
                await sleep(300)
            }
        }
    }

    /**
     * Builds the preset upload payload from the selected preset index.
     * 선택한 프리셋 인덱스로 프리셋 업로드 페이로드를 만듭니다.
     *
     * @param target - Realm frame store target string. Realm 프레임 저장소 대상 문자열입니다.
     * @returns Upload payload, or `null` when the preset bytes are unavailable. 프리셋 바이트를 사용할 수 없으면 `null`입니다.
     */
    async function loadPresetPayload(target: string): Promise<FrameUploadData | null> {
        const predata = await downloadPreset(Number(target.split(':')[1]), 'return')
        const rawBuf: unknown = predata.buf
        const encodedPredata = normalizeBytes(rawBuf)
        if (!encodedPredata) return null
        const encodedPredataName = new TextEncoder().encode(predata.data.name + '.risup')
        return {
            data: toArrayBuffer(encodedPredata),
            name: toArrayBuffer(encodedPredataName)
        }
    }

    /**
     * Builds the module upload payload from the selected module index.
     * 선택한 모듈 인덱스로 모듈 업로드 페이로드를 만듭니다.
     *
     * @param target - Realm frame store target string. Realm 프레임 저장소 대상 문자열입니다.
     * @returns Upload payload, or `null` when the module is unavailable. 모듈을 사용할 수 없으면 `null`입니다.
     */
    async function loadModulePayload(target: string): Promise<FrameUploadData | null> {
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
        const entry = catalog.at(Number(target.split(':')[1]))
        if (!entry) return null
        let predata = omitPosition(entry)
        try {
            predata = omitPosition(await sql.module.read(entry.id))
        } catch {
            // Fall back to the catalog entry when the full module cannot be read.
        }
        const encodedPredata = new TextEncoder().encode(JSON.stringify({
            ...predata,
            type: 'risuModule'
        }))
        const encodedPredataName = new TextEncoder().encode(predata.name + '.json')
        return {
            data: toArrayBuffer(encodedPredata),
            name: toArrayBuffer(encodedPredataName)
        }
    }

    /**
     * Loads the upload payload matching the current Realm frame target.
     * 현재 Realm 프레임 대상에 맞는 업로드 페이로드를 불러옵니다.
     *
     * @param target - Realm frame store target string. Realm 프레임 저장소 대상 문자열입니다.
     * @returns Upload payload, or `null` when the source is unavailable. 원본을 사용할 수 없으면 `null`입니다.
     */
    function loadUploadPayload(target: string): Promise<FrameUploadData | null> {
        if (target.startsWith('preset')) return loadPresetPayload(target)
        if (target.startsWith('module')) return loadModulePayload(target)
        return shareRealmCardData()
    }

    /**
     * Checks the service terms, transfers the upload payload, and starts the iframe flow.
     * 서비스 약관을 확인하고 업로드 페이로드를 전송한 뒤 iframe 흐름을 시작합니다.
     */
    async function initializeRealmFrame(): Promise<void> {
        if (!(await alertRisuServiceTOS())) {
            close()
            return
        }

        window.addEventListener('message', handleMessage)

        const data = await loadUploadPayload($ShowRealmFrameStore)
        if (!data) return

        if (iframe) {
            const frame = iframe
            await waitPing()
            loadingStage = 1
            frame.contentWindow?.postMessage({
                type: 'filedata',
                buf: [data.data, data.name]
            }, '*', [data.data, data.name])
        }
    }

    onMount(() => {
        void initializeRealmFrame()
    })

    const getUrl = () => {
        const url = new SvelteURL('https://realm.risuai.net/upload')
        if (isPresetOrModuleTarget($ShowRealmFrameStore)) {
            //TODO, add preset edit
        }
        else {
            const activeCharacter = activeCharacterQuery.data
            if (activeCharacter?.type === 'character' && activeCharacter.realmId) {
                url.searchParams.set('edit', activeCharacter.realmId)
                url.searchParams.set('edit-type', 'normal')
            }
        }
        url.hash = 'noLayout'
        return url.toString()
    }

    onDestroy(() => {
        window.removeEventListener('message', handleMessage)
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
