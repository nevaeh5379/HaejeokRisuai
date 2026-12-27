<script lang="ts">
    import { BanIcon, BookIcon, FlagIcon, ImageIcon, PaperclipIcon, SmileIcon } from "@lucide/svelte";
    import * as m from "src/paraglide/messages";
    import { alertConfirm, alertError, alertInput, alertNormal } from "src/ts/gui/alert";
    import { hubURL } from "src/ts/realm/hub";
    import { type hubType } from "src/ts/realm/hubCatalog";
    import { downloadRisuHub, getRealmInfo } from "src/ts/character/cards/hub";
    
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import RealmLicense from "./RealmLicense.svelte";
    import MultiLangDisplay from "../GUI/MultiLangDisplay.svelte";
    import { tooltip } from "src/ts/gui/tooltip";
    import { addBlockedRealmCreator } from "src/ts/realm/realmBlocking";

    interface Props {
        openedData: hubType | null;
        onBlock?: (creatorId: string) => void;
    }

    let { openedData = $bindable(), onBlock = () => {} }: Props = $props();

    const settingsKeys = ["hideAllImages"] as const;
    const settingsDefaults = { hideAllImages: false };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    const settings = $derived({
        ...settingsDefaults,
        ...(settingsQuery.data ?? {}),
    });

</script>


{#if openedData}
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div class="top-0 left-0 z-[920] fixed w-full h-full bg-black/50 flex justify-center items-center text-textcolor" role="button" tabindex="0" onclick={() => {
    openedData = null
}}>
    <div class="p-6 max-w-full bg-darkbg rounded-md flex flex-col gap-4 w-2xl overflow-y-auto max-h-full">
        <div class="w-full flex flex-col">
            <h1 class="text-2xl font-bold max-w-full overflow-hidden whitespace-nowrap text-ellipsis">{openedData.name}</h1>
            {#if openedData.authorname}
                <span class="text-borderc">Made by {openedData.authorname}</span>
            {/if}
            {#if openedData.original}
                <button class="text-blue-400 text-start" onclick={() => {
                    const original = openedData?.original
                    if(!original){
                        return
                    }
                    openedData = null
                    void getRealmInfo(original)
                }}>Forked</button>
            {/if}
            <div class="flex justify-start gap-4 mt-4">
                {#if settings.hideAllImages}
                    <div class="h-36 w-36 rounded-md bg-darkbutton flex items-center justify-center text-textcolor2">
                        <span class="text-4xl">?</span>
                    </div>
                {:else}
                    <img class="h-36 w-36 rounded-md object-top object-cover" alt={openedData.name} src={`${hubURL}/resource/` + openedData.img}>
                {/if}
                <MultiLangDisplay value={openedData.desc} markdown={true} />
            </div>
            <RealmLicense license={openedData.license}/>

            <div class="flex justify-start gap-2  mt-2">
                {#each openedData.tags as tag, i (tag + "-" + i)}
                    <div class="text-xs p-1 text-blue-400">{tag}</div>
                {/each}
            </div>
            <div class="flex flex-wrap w-full flex-row gap-1 mt-2">
                <span class="text-textcolor2" use:tooltip={m.popularityLevelDesc()}>
                    {m.popularityLevel().replace('{}', openedData.download.toString())}
                </span>
                
                <div class="border-l-selected border-l ml-1 mr-1"></div>
                {#if openedData.hasEmotion}
                    <button class="text-textcolor2 hover:text-green-500 transition-colors" onclick={() => {
                        alertNormal("This character includes emotion images")
                    }}><SmileIcon /></button>
                {/if}
                {#if openedData.hasAsset}
                    <button class="text-textcolor2 hover:text-green-500 transition-colors" onclick={() => {
                        alertNormal("This character includes additional Assets")
                    }}><ImageIcon /></button>
                {/if}
                {#if openedData.hasLore}
                    <button class="text-textcolor2 hover:text-green-500 transition-colors" onclick={() => {
                        alertNormal("This character includes lorebook")
                    }}><BookIcon /></button>
                {/if}
            </div>

        </div>

        <div class="flex flex-row-reverse gap-2">
            {#if openedData.creator}
                <button class="text-textcolor2 hover:text-red-500" use:tooltip={m.blockRealmCreator()} onclick={async (e) => {
                    e.stopPropagation()
                    const data = openedData
                    if(!data){
                        return
                    }
                    const creatorId = data.creator
                    if(!creatorId){
                        return
                    }
                    const creatorName = data.authorname ?? data.creatorName ?? creatorId
                    const conf = await alertConfirm(m.blockRealmCreatorConfirm().replace('{{creator}}', creatorName))
                    if(!conf){
                        return
                    }
                    const sql = await getSqlStorage()
                    const current = (await sql.setting.get("blockedRealmCreators")) ?? []
                    await sql.setting.set(
                        "blockedRealmCreators",
                        addBlockedRealmCreator(
                            current,
                            { id: creatorId, name: creatorName },
                        ),
                    )
                    onBlock(creatorId)
                    openedData = null
                    alertNormal(m.realmCreatorBlockedSuccess())
                }}>
                    <BanIcon />
                </button>
            {/if}
            <button class="text-textcolor2 hover:text-red-500" onclick={(async (e) => {
                e.stopPropagation()
                const data = openedData
                if(!data){
                    return
                }
                const conf = await alertConfirm('Report this character?')
                if(conf){
                    const report = await alertInput('Write a report text that would be sent to the admin (for copywrite issues, use email)')
                    try {
                        const da = await fetch(hubURL + '/hub/report', {
                            method: "POST",
                            body: JSON.stringify({
                                id: data.id,
                                report: report
                            })
                        })
                        alertNormal(await da.text())
                    } catch (error) {
                        void alertError(error)
                    }
                }
            })}>
                <FlagIcon />
            </button>
            <button class="text-textcolor2 hover:text-green-500" onclick={(async (e) => {
                e.stopPropagation()
                const data = openedData
                if(!data){
                    return
                }
                await navigator.clipboard.writeText(`https://realm.risuai.net/character/${data.id}`)
                alertNormal(m.clipboardSuccess())
            })}>
                <PaperclipIcon />
            </button>
            <button class="bg-selected hover:ring-3 grow p-2 font-bold rounded-md mr-2" onclick={() => {
                const data = openedData
                if(!data){
                    return
                }
                void downloadRisuHub(data.id, { creator: data.creator })
                openedData = null
            }}>
                Chat
            </button>
            
        </div>
    </div>
</div>
{/if}
