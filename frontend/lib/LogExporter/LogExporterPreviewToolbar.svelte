<script lang="ts">
    import { ZoomIn, ZoomOut, Maximize, RotateCcw, Pencil, X } from '@lucide/svelte'
    import SelectInput from 'src/lib/UI/GUI/SelectInput.svelte'
    import { EXPORT_FORMAT_OPTIONS } from 'src/ts/logexporter/constants'
    import type { ExportFormat } from 'src/ts/logexporter/types'
    import { readEventValue, selectOptionValue } from './LogExporterHelpers'

    interface Props {
        format: ExportFormat
        isBasicFormat: boolean
        previewScale: number
        isEditable: boolean
        isMobile: boolean
        onFormatChange: (format: ExportFormat) => void
        onChangeScale: (delta: number) => void
        onFit: () => void
        onResetScale: () => void
        onToggleEdit: () => void
        onClose: () => void
    }

    let {
        format,
        isBasicFormat,
        previewScale,
        isEditable,
        isMobile,
        onFormatChange,
        onChangeScale,
        onFit,
        onResetScale,
        onToggleEdit,
        onClose,
    }: Props = $props()
</script>

<div class="pointer-events-none absolute top-4 left-4 right-4 z-20 flex items-center justify-between gap-2">
    <!-- Left: Floating Format Selector -->
    <div class="pointer-events-auto">
        <SelectInput
            value={format}
            size="sm"
            className="bg-darkbg/90 backdrop-blur-md border border-darkborderc rounded-xl shadow-lg text-textcolor font-bold text-xs"
            onchange={(e: Event) => onFormatChange(selectOptionValue(readEventValue(e), EXPORT_FORMAT_OPTIONS, format))}
        >
            {#each EXPORT_FORMAT_OPTIONS as opt (opt.value)}
                <option value={opt.value}>{opt.label}</option>
            {/each}
        </SelectInput>
    </div>

    <!-- Right: Floating Zoom + Edit + Close Buttons -->
    <div class="pointer-events-auto flex items-center gap-2">
        {#if isBasicFormat}
            <!-- Floating Zoom Controls -->
            <div class="flex items-center gap-1 bg-darkbg/90 backdrop-blur-md border border-darkborderc rounded-xl p-1 shadow-lg">
                <button
                    type="button"
                    class="p-1.5 rounded-lg hover:bg-darkbutton text-textcolor hover:text-selected transition-colors active:scale-95"
                    onclick={() => onChangeScale(-0.1)}
                    title="축소"
                    aria-label="축소"
                >
                    <ZoomOut size={14} />
                </button>
                <span class="tabular-nums px-1 text-[11px] font-bold text-textcolor min-w-9 text-center">
                    {Math.round(previewScale * 100)}%
                </span>
                <button
                    type="button"
                    class="p-1.5 rounded-lg hover:bg-darkbutton text-textcolor hover:text-selected transition-colors active:scale-95"
                    onclick={() => onChangeScale(0.1)}
                    title="확대"
                    aria-label="확대"
                >
                    <ZoomIn size={14} />
                </button>
                <div class="w-px h-3.5 bg-darkborderc mx-0.5"></div>
                <button
                    type="button"
                    class="p-1.5 rounded-lg hover:bg-darkbutton text-textcolor hover:text-selected transition-colors active:scale-95"
                    onclick={onFit}
                    title="화면 너비 맞춤"
                    aria-label="화면 맞춤"
                >
                    <Maximize size={14} />
                </button>
                <button
                    type="button"
                    class="p-1.5 rounded-lg hover:bg-darkbutton text-textcolor hover:text-selected transition-colors active:scale-95"
                    onclick={onResetScale}
                    title="100% 원래 크기"
                    aria-label="원래 크기"
                >
                    <RotateCcw size={14} />
                </button>
            </div>
        {/if}

        <!-- Floating Edit Mode Toggle -->
        <button
            type="button"
            class="h-9 w-9 rounded-xl border border-darkborderc bg-darkbg/90 backdrop-blur-md shadow-lg flex items-center justify-center transition active:scale-95 {isEditable ? 'bg-selected text-white border-selected ring-2 ring-selected/50' : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton'}"
            onclick={onToggleEdit}
            title={isEditable ? '메시지 편집 모드 켜짐 (클릭하여 끄기)' : '메시지 편집 모드'}
            aria-label="메시지 편집"
            aria-pressed={isEditable}
        >
            <Pencil size={15} />
        </button>

        {#if !isMobile}
            <!-- Floating Close Button -->
            <button
                type="button"
                id="log-exporter-close"
                class="h-9 w-9 rounded-xl border border-darkborderc bg-darkbg/90 backdrop-blur-md shadow-lg flex items-center justify-center text-textcolor2 hover:text-textcolor hover:bg-darkbutton transition active:scale-95"
                onclick={onClose}
                title="닫기 (Esc)"
                aria-label="닫기"
            >
                <X size={16} />
            </button>
        {/if}
    </div>
</div>
