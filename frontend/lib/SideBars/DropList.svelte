<script>
    import { ChevronDown, ChevronUp } from "@lucide/svelte";
    import * as m from "../../paraglide/messages";

    const formatingMap = {
        main: m.formating_main,
        jailbreak: m.formating_jailbreak,
        chats: m.formating_chats,
        lorebook: m.formating_lorebook,
        globalNote: m.formating_globalNote,
        authorNote: m.formating_authorNote,
        lastChat: m.formating_lastChat,
        description: m.formating_description,
        personaPrompt: m.formating_personaPrompt,
        plain: m.formating_plain,
        memory: m.formating_memory,
        postEverything: m.formating_postEverything
    };

    /** @type {{list?: any}} */
    let { list = $bindable([]) } = $props();
</script>

<div class="list flex flex-col rounded-md  border border-selected">
    {#each list as n, i}
        <div class="w-full h-10 flex items-center">
            <span class="ml-2 grow">{formatingMap[n]?.() ?? ""}</span>
            <button class="mr-1" onclick={() => {
                if(i !== 0){
                    let tempList = list
                    const temp = tempList[i]
                    tempList[i] = tempList[i-1]
                    tempList[i-1] = temp
                    list = tempList
                }
                else{
                    let tempList = list
                    const temp = tempList[i]
                    tempList[i] = tempList[i+1]
                    tempList[i+1] = temp
                    list = tempList
                }
            }}><ChevronUp /></button>
            <button class="mr-1" onclick={() => {
                if(i !== (list.length - 1)){
                    let tempList = list
                    const temp = tempList[i]
                    tempList[i] = tempList[i+1]
                    tempList[i+1] = temp
                    list = tempList
                }
                else{
                    let tempList = list
                    const temp = tempList[i]
                    tempList[i] = tempList[i-1]
                    tempList[i-1] = temp
                    list = tempList
                }
            }}><ChevronDown /></button>
        </div>
        {#if i !== (list.length - 1)}
            <div class="border-t w-full border-selected"></div>
        {/if}
    {/each}
</div>