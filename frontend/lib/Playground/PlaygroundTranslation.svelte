
<script lang="ts">
    import * as m from "src/paraglide/messages";
    import TextAreaInput from "../UI/GUI/TextAreaInput.svelte";
    import { LLMCacheStorage, runTranslator } from "src/ts/translator/translator";
    import Button from "../UI/GUI/Button.svelte";
    import SelectInput from "../UI/GUI/SelectInput.svelte";
    import { getLanguageCodes } from "src/ts/core/globalApi.svelte";
    import { getSafeNavigatorLanguage } from "src/ts/util/locale";
    import OptionInput from "../UI/GUI/OptionInput.svelte";
    import CheckInput from "../UI/GUI/CheckInput.svelte";
    import { translateBulk } from "./PlaygroundTranslationHelpers";


    const userPreferedLang = getSafeNavigatorLanguage().split('-')[0]

    let r = $state('')
    let sourceLang = $state('en')
    let output = $state('')
    let outputLang = $state(userPreferedLang)
    let loading = $state(false)
    let bulk = $state(false)
    let keepContext = $state(false)
    let bulkProgressText = $state('')

    /**
     * Runs either bulk or single-shot translation from the current form values.
     * 현재 폼 값으로 벌크 번역 또는 단일 번역을 실행합니다.
     *
     * @returns Resolves when the translation attempt finishes. 번역 시도가 끝나면 완료됩니다.
     */
    const handleTranslate = async () => {
        bulkProgressText = ''
        if (bulk) {
            if (loading) {
                return
            }
            loading = true
            try {
                await translateBulk({
                    rawInput: r,
                    sourceLang,
                    outputLang,
                    keepContext,
                    onProgress: (text) => {
                        bulkProgressText = text
                    },
                    onOutput: (text) => {
                        output = text
                    },
                })
            } finally {
                loading = false
            }
            return
        }
        try {
            if (loading) {
                return
            }
            loading = true
            output = await runTranslator(r, sourceLang, outputLang)
            loading = false
        } catch (error) {
            console.error(error)
            loading = false
        }
    }
</script>



<span>{m.sourceLanguage()}</span>
<SelectInput bind:value={sourceLang}>
    {#each getLanguageCodes() as lang (lang.code)}
        <OptionInput value={lang.code}>{lang.name}</OptionInput>
    {/each}
</SelectInput>
<TextAreaInput bind:value={r} />

<span>{m.translatorLanguage()}</span>
<SelectInput bind:value={outputLang}>
    {#each getLanguageCodes() as lang (lang.code)}
        <OptionInput value={lang.code}>{lang.name}</OptionInput>
    {/each}
</SelectInput>
<TextAreaInput value={output} />

<CheckInput bind:check={bulk}>
    Bulk
</CheckInput>
{#if bulk}
    <CheckInput bind:check={keepContext}>
        Keep Context
    </CheckInput>
{/if}

<Button className="mt-4" onclick={handleTranslate}>
    {#if loading}
        Loading... {bulkProgressText}
    {:else}
        Translate
    {/if}
</Button>
<Button className="mt-4" onclick={() => {
    void LLMCacheStorage.clear()
}}>
    Clear Cache
</Button>
