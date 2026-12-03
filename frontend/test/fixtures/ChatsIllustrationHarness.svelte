<script lang="ts">
    import Chats from 'src/lib/ChatScreens/Chats.svelte'
    import { charactersState } from "src/ts/storage/sql/characterStorage.svelte";import type { character } from '@risuai/protocol/domain/legacy/character.ts';let { initialCharacter }: { initialCharacter: character } = $props()
    const initial = () => initialCharacter
    let currentCharacter = $state(initial())
    let characters = $state([initial()])
    charactersState.list = characters

    export function hydrate(next: character) {
        currentCharacter = next
        characters[0] = currentCharacter
    }
</script>

<Chats messages={currentCharacter.chats[0].message} {currentCharacter}
    currentUsername="User" userIcon="" hideButtons={true}
    targetCharacterIndex={0} targetChatIndex={0} />
