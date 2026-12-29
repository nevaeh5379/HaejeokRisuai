<script lang="ts">
    import { untrack } from 'svelte'
    import Chats from 'src/lib/ChatScreens/Chats.svelte'
    import type { character } from '@risuai/protocol/domain/legacy/character.ts';
    import type { Message } from '@risuai/protocol/domain/database.ts';
    let { initialCharacter }: { initialCharacter: character } = $props()
    let currentCharacter = $state(untrack(() => initialCharacter))

    export function hydrate(next: character) {
        currentCharacter = next
    }

    const messages = $derived<Message[]>(
        currentCharacter.chats[0].message.map((msg, index) => ({
            ...msg,
            id: msg.chatId ?? `harness-${index}`,
            otherUser: msg.otherUser ?? false,
            disabled: msg.disabled ?? false,
            isComment: msg.isComment ?? false,
        }))
    )
</script>

<Chats {messages}
    currentUsername="User" userIcon="" hideButtons={true}
    targetCharacterIndex={0} targetChatIndex={0} />