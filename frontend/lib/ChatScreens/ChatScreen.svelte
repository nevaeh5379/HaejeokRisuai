<script lang="ts">
    import { getCustomBackground } from "../../ts/util/util";
    import { getEmotion } from "../../ts/character/emotion";
    
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { MobileGUI, selectedCharID } from "../../ts/core/stores.svelte";
    import { CharEmotion } from "../../ts/character/stores.svelte";
    import ResizeBox from './ResizeBox.svelte'
    import DefaultChatScreen from "./DefaultChatScreen.svelte";
    import defaultWallpaper from '../../etc/bg.jpg'
    import ChatList from "../Others/ChatList.svelte";
    import TransitionImage from "./TransitionImage.svelte";
    import BackgroundDom from "./BackgroundDom.svelte";
    import SideBarArrow from "../UI/GUI/SideBarArrow.svelte";
    import ModuleChatMenu from "../Setting/Pages/Module/ModuleChatMenu.svelte";
    import { chatTabsStore } from 'src/ts/chat/chatTabs.svelte';

    interface Props {
        detached?: boolean;
    }

    let { detached = false }: Props = $props();
    let openChatList = $state(false)
    let openModuleList = $state(false)

    const settingsKeys = [
        "textScreenColor",
        "textBorder",
        "textScreenRounded",
        "textScreenBorder",
        "customBackground",
        "theme",
        "waifuWidth",
        "waifuWidth2",
        "classicMaxWidth",
    ] as const;
    const settingsDefaults = {
        customBackground: "",
        theme: "default",
        waifuWidth: 100,
        waifuWidth2: 100,
        classicMaxWidth: false,
    };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    const appSettings = $derived({
        ...settingsDefaults,
        ...(settingsQuery.data ?? {}),
    });
    const currentCharacterQuery = createSqlQuery({
        domains: ["character"],
        query: async (): Promise<{
            viewScreen: "emotion" | "none" | "imggen";
            type: "character" | "group";
            inlayViewScreen?: boolean;
        } | null> => {
            const chaId = activeSelection.chaId;
            if (!chaId) return null;
            const sql = await getSqlStorage();
            const fields = await sql.character.read(chaId, "viewScreen", "type", "inlayViewScreen");
            return {
                viewScreen: fields.viewScreen,
                type: fields.type,
                inlayViewScreen: fields.inlayViewScreen,
            };
        },
    });
    const currentCharacter = $derived(currentCharacterQuery.data ?? null);

    const wallPaper = `background: url(${defaultWallpaper})`
    const externalStyles = $derived(
            ("background: " + (appSettings.textScreenColor ? (appSettings.textScreenColor + '80') : "rgba(0,0,0,0.8)") + ';\n')
        +   (appSettings.textBorder ? "text-shadow: -1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000, 1px 1px 0 #000;" : '')
        +   (appSettings.textScreenRounded ? "border-radius: 2rem; padding: 1rem;" : '')
        +   (appSettings.textScreenBorder ? `border: 0.3rem solid ${appSettings.textScreenBorder};` : '')
    )
    let bgImg= $state('')
    let lastBg = $state('')
    /**
     * Reloads the custom background image whenever the setting value changes.
     *
     * 설정 값이 바뀔 때마다 커스텀 배경 이미지를 다시 불러옵니다.
     */
    async function refreshCustomBackground() {
        const customBackground = appSettings.customBackground
        if(customBackground !== lastBg){
            lastBg = customBackground
            bgImg = await getCustomBackground(customBackground)
        }
    }
    $effect.pre(() => {
        void refreshCustomBackground();
    });

    let splitRatio = $state(0.5)
    let splitContainer: HTMLDivElement | undefined = $state()
    let draggingSplit = $state(false)
    let splitColumns = $derived(
        chatTabsStore.groups.length > 1
            ? `minmax(0, ${splitRatio}fr) 4px minmax(0, ${1 - splitRatio}fr)`
            : 'minmax(0, 1fr)'
    )

    function startSplitDrag(event: PointerEvent){
        if($MobileGUI || chatTabsStore.groups.length < 2) return
        draggingSplit = true
        event.preventDefault()
    }

    function moveSplitDrag(event: PointerEvent){
        if(!draggingSplit || !splitContainer) return
        const rect = splitContainer.getBoundingClientRect()
        if(rect.width <= 0) return
        splitRatio = Math.max(0.2, Math.min(0.8, (event.clientX - rect.left) / rect.width))
    }

    function stopSplitDrag(){
        draggingSplit = false
    }
</script>

<svelte:window onpointermove={moveSplitDrag} onpointerup={stopSplitDrag} onpointercancel={stopSplitDrag} />

{#if detached}
    <div class="grow h-full min-w-0 relative flex flex-col">
        <BackgroundDom />
        <div style={bgImg} class="grow min-h-0 w-full min-w-0">
            <div
                bind:this={splitContainer}
                class="h-full w-full min-w-0 grid"
                style:grid-template-columns={splitColumns}
                class:select-none={draggingSplit}
            >
                {#each chatTabsStore.groups as group, index (group.id)}
                    {#if index > 0}
                        <div
                            role="separator"
                            aria-orientation="vertical"
                            aria-label="Resize chat split"
                            class="h-full cursor-col-resize bg-darkborderc hover:bg-textcolor2 transition-colors z-20"
                            class:bg-textcolor2={draggingSplit}
                            onpointerdown={startSplitDrag}
                        ></div>
                    {/if}
                    <div class="h-full min-w-0 overflow-hidden">
                        <DefaultChatScreen
                            groupId={group.id}
                            allowSplit={!$MobileGUI}
                            bind:openChatList
                            bind:openModuleList
                        />
                    </div>
                {/each}
            </div>
        </div>
    </div>
{:else if appSettings.theme === 'waifu'}
    <div class="grow h-full flex justify-center relative" style="{bgImg.length < 4 ? wallPaper : bgImg}">
        <SideBarArrow />
        <BackgroundDom />
        {#if $selectedCharID >= 0}
            {#if currentCharacter && currentCharacter.viewScreen !== 'none'}
                <div class="h-full mr-10 flex justify-end halfw" style:width="{42 * (appSettings.waifuWidth2 / 100)}rem">
                    <TransitionImage classType="waifu" src={getEmotion($CharEmotion, 'plain')}/>
                </div>
            {/if}
        {/if}
        <div class="h-full w-2xl" style:width="{42 * (appSettings.waifuWidth / 100)}rem" class:halfwp={$selectedCharID >= 0 && currentCharacter?.viewScreen !== 'none'}>
            <DefaultChatScreen customStyle={`${externalStyles}backdrop-filter: blur(4px);`} bind:openChatList bind:openModuleList/>
        </div>
    </div>
{:else if appSettings.theme === 'waifuMobile'}
    <div class="grow h-full relative" style={bgImg.length < 4 ? wallPaper : bgImg}>
        <SideBarArrow />
        <BackgroundDom />
        <div class="w-full absolute z-10 bottom-0 left-0"
            class:per33={$selectedCharID >= 0 && currentCharacter?.viewScreen !== 'none'}
            class:h-full={!($selectedCharID >= 0 && currentCharacter?.viewScreen !== 'none')}
        >
            <DefaultChatScreen customStyle={`${externalStyles}backdrop-filter: blur(4px);`} bind:openChatList bind:openModuleList/>
        </div>
        {#if $selectedCharID >= 0}
            {#if currentCharacter && currentCharacter.viewScreen !== 'none'}
                <div class="h-full w-full absolute bottom-0 left-0 max-w-full">
                    <TransitionImage classType="mobile" src={getEmotion($CharEmotion, 'plain')}/>
                </div>
            {/if}
        {/if}
    </div>
{:else}
    <div class="rs-classic-chat-workspace grow h-full min-w-0 relative justify-center flex">
        <SideBarArrow />
        <div class="rs-classic-chat-layers h-full w-full min-w-0 flex justify-center">
            <BackgroundDom />
            <div style={bgImg} class="h-full w-full min-w-0" class:max-w-6xl={appSettings.classicMaxWidth}>
                {#if $selectedCharID >= 0}
                    {#if currentCharacter && currentCharacter.viewScreen !== 'none' && (currentCharacter.type === 'group' || (!currentCharacter.inlayViewScreen))}
                        <ResizeBox />
                    {/if}
                {/if}
                <div
                    bind:this={splitContainer}
                    class="h-full w-full min-w-0 grid"
                    style:grid-template-columns={splitColumns}
                    class:select-none={draggingSplit}
                >
                    {#each chatTabsStore.groups as group, index (group.id)}
                        {#if index > 0}
                            <div
                                role="separator"
                                aria-orientation="vertical"
                                aria-label="Resize chat split"
                                class="h-full cursor-col-resize bg-darkborderc hover:bg-textcolor2 transition-colors z-20"
                                class:bg-textcolor2={draggingSplit}
                                onpointerdown={startSplitDrag}
                            ></div>
                        {/if}
                        <div class="h-full min-w-0 overflow-hidden">
                            <DefaultChatScreen
                                customStyle={bgImg.length > 2 ? `${externalStyles}`: ''}
                                groupId={group.id}
                                reserveSidebarSpace={index === 0}
                                allowSplit={!$MobileGUI}
                                bind:openChatList
                                bind:openModuleList
                            />
                        </div>
                    {/each}
                </div>
            </div>
        </div>
    </div>
{/if}
{#if openChatList}
    <ChatList close={() => {openChatList = false}}/>
{:else if openModuleList}
    <ModuleChatMenu close={() => {openModuleList = false}}/>
{/if}

<style>
    .halfw{
        max-width: calc(50% - 5rem);
    }
    .halfwp{
        max-width: calc(50% - 5rem);
    }
    .per33{
        height: 33.333333%;
    }
</style>
