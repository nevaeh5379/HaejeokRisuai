<script lang="ts">
    import ChatBody from 'src/lib/ChatScreens/ChatBody.svelte'
    import type { Message } from '@risuai/protocol/domain/database.ts'
    import { DEFAULT_ILLUSTRATION_SETTINGS } from "@risuai/protocol/src/illustration.ts";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    let { initialMessage }: { initialMessage: Message } = $props()
    const getInitialMessage = () => initialMessage
    let message = $state(getInitialMessage())
    let root = $state<HTMLDivElement>()
    let chatTarget = $state({ characterId: 'character', chatId: 'chat' })

    export function setMessage(next: Message) {
        message = next
        chatTarget = { ...chatTarget }
    }

    export async function setImageSettings(width: number, hidden: boolean) {
        const sql = await getSqlStorage()
        const illustration = await sql.setting.get("illustration")
        await sql.setting.set("illustration", {
            ...DEFAULT_ILLUSTRATION_SETTINGS,
            ...illustration,
            displayWidth: width,
        })
        await sql.setting.set("hideAllImages", hidden)
    }
</script>

<div bind:this={root}>
    <ChatBody sourceMessage={message} msgDisplay={message.data} bodyRoot={root}
        {chatTarget}
        role="char" modelShortName="" translated={false} translating={false} retranslate={false} />
</div>