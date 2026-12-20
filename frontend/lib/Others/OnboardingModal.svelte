<script lang="ts">
    import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { CheckIcon, CompassIcon, XIcon } from "@lucide/svelte";
    import { tick, untrack } from "svelte";
    import { language } from "src/lang";
    import { onboardingModalStore } from "src/ts/core/stores.svelte";
    import { ColorSchemeTypeStore } from "src/ts/gui/colorscheme";
import { CHARACTER_KEYS } from "@risuai/protocol/domain/character.ts";
import type { character as LegacyCharacter } from "@risuai/protocol/domain/legacy/character.ts";
import type { OnboardingQuestion } from "@risuai/protocol/domain/database.ts";
    import {
        applyOnboardingAnswers,
        getActiveOnboarding,
        getOptionValue,
        isQuestionAnswered,
        onboardingVarNameAttr,
        onboardingVarValueAttr,
        parseMultipleValue,
        readFormAnswers,
        readOnboardingVar,
        stringifyMultipleValue,
    } from "src/ts/character/onboarding";
    import { parseOnboardingHTML } from "src/ts/parser/parser.svelte";
    import Button from "../UI/GUI/Button.svelte";
    import TextInput from "../UI/GUI/TextInput.svelte";

    interface Props {
        /** Shows the creator's draft without touching any chat. */
        preview?: boolean;
        onclose?: () => void;
    }

    let { preview = false, onclose }: Props = $props();

    const target = $derived(!preview ? onboardingModalStore.target ?? undefined : undefined)
    const characterKeys = [...CHARACTER_KEYS] as [
        keyof import("@risuai/protocol/domain/character.ts").CharacterFields,
        ...Array<keyof import("@risuai/protocol/domain/character.ts").CharacterFields>,
    ];
    const charQuery = createSqlQuery({
        domains: ["character"],
        query: async () => {
            const chaId = activeSelection.chaId;
            if (!chaId) return null;
            const sql = await getSqlStorage();
            return sql.character.read(chaId, ...characterKeys);
        },
    });
    const chatQuery = createSqlQuery({
        domains: ["chat"],
        query: async () => {
            const chatId = activeSelection.chatId;
            if (!chatId) return null;
            const sql = await getSqlStorage();
            return sql.chat.read(chatId, "onboardingDone");
        },
    });
    const char = $derived(target || preview ? charQuery.data ?? undefined : undefined)
    const chat = $derived(target ? chatQuery.data ?? undefined : undefined)
    const onboarding = $derived(preview ? char?.onboarding : getActiveOnboarding(char))
    const questions = $derived(onboarding?.questions?.filter((q) => q.varName) ?? [])

    // Answers are staged here and only written to the chat on Done, so Skip leaves the chat untouched.
    let answers: Record<string, string> = $state({})
    let renderedHTML = $state('')
    let htmlContainer: HTMLDivElement | undefined = $state()
    let showRequiredError = $state(false)

    const missingRequired = $derived(
        onboarding?.mode === 'form' && questions.some((q) => q.required && !isQuestionAnswered(q, answers))
    )

    $effect(() => {
        if(!onboarding){
            return
        }
        const mode = onboarding.mode
        const html = onboarding.html ?? ''
        const currentQuestions = questions
        untrack(() => {
            answers = preview ? {} : readFormAnswers(currentQuestions, target)
            if(mode === 'html'){
                renderHTML(html)
            }
        })
    })

    async function renderHTML(html: string){
        if(!char){
            renderedHTML = ''
            return
        }
        const legacyChar: LegacyCharacter = {
            ...char,
            chats: [],
            chatFolders: [],
            chatPage: 0,
        }
        renderedHTML = await parseOnboardingHTML(html, legacyChar, target)
        await tick()
        syncHTMLState(true)
    }

    function getBoundElements(): HTMLElement[] {
        if(!htmlContainer){
            return []
        }
        return Array.from(htmlContainer.querySelectorAll<HTMLElement>(`[${onboardingVarNameAttr}]`))
    }

    function isFormControl(el: Element): el is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement {
        return el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement
    }

    function getStagedValue(varName: string): string | undefined {
        if(varName in answers){
            return answers[varName]
        }
        return preview ? undefined : readOnboardingVar(varName, target)
    }

    /**
     * Marks clickable choices whose value matches the staged variable with the
     * `selected` class (scoped to `x-risu-selected`, so creators style it with
     * `.selected` in their <style>). When `fillInputs` is set, form controls are
     * also filled from the current values.
     */
    function syncHTMLState(fillInputs: boolean){
        for(const el of getBoundElements()){
            const varName = el.getAttribute(onboardingVarNameAttr)
            if(varName === null) continue
            const current = getStagedValue(varName)
            if(isFormControl(el)){
                if(!fillInputs || current === undefined){
                    continue
                }
                if(el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')){
                    const onValue = el.getAttribute(onboardingVarValueAttr) ?? (el.type === 'checkbox' ? '1' : el.value)
                    el.checked = current === onValue
                }
                else{
                    el.value = current
                }
                continue
            }
            const selected = current !== undefined && current === (el.getAttribute(onboardingVarValueAttr) ?? '')
            el.classList.toggle('x-risu-selected', selected)
        }
    }

    function onHTMLClick(e: MouseEvent){
        const target = (e.target as Element)?.closest?.(`[${onboardingVarNameAttr}]`)
        if(!target || !htmlContainer?.contains(target) || isFormControl(target)){
            return
        }
        e.preventDefault()
        const varName = target.getAttribute(onboardingVarNameAttr)
        if(varName === null) return
        answers[varName] = target.getAttribute(onboardingVarValueAttr) ?? ''
        syncHTMLState(false)
    }

    function onHTMLInput(e: Event){
        const target = e.target as Element
        if(!isFormControl(target) || !target.hasAttribute(onboardingVarNameAttr)){
            return
        }
        const varName = target.getAttribute(onboardingVarNameAttr)
        if(varName === null) return
        const fixedValue = target.getAttribute(onboardingVarValueAttr)
        if(target instanceof HTMLInputElement && target.type === 'checkbox'){
            answers[varName] = target.checked ? (fixedValue ?? '1') : '0'
        }
        else if(target instanceof HTMLInputElement && target.type === 'radio'){
            if(target.checked){
                answers[varName] = fixedValue ?? target.value
            }
        }
        else{
            answers[varName] = target.value
        }
        syncHTMLState(false)
    }

    function selectSingle(question: OnboardingQuestion, value: string){
        answers[question.varName] = value
    }

    function toggleMultiple(question: OnboardingQuestion, value: string){
        const values = parseMultipleValue(answers[question.varName])
        const index = values.indexOf(value)
        if(index === -1){
            values.push(value)
        }
        else{
            values.splice(index, 1)
        }
        answers[question.varName] = stringifyMultipleValue(values)
    }

    function close(){
        if(onclose){
            onclose()
            return
        }
        onboardingModalStore.open = false
    }

    async function markOnboardingDone(){
        const chatId = activeSelection.chatId
        if(!chatId) return
        const sql = await getSqlStorage()
        await sql.chat.update(chatId, { onboardingDone: true })
    }

    function skip(){
        if(!preview){
            if(chat){
                void markOnboardingDone()
            }
        }
        close()
    }

    function finish(){
        if(missingRequired){
            showRequiredError = true
            return
        }
        if(!preview){
            if(chat){
                applyOnboardingAnswers($state.snapshot(answers), target)
                void markOnboardingDone()
            }
        }
        close()
    }
</script>

{#snippet choice(selected: boolean, multiple: boolean, label: string, onclick: () => void)}
    <button
        class="flex items-center gap-3 w-full text-left px-3 py-2.5 rounded-md border transition-colors {selected
            ? 'border-borderc bg-selected text-textcolor'
            : 'border-darkborderc bg-textcolor/5 text-textcolor/80 hover:bg-textcolor/10'}"
        role={multiple ? 'checkbox' : 'radio'}
        aria-checked={selected}
        onclick={onclick}
    >
        <span
            class="shrink-0 w-4 h-4 flex items-center justify-center border transition-colors {multiple ? 'rounded-sm' : 'rounded-full'} {selected
                ? 'border-textcolor bg-textcolor text-bgcolor'
                : 'border-textcolor/40'}"
        >
            {#if selected}
                {#if multiple}
                    <CheckIcon size={12} strokeWidth={3} />
                {:else}
                    <span class="w-1.5 h-1.5 rounded-full bg-bgcolor"></span>
                {/if}
            {/if}
        </span>
        <span class="text-sm break-any">{label}</span>
    </button>
{/snippet}

<div
    class="fixed inset-0 z-[920] bg-black/60 flex justify-center items-center p-4"
    role="presentation"
    onclick={(e) => {
        if (e.target === e.currentTarget) close();
    }}
>
    <div class="bg-darkbg rounded-lg flex flex-col w-full max-w-2xl max-h-[90vh] overflow-hidden shadow-xl">
        <div class="flex items-center justify-between gap-2 px-5 py-3 border-b border-textcolor/10 shrink-0">
            <span class="flex items-center gap-2 min-w-0 text-base font-semibold text-textcolor/90">
                <CompassIcon size={18} class="shrink-0" />
                <span class="truncate">{onboarding?.title || char?.name || language.onboarding}</span>
                {#if preview}
                    <span class="shrink-0 px-2 py-0.5 rounded text-xs font-medium bg-textcolor/10 text-textcolor/60">{language.preview}</span>
                {/if}
            </span>
            <button
                class="text-textcolor/50 hover:text-textcolor/90 transition-colors"
                onclick={close}
                aria-label="Close"
            >
                <XIcon size={18} />
            </button>
        </div>

        <div class="overflow-y-auto flex-1 px-5 py-4 flex flex-col gap-5 break-any">
            {#if !onboarding}
                <p class="text-textcolor/40 text-sm">{language.noData}</p>
            {:else if onboarding.mode === 'html'}
                <!-- svelte-ignore a11y_click_events_have_key_events -->
                <!-- svelte-ignore a11y_no_static_element_interactions -->
                <div
                    class="chattext prose max-w-full wrap-break-word text-textcolor"
                    class:prose-invert={$ColorSchemeTypeStore === 'dark'}
                    bind:this={htmlContainer}
                    onclick={onHTMLClick}
                    oninput={onHTMLInput}
                    onchange={onHTMLInput}
                    onsubmit={(e) => e.preventDefault()}
                >
                    {@html renderedHTML}
                </div>
            {:else}
                {#if onboarding.description}
                    <p class="text-sm text-textcolor/70 whitespace-pre-wrap">{onboarding.description}</p>
                {/if}
                {#each questions as question (question.id)}
                    {@const invalid = showRequiredError && question.required && !isQuestionAnswered(question, answers)}
                    <section class="flex flex-col gap-2">
                        <div>
                            <h3 class="text-sm font-semibold text-textcolor/90">
                                {question.title || question.varName}
                                {#if question.required}
                                    <span class="text-draculared">*</span>
                                {/if}
                            </h3>
                            {#if question.description}
                                <p class="text-xs text-textcolor/50 mt-0.5 whitespace-pre-wrap">{question.description}</p>
                            {/if}
                        </div>
                        {#if question.type === 'text'}
                            <TextInput
                                size="sm"
                                fullwidth
                                placeholder={question.placeholder ?? ''}
                                value={answers[question.varName] ?? ''}
                                oninput={(e) => { answers[question.varName] = (e.currentTarget as HTMLInputElement).value }}
                            />
                        {:else}
                            <div class="flex flex-col gap-1.5" role={question.type === 'single' ? 'radiogroup' : 'group'}>
                                {#each question.options as option}
                                    {@const value = getOptionValue(option)}
                                    {#if question.type === 'multiple'}
                                        {@render choice(parseMultipleValue(answers[question.varName]).includes(value), true, option.label || value, () => toggleMultiple(question, value))}
                                    {:else}
                                        {@render choice(answers[question.varName] === value, false, option.label || value, () => selectSingle(question, value))}
                                    {/if}
                                {/each}
                            </div>
                        {/if}
                        {#if invalid}
                            <span class="text-xs text-draculared">{language.onboardingRequiredMissing}</span>
                        {/if}
                    </section>
                {/each}
            {/if}
        </div>

        <div class="flex items-center justify-end gap-2 px-5 py-3 border-t border-textcolor/10 shrink-0">
            <Button styled="outlined" size="sm" onclick={skip}>{language.onboardingSkip}</Button>
            <Button size="sm" onclick={finish} className={missingRequired ? 'opacity-60' : ''}>{language.onboardingDone}</Button>
        </div>
    </div>
</div>
