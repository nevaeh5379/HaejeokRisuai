<script lang="ts">
    import LogHeader from './LogHeader.svelte'
    import LogFooter from './LogFooter.svelte'
    import ThemeMessage from './ThemeMessage.svelte'
    import { resolveEffectiveColor } from 'src/ts/logexporter/constants'
    import { mouseEventFromKeyboard } from './LogExporterHelpers'
    import { buildContainerStyle } from './LogContainerStyle'
    import type { LogRenderProps } from 'src/ts/logexporter/types'

    let {
        data,
        selectedThemeKey = 'basic',
        selectedColorKey = 'dark',
        color,
        customCss,
        settings,
        fontSize,
        containerWidth,
        selectedIndices,
        onMessageSelect,
        onMessageDelete,
        onMessageEditInput,
        isForImageExport = false,
        isForExport = false,
        onReady,
    }: LogRenderProps = $props()

    const palette = $derived(resolveEffectiveColor(selectedThemeKey, selectedColorKey, color))
    const themeKey = $derived(selectedThemeKey)
    const messages = $derived(data.messages)
    const isLogTheme = $derived(themeKey === 'log')
    const disableAnimationsCss = '*, *::before, *::after { animation: none !important; transition: none !important; }'

    // ── Export readiness tracking ────────────────────────────────────────────
    let renderedCount = $state(0)
    let rootEl: HTMLDivElement | null = $state(null)

    const exportComplete = $derived(isForExport && renderedCount >= messages.length)

    $effect(() => {
        if (exportComplete && rootEl && isForExport) {
            rootEl.setAttribute('data-log-render-complete', 'true')
            onReady?.()
        }
    })

    function handleRendered() {
        if (isForExport || isForImageExport) {
            renderedCount++
        } else {
            onReady?.()
        }
    }

    function handleMessageSelect(index: number, e: MouseEvent) {
        onMessageSelect?.(index, e)
    }

</script>

{#snippet messageRow(message: (typeof messages)[0], index: number)}
    <div data-log-message-key={message.key}>
        {#if settings.isEditable && !isForExport && !isForImageExport}
            <div
                class="log-select-row"
                style="display:flex;align-items:center;border-radius:4px;{selectedIndices?.has(index) ? 'background-color:rgba(0,123,255,0.2);' : ''}"
                role="button"
                tabindex="0"
                onclick={(e) => handleMessageSelect(index, e)}
                onkeydown={(e) => {
                    if (e.key === ' ' || e.key === 'Enter') {
                        e.preventDefault()
                        handleMessageSelect(index, mouseEventFromKeyboard(e))
                    }
                }}
            >
                <input type="checkbox" checked={selectedIndices?.has(index)} onclick={(e) => { e.stopPropagation(); handleMessageSelect(index, e) }} style="margin:0 10px;cursor:pointer;" />
                <div style="flex:1;min-width:0;">
                    <ThemeMessage
                        {message}
                        {index}
                        color={palette}
                        {settings}
                        themeKey={themeKey}
                        showAvatar={settings.showAvatar}
                        showBubble={settings.showBubble}
                        isEditable={true}
                        onDelete={() => onMessageDelete?.(index)}
                        onEditInput={onMessageEditInput}
                    />
                </div>
            </div>
        {:else}
            <ThemeMessage
                {message}
                {index}
                color={palette}
                {settings}
                themeKey={themeKey}
                showAvatar={settings.showAvatar}
                showBubble={settings.showBubble}
                {isForExport}
                isForImageExport={isForImageExport}
                onRendered={() => handleRendered()}
            />
        {/if}
    </div>
{/snippet}

<div bind:this={rootEl} class="risu-log-container" style={buildContainerStyle({ containerWidth, settings, fontSize, palette, isLogTheme, isForImageExport })} data-theme={themeKey} role="region" aria-label="Chat Log Container">
    {#if themeKey === 'custom' && customCss}
        <svelte:element this={'style'}>{customCss}</svelte:element>
    {/if}

    {#if settings.disableAnimations}
        <svelte:element this={'style'}>{disableAnimationsCss}</svelte:element>
    {/if}

    {#if settings.showHeader}
        <LogHeader charInfo={data.charInfo} color={palette} {settings} themeKey={themeKey} layout={settings.headerLayout} {isForExport} />
    {/if}

    <main class="risu-log-messages">
        {#each messages as message, index (message.key)}
            {@render messageRow(message, index)}
        {/each}
    </main>

    {#if settings.showFooter}
        <LogFooter color={palette} {settings} themeKey={themeKey} />
    {/if}
</div>

<style>
    .risu-log-container :global(.log-message-content) {
        outline: none;
    }
    .risu-log-container :global(.log-select-row:hover) {
        background-color: rgba(0, 123, 255, 0.08);
    }
    .risu-log-container :global(.raw-message-wrapper .prose),
    .risu-log-container :global(.raw-message-wrapper .chattext) {
        font-size: 1em !important;
        line-height: inherit;
    }
</style>
