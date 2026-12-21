<script lang="ts">
    import * as m from "src/paraglide/messages";interface Props {
        title: string
        complete: boolean
        failed?: boolean
        tokens: number | null
        totalSeconds: number
        generationSeconds: number | null
        tokensPerSecond: number | null
        testId?: string
    }

    let { title, complete, failed = false, tokens, totalSeconds, generationSeconds, tokensPerSecond, testId }: Props = $props()

    function formatSeconds(seconds: number) {
        return `${seconds.toFixed(1)}${m.generationStatsSeconds()}`
    }

    function formatSpeed(value: number | null) {
        if (value === null) return '– t/s'
        return `${Math.round(value).toLocaleString()} t/s`
    }

    /**
     * Picks the localized status label for the generation toast.
     * 생성 토스트의 번역된 상태 라벨을 고릅니다.
     *
     * @returns Error, complete or generating label in the active locale. 현재 로케일의 오류·완료·생성 중 라벨입니다.
     */
    function statusLabel() {
        if (failed) return m.error()
        if (complete) return m.generationStatsComplete()
        return m.generationStatsGenerating()
    }
</script>

<aside
    class="pointer-events-none min-w-44 max-w-full rounded-lg border border-darkborderc bg-darkbg/95 px-3 py-2 text-sm text-textcolor shadow-lg backdrop-blur-sm"
    role="status"
    aria-live="polite"
    data-testid={testId}
>
    <div class="truncate font-medium" {title}>{title}</div>
    <div class="mt-1 text-textcolor2" class:text-draculared={failed}>
        {statusLabel()}
        · {tokens === null ? '…' : tokens.toLocaleString()} {m.tokens()}
    </div>
    <div class="mt-0.5 whitespace-nowrap text-textcolor/90">
        {formatSeconds(totalSeconds)}{#if generationSeconds !== null} ({formatSeconds(generationSeconds)}){/if} · {formatSpeed(tokensPerSecond)}
    </div>
</aside>
