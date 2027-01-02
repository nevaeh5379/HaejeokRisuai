<script lang="ts">
    import { untrack } from 'svelte'
    import Chats from 'src/lib/ChatScreens/Chats.svelte'
    import type { character } from '@risuai/protocol/domain/legacy/character.ts';
    let { initialCharacter }: { initialCharacter: character } = $props()
    let currentCharacter = $state(untrack(() => initialCharacter))

    export function hydrate(next: character) {
        currentCharacter = next
    }
</script>

<Chats messages={currentCharacter.chats[0].message.map((m) => ({
    illustrations: [],
    role: m.role,
    data: m.data,
    saying: m.saying ?? "",
    chatId: m.chatId ?? "",
    time: m.time ?? 0,
    generationInfo: m.generationInfo ?? {},
    promptInfo: m.promptInfo ?? {},
    name: m.name ?? "",
    otherUser: m.otherUser ?? false,
    disabled: m.disabled ?? false,
    isComment: m.isComment ?? false,
}))}
    currentUsername="User" userIcon="" hideButtons={true}
    targetCharacterIndex={0} targetChatIndex={0} />