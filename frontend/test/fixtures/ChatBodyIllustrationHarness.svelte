<script lang="ts">
    import ChatBody from 'src/lib/ChatScreens/ChatBody.svelte'
    import type { Message } from '@risuai/protocol/domain/database.ts'
    import { appSettings } from "src/ts/storage/sql/settingsStorage.svelte";
    let { initialMessage }: { initialMessage: Message } = $props()
    const getInitialMessage = () => initialMessage
    let message = $state(getInitialMessage())
    let root = $state<HTMLDivElement>()
    let chatTarget = $state({ characterId: 'character', chatId: 'chat' })
    let settings = appSettings

    export function setMessage(next: Message) {
        message = next
        chatTarget = { ...chatTarget }
    }

    export function setImageSettings(width: number, hidden: boolean) {
        settings.illustration = { ...settings.illustration, displayWidth: width }
        settings.hideAllImages = hidden
    }
</script>

<div bind:this={root}>
    <ChatBody sourceMessage={message} msgDisplay={message.data} bodyRoot={root}
        {chatTarget}
        role="char" modelShortName="" translated={false} translating={false} retranslate={false} />
</div>