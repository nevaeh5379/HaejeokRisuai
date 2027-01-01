<script lang="ts">

  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { z } from "zod";
  import { formatJsonText } from "src/ts/boundaries/jsonFormat";
  import { get } from "svelte/store";
  import type { OpenAIChat } from "@risuai/chat-core/types.ts";
    import TextInput from "../UI/GUI/TextInput.svelte";
    import NumberInput from "../UI/GUI/NumberInput.svelte";
    import Button from "../UI/GUI/Button.svelte";
    import { getRequestLog } from "src/ts/core/globalApi.svelte";
    import { alertMd, alertWait } from "src/ts/gui/alert";
    import Accordion from "../UI/Accordion.svelte";
    import { getCharToken, getChatToken } from "src/ts/tokenizer/tokenizer";
    import { tokenizePreset } from "src/ts/process/chat/prompt";

    
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { loadChatMessages } from "src/ts/storage/sql/messagePersistence";
import { CHARACTER_KEYS, type CharacterFields } from "@risuai/protocol/domain/character.ts";
import { v4 } from "uuid";
    import TextAreaInput from "../UI/GUI/TextAreaInput.svelte";
    import { HardDriveUploadIcon, PlusIcon, TrashIcon } from "@lucide/svelte";
    import { selectSingleFile } from "src/ts/util/util";
    import { doingChat, previewFormated, previewBody, sendChat } from "src/ts/process/index.svelte";
    import SelectInput from "../UI/GUI/SelectInput.svelte";
    import { applyChatTemplate, chatTemplates } from "src/ts/process/templates/chatTemplate";
    import OptionInput from "../UI/GUI/OptionInput.svelte";
  import { loadLoreBookV3Prompt } from "src/ts/process/lorebook/lorebook.svelte";
  import { getModules } from "src/ts/process/modules/modules";

    let previewMode = $state('chat')
    let previewJoin = $state('yes')
    let instructType = $state('chatml')
    let instructCustom = $state('')

    function isDoingChat(): boolean {
        return get(doingChat)
    }

    function getRoleLabel(role: OpenAIChat["role"]): string {
        switch (role) {
            case "function": return "📐 Function"
            case "user": return "😐 User"
            case "system": return "⚙️ System"
            case "assistant": return "✨ Assistant"
            default: return "🤔 Unknown role"
        }
    }

    function formatCodeBlock(text: string): string {
        return '```\n' + text.replaceAll('```', '\\`\\`\\`') + '\n```\n'
    }

    function formatPromptBlock(body: string): string {
        return '```json\n' + formatJsonText(body).replaceAll('```', '\\`\\`\\`') + '\n```\n'
    }

    function joinSameRoleMessages(messages: OpenAIChat[]): OpenAIChat[] {
        const result: OpenAIChat[] = []
        let latestRole = ''
        for (const message of messages) {
            if (message.role === latestRole) {
                const previous = result[result.length - 1]
                previous.content += '\n' + message.content
            } else {
                result.push(message)
                latestRole = message.role
            }
        }
        return result
    }

    function formatFormattedMessages(messages: OpenAIChat[]): string {
        let md = ''
        for (const current of messages) {
            md += '### ' + getRoleLabel(current.role) + '\n'
            const modals = current.multimodals
            if (modals && modals.length > 0) {
                md += `> ${modals.length} non-text content(s) included\n`
            }
            if (current.thoughts && current.thoughts.length > 0) {
                md += `> ${current.thoughts.length} thought(s) included\n`
            }
            if (current.cachePoint) {
                md += '> Cache point\n'
            }
            md += formatCodeBlock(current.content)
        }
        return md
    }

    const preview = async () => {
        if (isDoingChat()) {
            return false
        }
        alertWait("Loading...")
        await sendChat(-1, {
            preview: previewJoin !== 'prompt',
            previewPrompt: previewJoin === 'prompt'
        })

        if (previewJoin === 'prompt') {
            alertMd('### Prompt\n' + formatPromptBlock(previewBody))
            return
        }

        let formated = safeStructuredClone(previewFormated)
        if (previewJoin === 'yes') {
            formated = joinSameRoleMessages(formated)
        }

        if (previewMode === 'instruct') {
            const instructed = await applyChatTemplate(formated, {
                type: instructType,
                custom: instructCustom
            })
            alertMd('### Instruction\n' + formatCodeBlock(instructed))
            return
        }

        alertMd(formatFormattedMessages(formated))
    }

    let autopilot = $state<string[]>([])

    const presetQuery = createSqlQuery({
        domains: ["preset"],
        query: async () => {
            const sql = await getSqlStorage();
            const active = await sql.preset.active.get();
            if (active) {
                const fields = await active.get("promptTemplate");
                return { ...fields, id: active.id };
            }
            const first = await sql.preset.list({ offset: 0, limit: 1 });
            if (first.length === 0) return null;
            const fields = await sql.preset.read(first[0].id, "promptTemplate");
            return { ...fields, id: first[0].id };
        },
    });
    let promptTemplate = $derived(presetQuery.data?.promptTemplate);

    const [firstCharacterKey, ...restCharacterKeys] = CHARACTER_KEYS;
    const characterReadKeys: [keyof CharacterFields, ...(keyof CharacterFields)[]] = [
        firstCharacterKey,
        ...restCharacterKeys,
    ];
    const characterQuery = createSqlQuery({
        domains: ["character"],
        query: async () => {
            const chaId = activeSelection.chaId;
            if (!chaId) return null;
            const sql = await getSqlStorage();
            return sql.character.read(chaId, ...characterReadKeys);
        },
    });

    const chatQuery = createSqlQuery({
        domains: ["chat"],
        query: async () => {
            const chatId = activeSelection.chatId;
            if (!chatId) return null;
            const sql = await getSqlStorage();
            return sql.chat.read(chatId, "scriptstate");
        },
    });
    const messagesQuery = createSqlQuery({
        domains: ["message", "chat"],
        query: async () => {
            const chatId = activeSelection.chatId;
            if (!chatId) return [];
            const sql = await getSqlStorage();
            return loadChatMessages(sql, chatId);
        },
    });
    let messages = $derived(messagesQuery.data ?? []);

    // Script variables of the active chat; edits bind to local state and are
    // persisted with a debounce so rapid edits coalesce into one write.
    let scriptstate = $state<Record<string, string | number | boolean | null> | undefined>(undefined)
    let lastScriptStateJson = "null"
    let lastHydratedChatData: { scriptstate?: Record<string, string | number | boolean | null> } | null = null
    $effect(() => {
        const chatId = activeSelection.chatId
        const data = chatQuery.data
        if (!chatId || !data) {
            scriptstate = undefined
            lastScriptStateJson = "null"
            lastHydratedChatData = null
            return
        }
        if (data === lastHydratedChatData) return
        lastHydratedChatData = data
        scriptstate = data.scriptstate ? structuredClone($state.snapshot(data.scriptstate)) : undefined
        lastScriptStateJson = JSON.stringify(scriptstate ?? null)
    })
    $effect(() => {
        const chatId = activeSelection.chatId
        if (!chatId) return
        const json = JSON.stringify(scriptstate ?? null)
        if (json === lastScriptStateJson) return
        lastScriptStateJson = json
        const timer = setTimeout(() => {
            const current = scriptstate ?? null
            lastScriptStateJson = JSON.stringify(current)
            void (async () => {
                const chatId = activeSelection.chatId
                if (!chatId) return
                const sql = await getSqlStorage()
                await sql.chat.update(chatId, {
                    scriptstate: current ? structuredClone($state.snapshot(current)) : undefined,
                })
            })()
        }, 400)
        return () => clearTimeout(timer)
    })
    let autopilotIndices = $derived(autopilot.map((value, index) => {
        void value
        return index
    }))
</script>

<Accordion styled name="Variables">
    <div class="rounded-md border border-darkborderc grid grid-cols-2 gap-2 p-2">
        {#if scriptstate && Object.keys(scriptstate).length > 0}
            {#each Object.keys(scriptstate) as key (key)}
                <span>{key}</span>
                {#if typeof scriptstate[key] === "object"}
                    <div class="p-2 text-center">Object</div>
                {:else if typeof scriptstate[key] === "string"}
                    <TextInput bind:value={scriptstate[key]} />
                {:else if typeof scriptstate[key] === "number"}
                    <NumberInput bind:value={scriptstate[key]} />
                {/if}
            {/each}
        {:else}
            <div class="p-2 text-center">No variables</div>
        {/if}
    </div>
</Accordion>

<Accordion styled name="Tokens">
    <div class="rounded-md border border-darkborderc grid grid-cols-2 gap-2 p-2">
        {#await getCharToken(characterQuery.data)}
            <span>Character Persistant</span>
            <div class="p-2 text-center">Loading...</div>
            <span>Character Dynamic</span>
            <div class="p-2 text-center">Loading...</div>
        {:then token}
            <span>Character Persistant</span>
            <div class="p-2 text-center">{token.persistant} Tokens</div>
            <span>Character Dynamic</span>
            <div class="p-2 text-center">{token.dynamic} Tokens</div>
        {/await}
        {#await getChatToken({ message: messages })}
            <span>Current Chat</span>
            <div class="p-2 text-center">Loading...</div>
        {:then token}
            <span>Current Chat</span>
            <div class="p-2 text-center">{token} Tokens</div>
        {/await}
        {#if promptTemplate}
            {#await tokenizePreset(promptTemplate)}
                <span>Prompt Template</span>
                <div class="p-2 text-center">Loading...</div>
            {:then token}
                <span>Prompt Template</span>
                <div class="p-2 text-center">{token} Tokens</div>
            {/await}
        {/if}
    </div>
    <span class="text-sm text-textcolor2">This is a estimate. The actual token count may be different.</span>
</Accordion>

<Accordion styled name="Autopilot">
    <div class="flex flex-col p-2 border border-darkborderc rounded-md">
        {#each autopilotIndices as i (i)}
            <TextAreaInput bind:value={autopilot[i]} />
        {/each}
    </div>
    <div class="flex justify-end">
        <button class="text-textcolor2 hover:text-textcolor" onclick={() => {
            autopilot.pop()
            autopilot = autopilot
        }}>
            <TrashIcon />
        </button>

        <button class="text-textcolor2 hover:text-textcolor" onclick={() => {
            autopilot.push('')
            autopilot = autopilot
        }}>
            <PlusIcon />
        </button>

        <button class="text-textcolor2 hover:text-textcolor" onclick={async () => {
            const selected = await selectSingleFile([
                'txt', 'csv', 'json'
            ])
            if(!selected){
                return
            }
            const file = new TextDecoder().decode(selected.data)
            if(selected.name.endsWith('.json')){
                try {
                    const result = z.array(z.string()).safeParse(JSON.parse(file))
                    if(result.success){
                        autopilot = result.data
                    }
                } catch {
                    // ignore invalid JSON file
                }
            }
            if(selected.name.endsWith('.csv')){
                autopilot = file.split('\n').map(x => {
                    return x.replace(/\r/g, '')
                        .replace(/\\n/g, '\n')
                        .replace(/\\t/g, '\t')
                        .replace(/\\r/g, '\r')
                })
            }
            if(selected.name.endsWith('.txt')){
                autopilot = file.split('\n')
            }
        }}>
            <HardDriveUploadIcon />
        </button>
    </div>
    <Button className="mt-2" onclick={async () => {
        if($doingChat){
            return
        }
        const sql = await getSqlStorage()
        for(let i=0;i<autopilot.length;i++){
            const chatId = activeSelection.chatId
            if (!chatId) return
            const message = {
                chatId: v4(),
                illustrations: [],
                role: 'user' as const,
                data: autopilot[i],
                saying: '',
                time: Date.now(),
                generationInfo: {},
                promptInfo: {},
                name: '',
                otherUser: false,
                disabled: false,
                isComment: false,
            }
            await sql.message.create(chatId, message)
            if(isDoingChat()){
                return
            }
            await sendChat(i);
            messagesQuery.refresh()
        }
    }}>Run</Button>
</Accordion>


<Accordion styled name="Preview Prompt">
    <span>Type</span>
    <SelectInput bind:value={previewMode}>
        <OptionInput value="chat">Chat</OptionInput>
        <OptionInput value="instruct">Instruct</OptionInput>
    </SelectInput>
    {#if previewMode === 'instruct'}
        <span>Instruction Type</span>
        <SelectInput bind:value={instructType}>
            {#each Object.keys(chatTemplates) as template (template)}
                <OptionInput value={template}>{template}</OptionInput>
            {/each}
            <OptionInput value="jinja">Custom Jinja</OptionInput>
        </SelectInput>
        {#if instructType === 'jinja'}
            <span>Custom Jinja</span>
            <TextAreaInput bind:value={instructCustom} />
        {/if}
    {/if}
    <span>Join</span>
    <SelectInput bind:value={previewJoin}>
        <OptionInput value="yes">With Join</OptionInput>
        <OptionInput value="no">Without Join</OptionInput>
        <OptionInput value="prompt">As Request</OptionInput>
    </SelectInput>
    <Button className="mt-2" onclick={() => { void preview() }}>Run</Button>
</Accordion>

<Accordion styled name="Preview Lorebook">
    <Button className="mt-2" onclick={async () => {
        const lorebookResult = await loadLoreBookV3Prompt()
        const html = `
        ${lorebookResult.actives.map((v) => {
            return `## ${v.source}\n\n\`\`\`\n${v.prompt}\n\`\`\`\n`
        }).join('\n')}
        `.trim()
        alertMd(html)
    }}>Test Lore</Button>
    <Button className="mt-2" onclick={async () => {
        const lorebookResult = await loadLoreBookV3Prompt()
        const html = `
        <table>
            <thead>
                <tr>
                    <th>Key</th>
                    <th>Source</th>
                </tr>
            </thead>
            <tbody>
                ${lorebookResult.matchLog.map((v) => {
                    return `<tr>
                        <td><pre>${v.activated.trim()}</pre></td>
                        <td><pre>${v.source.trim()}</pre></td>
                    </tr>`
                }).join('\n')}
            </tbody>
        </table>
        `.trim()
        alertMd(html)
    }}>Match Sources</Button>
</Accordion>

<Button className="mt-2" onclick={async () => {
    const modules = await getModules()
    const html = `
    ${modules.map((v) => {
        return `## ${v.name}\n\n\`\`\`\n${v.description}\n\`\`\`\n`
    }).join('\n')}
    `.trim()
    alertMd(html)
}}>Preview Module</Button>

<Button className="mt-2" onclick={() => {
    alertMd(getRequestLog())
}}>Request Log</Button>