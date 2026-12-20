<script lang="ts">
    import { PlusIcon, XIcon } from "@lucide/svelte";
    import * as m from "src/paraglide/messages";
    import { alertConfirm } from "src/ts/gui/alert";
import type { triggerscript } from "@risuai/protocol/domain/database.ts";
    import TextInput from "../../UI/GUI/TextInput.svelte";
    import SelectInput from "../../UI/GUI/SelectInput.svelte";
    import OptionInput from "../../UI/GUI/OptionInput.svelte";
    import NumberInput from "src/lib/UI/GUI/NumberInput.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import Help from "src/lib/Others/Help.svelte";


    interface Props {
        value: triggerscript;
        lowLevelAble?: boolean;
        onRemove?: () => void;
        onClose?: () => void;
        onOpen?: () => void;
        idx: number;
    }

    let {
        value = $bindable(),
        lowLevelAble = false,
        onRemove = () => {},
        onClose = () => {},
        onOpen = () => {},
        idx
    }: Props = $props();
    let open = $state(false)
</script>

<div class="w-full flex flex-col pt-2 mt-2 border-t border-t-selected first:pt-0 first:mt-0 first:border-0" data-risu-idx2={idx}>
    <div class="flex items-center transition-colors w-full ">
        <button class="endflex valuer border-borderc" onclick={() => {
            open = !open
            if(open){
                onOpen()
            }
            else{
                onClose()
            }
        }}>
            <span>{value.comment.length === 0 ? 'Unnamed Trigger' : value.comment}</span>
        </button>
        <button class="valuer" onclick={async () => {
            const d = await alertConfirm(m.removeConfirm() + value.comment)
            if(d){
                if(!open){
                    onClose()
                }
                onRemove()
            }
        }}>
            <XIcon />
        </button>
    </div>
    {#if open}
        <div class="seperator p-2">
            <span class="text-textcolor mt-6">{m.name()}</span>
            <TextInput size="sm" bind:value={value.comment} />
            <span class="text-textcolor mt-4">{m.type()}</span>
            <SelectInput bind:value={value.type}>
                <OptionInput value="start">{m.triggerStart()}</OptionInput>
                <OptionInput value="output">{m.triggerOutput()}</OptionInput>
                <OptionInput value="input">{m.triggerInput()}</OptionInput>
                <OptionInput value="manual">{m.triggerManual()}</OptionInput>
            </SelectInput>
            
            <span class="text-textcolor mt-4">Conditions
                <button aria-labelledby="Add Conditions" class="float-right text-textcolor2 hover:text-green-500" onclick={() => {
                    value.conditions.push({
                        type: 'value',
                        value: '',
                        operator: 'true',
                        var: ''
                    })
                    value.conditions = value.conditions

                }}><PlusIcon size={18} /></button>
            </span>
            <div class="flex flex-col px-2 py-4 border border-selected rounded-md">
                {#if value.conditions.length === 0}
                    <span class="text-textcolor2 text-sm">{m.always()}</span>
                {/if}
                {#each value.conditions as cond,i}
                    {#if i > 0}
                        <hr class="border-selected my-4" />
                    {/if}
                    <span class="text-textcolor2 text-sm">{m.type()}
                        <button aria-labelledby="Add Conditions" class="float-right text-textcolor2 hover:text-green-500" onclick={() => {
                            value.conditions.splice(i, 1)
                            value.conditions = value.conditions
        
                        }}><XIcon size={18} /></button>

                    </span>
                    <SelectInput bind:value={cond.type} size="sm" onchange={() => {
                        if(cond.type === 'exists'){
                            value.conditions[i] = {
                                type: 'exists',
                                value: '',
                                type2: 'loose',
                                depth: 3
                            }
                        }
                        if(cond.type === 'var' || cond.type === 'value'){
                            value.conditions[i] = {
                                type: cond.type,
                                var: '',
                                value: '',
                                operator: '='
                            }
                        }
                        if(cond.type === 'chatindex'){
                            value.conditions[i] = {
                                type: 'chatindex',
                                value: '',
                                operator: '='
                            }
                        }
                    }}>
                        <OptionInput value="value">{m.ifValue()}</OptionInput>
                        <OptionInput value="exists">{m.triggerCondExists()}</OptionInput>
                        <OptionInput value="var">{m.triggerCondVar()}</OptionInput>
                        <OptionInput value="chatindex">{m.ifChatIndex()}</OptionInput>
                    </SelectInput>

                    {#if cond.type === 'exists'}
                        <SelectInput bind:value={cond.type2} size="sm">
                            <OptionInput value="loose">{m.triggerMatchLoose()}</OptionInput>
                            <OptionInput value="strict">{m.triggerMatchStrict()}</OptionInput>
                            <OptionInput value="regex">{m.triggerMatchRegex()}</OptionInput>
                        </SelectInput>
                        <span  class="text-textcolor2 text-sm">{m.value()}</span>
                        <TextAreaInput highlight bind:value={cond.value} />

                        <span  class="text-textcolor2 text-sm">{m.searchDepth()}</span>
                        <NumberInput size="sm" bind:value={cond.depth} />
                    {/if}
                    {#if cond.type === 'var' || cond.type === 'chatindex' || cond.type === 'value'}
                        {#if cond.type === 'var'}
                            <span class="text-textcolor2 text-sm">{m.varableName()}</span>
                            <TextInput size="sm" bind:value={cond.var} />
                        {/if}
                        {#if cond.type === 'value'}
                            <TextAreaInput highlight size="sm" bind:value={cond.var} />
                        {/if}
                        <span  class="text-textcolor2 text-sm">{m.value()}</span>
                        <SelectInput bind:value={cond.operator} size="sm">
                            <OptionInput value="true">{m.truthy()}</OptionInput>
                            <OptionInput value="=">{m.equal()}</OptionInput>
                            <OptionInput value="!=">{m.notEqual()}</OptionInput>
                            <OptionInput value=">">{m.greater()}</OptionInput>
                            <OptionInput value="<">{m.less()}</OptionInput>
                            <OptionInput value=">=">{m.greaterEqual()}</OptionInput>
                            <OptionInput value="<=">{m.lessEqual()}</OptionInput>
                            <OptionInput value="null">{m.isNull()}</OptionInput>

                        </SelectInput>
                        {#if cond.operator !== 'null' && cond.operator !== 'true'}
                            <TextAreaInput highlight size="sm" bind:value={cond.value} />
                        {/if}
                    {/if}
                {/each}
            </div>

            <span class="text-textcolor mt-4">Effects
                <button aria-labelledby="Add Effects" class="float-right text-textcolor2 hover:text-green-500" onclick={() => {
                    if(value.type === 'start'){
                        value.effect.push({
                            type: 'systemprompt',
                            value: '',
                            location: 'historyend'
                        })
                    }
                    else{
                        value.effect.push({
                            type: 'setvar',
                            var: '',
                            value: '',
                            operator: '='
                        })
                    }
                    value.effect = value.effect

                }}><PlusIcon size={18} /></button>
            </span>

            <div class="flex flex-col px-2 py-4 border border-selected rounded-md">
                {#if value.effect.length === 0}
                    <span class="text-textcolor2 text-sm">{m.noEffect()}</span>
                {/if}
                {#each value.effect as effect,i}
                    {#if i > 0}
                        <hr class="border-selected my-4" />
                    {/if}
                    <span class="text-textcolor2 text-sm">{m.type()}
                        <button aria-labelledby="Add Conditions" class="float-right text-textcolor2 hover:text-green-500" onclick={() => {
                            value.effect.splice(i, 1)
                            value.effect = value.effect
        
                        }}><XIcon size={18} /></button>

                    </span>
                    <SelectInput bind:value={effect.type} size="sm" onchange={() => {
                        if(effect.type === 'systemprompt'){
                            value.effect[i] = {
                                type: 'systemprompt',
                                value: '',
                                location: 'historyend'
                            }
                        }
                        else if(effect.type === 'setvar'){
                            value.effect[i] = {
                                type: 'setvar',
                                var: '',
                                value: '',
                                operator: '='
                            }
                        }
                        else if(effect.type === 'impersonate'){
                            value.effect[i] = {
                                type: 'impersonate',
                                role: 'char',
                                value: ''
                            }
                        }
                        else if(effect.type === 'command'){
                            value.effect[i] = {
                                type: 'command',
                                value: ''
                            }
                        }
                        else if(effect.type === 'stop'){
                            value.effect[i] = {
                                type: 'stop',
                            }
                        }
                        else if(effect.type === 'runtrigger'){
                            value.effect[i] = {
                                type: 'runtrigger',
                                value: ''
                            }
                        }
                        else if(effect.type === 'runLLM'){
                            value.effect[i] = {
                                type: 'runLLM',
                                value: '',
                                inputVar: ''
                            }
                        }
                        else if(effect.type === 'checkSimilarity'){
                            value.effect[i] = {
                                type: 'checkSimilarity',
                                source: '',
                                value: '',
                                inputVar: ''
                            }
                        }
                        else if(effect.type === 'showAlert'){
                            value.effect[i] = {
                                type: 'showAlert',
                                alertType: 'normal',
                                value: '',
                                inputVar: ''
                            }
                        }
                        else if(effect.type === 'extractRegex'){
                            value.effect[i] ={
                                type: 'extractRegex',
                                value: '',
                                regex: '',
                                flags: '',
                                inputVar: '',
                                result:''
                            }
                        }
                        else if(effect.type === 'runImgGen'){
                            value.effect[i] = {
                                type: 'runImgGen',
                                value: '',
                                negValue: '',
                                inputVar: ''
                            }
                        }
                        else if(effect.type === 'sendAIprompt'){
                            value.effect[i] = {
                                type: 'sendAIprompt'                           
                            }
                        }
                        else if(effect.type === 'cutchat'){
                            value.effect[i] = {
                                type: 'cutchat',
                                start: '',
                                end: ''                           
                            }
                        }
                        else if(effect.type === 'modifychat'){
                            value.effect[i] = {
                                type: 'modifychat',
                                value: '',
                                index: ''
                            }
                        }
                        else if(effect.type === 'runAxLLM'){
                            value.effect[i] = {
                                type: 'runAxLLM',
                                value: '',
                                inputVar: ''
                            }
                        }
                    }}>
                        <OptionInput value="setvar">{m.triggerEffSetVar()}</OptionInput>
                        <OptionInput value="impersonate">{m.triggerEffImperson()}</OptionInput>
                        <OptionInput value="command">{m.triggerEffCommand()}</OptionInput>
                        <OptionInput value="systemprompt">{m.triggerEffSysPrompt()}</OptionInput>
                        <OptionInput value="stop">{m.triggerEffStop()}</OptionInput>
                        <OptionInput value="runtrigger">{m.triggerEffRunTrigger()}</OptionInput>
                        <OptionInput value="runLLM">{m.triggerEffRunLLM()}</OptionInput>
                        <OptionInput value="checkSimilarity">{m.triggerEffCheckSim()}</OptionInput>
                        <OptionInput value="showAlert">{m.triggerEffShowAlert()}</OptionInput>
                        <OptionInput value="sendAIprompt">{m.triggerEffectSendAI()}</OptionInput>
                        <OptionInput value="extractRegex">{m.extractRegex()}</OptionInput>
                        <OptionInput value="runImgGen">{m.runImgGen()}</OptionInput>
                        <OptionInput value="cutchat">{m.cutChat()}</OptionInput>
                        <OptionInput value="modifychat">{m.modifyChat()}</OptionInput>
                        <OptionInput value="runAxLLM">{m.triggerEffRunAxLLM()}</OptionInput>
                    </SelectInput>
                    {#if
                        (value.type !== 'start' && (effect.type === 'systemprompt' || effect.type === 'stop')) ||
                        (value.type !== 'output' && effect.type === 'sendAIprompt')
                    }
                        <span class="text-red-400 text-sm">{m.invaildTriggerEffect()}</span>
                    {/if}
                    {#if
                        !lowLevelAble && (
                            effect.type === 'runLLM' ||
                            effect.type === 'checkSimilarity' ||
                            effect.type === 'showAlert' ||
                            effect.type === 'sendAIprompt' ||
                            effect.type === 'extractRegex' ||
                            effect.type === 'runImgGen' ||
                            effect.type === 'runAxLLM'
                        )
                    }
                        <span class="text-red-400 text-sm">{m.triggerLowLevelOnly()}</span>

                    {/if}

                    {#if effect.type === 'systemprompt'}
                        <span class="text-textcolor2 text-sm">{m.location()}</span>
                        <SelectInput bind:value={effect.location}>
                            <OptionInput value="start">{m.promptstart()}</OptionInput>
                            <OptionInput value="historyend">{m.historyend()}</OptionInput>
                            <OptionInput value="promptend">{m.promptend()}</OptionInput>
                        </SelectInput>
                        <span class="text-textcolor2 text-sm">{m.value()}</span>
                        <TextAreaInput highlight bind:value={effect.value} />
                    {/if}
                    {#if effect.type === 'setvar'}
                        <span class="text-textcolor2 text-sm">{m.varableName()}</span>
                        <TextInput bind:value={effect.var} />
                        <span class="text-textcolor2 text-sm">{m.operator()}</span>
                        <SelectInput bind:value={effect.operator} >
                            <OptionInput value="=">{m.TriggerSetToVar()}</OptionInput>
                            <OptionInput value="+=">{m.TriggerAddToVar()}</OptionInput>
                            <OptionInput value="-=">{m.TriggerSubToVar()}</OptionInput>
                            <OptionInput value="*=">{m.TriggerMulToVar()}</OptionInput>
                            <OptionInput value="/=">{m.TriggerDivToVar()}</OptionInput>
                        </SelectInput>
                        <span class="text-textcolor2 text-sm">{m.value()}</span>
                        <TextAreaInput highlight bind:value={effect.value} />
                    {/if}

                    {#if effect.type === 'runtrigger'}
                        <span class="text-textcolor2 text-sm">{m.name()}</span>
                        <TextInput size="sm" bind:value={effect.value} />
                    {/if}
                    {#if effect.type === 'command'}
                        <span class="text-textcolor2 text-sm">{m.value()}</span>
                        <TextAreaInput highlight bind:value={effect.value} />
                    {/if}
                    {#if effect.type === 'runLLM'}
                        <span class="text-textcolor2 text-sm">{m.prompt()} <Help key="triggerLLMPrompt" /></span>
                        <TextAreaInput highlight bind:value={effect.value} />

                        <span class="text-textcolor2 text-sm">{m.resultStoredVar()}</span>
                        <TextInput bind:value={effect.inputVar} />
                    {/if}
                    {#if effect.type === 'checkSimilarity'}
                        <span class="text-textcolor2 text-sm">{m.prompt()}</span>
                        <TextAreaInput highlight bind:value={effect.source} />

                        <span class="text-textcolor2 text-sm">{m.value()}</span>
                        <TextAreaInput highlight bind:value={effect.value} />

                        <span class="text-textcolor2 text-sm">{m.resultStoredVar()}</span>
                        <TextInput bind:value={effect.inputVar} />
                    {/if}
                    {#if effect.type === 'showAlert'}
                        <span class="text-textcolor2 text-sm">{m.type()}</span>
                        <SelectInput bind:value={effect.alertType}>
                            <OptionInput value="normal">{m.normal()}</OptionInput>
                            <OptionInput value="error">{m.error()}</OptionInput>
                            <OptionInput value="input">{m.input()}</OptionInput>
                            <OptionInput value="select">{m.select()}</OptionInput>
                        </SelectInput>

                        <span class="text-textcolor2 text-sm">{m.value()}</span>
                        <TextAreaInput highlight bind:value={effect.value} />

                        <span class="text-textcolor2 text-sm">{m.resultStoredVar()}</span>
                        <TextInput bind:value={effect.inputVar} />
                    {/if}
                    {#if effect.type === 'impersonate'}
                        <span class="text-textcolor2 text-sm">{m.role()}</span>
                        <SelectInput bind:value={effect.role} size="sm">
                            <OptionInput value="user">{m.user()}</OptionInput>
                            <OptionInput value="char">{m.character()}</OptionInput>
                        </SelectInput>
                        <span class="text-textcolor2 text-sm">{m.value()}</span>
                        <TextAreaInput highlight bind:value={effect.value} />
                    {/if}

                    {#if effect.type === 'extractRegex'}
                        <span class="text-textcolor2 text-sm">{m.value()}</span>
                        <TextAreaInput highlight bind:value={effect.value} />

                        <span class="text-textcolor2 text-sm">{m.regex()}</span>
                        <TextInput bind:value={effect.regex} />

                        <span class="text-textcolor2 text-sm">{m.flags()}</span>
                        <TextInput bind:value={effect.flags} />

                        <span class="text-textcolor2 text-sm">{m.resultFormat()}</span>
                        <TextInput bind:value={effect.result} />

                        <span class="text-textcolor2 text-sm">{m.resultStoredVar()}</span>
                        <TextInput bind:value={effect.inputVar} />
                    {/if}

                    {#if effect.type === 'runImgGen'}
                        <span class="text-textcolor2 text-sm">{m.prompt()}</span>
                        <TextAreaInput highlight bind:value={effect.value} />

                        <span class="text-textcolor2 text-sm">{m.negPrompt()}</span>
                        <TextAreaInput highlight bind:value={effect.negValue} />

                        <span class="text-textcolor2 text-sm">{m.resultStoredVar()}</span>
                        <TextInput bind:value={effect.inputVar} />
                    {/if}

                    {#if effect.type === 'cutchat'}
                        <span class="text-textcolor2 text-sm">{m.start()}</span>
                        <TextInput bind:value={effect.start} />

                        <span class="text-textcolor2 text-sm">{m.end()}</span>
                        <TextInput bind:value={effect.end} />
                    {/if}

                    {#if effect.type === 'modifychat'}
                        <span class="text-textcolor2 text-sm">{m.index()}</span>
                        <TextInput bind:value={effect.index} />

                        <span class="text-textcolor2 text-sm">{m.value()}</span>
                        <TextAreaInput highlight bind:value={effect.value} />
                    
                    {/if}

                    {#if effect.type === 'runAxLLM'}
                    <span class="text-textcolor2 text-sm">{m.prompt()} <Help key="triggerLLMPrompt" /></span>
                    <TextAreaInput highlight bind:value={effect.value} />

                    <span class="text-textcolor2 text-sm">{m.resultStoredVar()}</span>
                    <TextInput bind:value={effect.inputVar} />
                    {/if}
                {/each}
            </div>
       </div>
    {/if}
</div>

<style>
    .valuer:hover{
        color: rgba(16, 185, 129, 1);
        cursor: pointer;
    }

    .endflex{
        display: flex;
        flex-grow: 1;
        cursor: pointer;
    }

    .seperator{
        border: none;
        outline: 0;
        width: 100%;
        display: flex;
        flex-direction: column;
        margin-bottom: 0.5rem;
    }
    
</style>
