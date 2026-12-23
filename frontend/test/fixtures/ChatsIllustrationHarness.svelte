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

<Chats messages={currentCharacter.chats[0].message}
    currentUsername="User" userIcon="" hideButtons={true}
    targetCharacterIndex={0} targetChatIndex={0} />