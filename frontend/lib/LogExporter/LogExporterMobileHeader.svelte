<script lang="ts">
    import { ChevronLeft, Pencil, Eye, Palette, ArrowLeftRight, FileOutput, SlidersHorizontal } from '@lucide/svelte'
    import type { CharInfo } from 'src/ts/logexporter/types'

    interface Props {
        charInfo: CharInfo
        isEditable: boolean
        activeTab: 'preview' | 'style' | 'replace' | 'export' | 'advanced'
        replacementCount: number
        onClose: () => void
        onToggleEdit: () => void
    }

    let {
        charInfo,
        isEditable,
        activeTab = $bindable(),
        replacementCount,
        onClose,
        onToggleEdit,
    }: Props = $props()

    const mobileNavTabs = $derived([
        { id: 'preview' as const, label: '미리보기', icon: Eye },
        { id: 'style' as const, label: '스타일', icon: Palette },
        { id: 'replace' as const, label: '치환', icon: ArrowLeftRight, badge: replacementCount },
        { id: 'export' as const, label: '내보내기', icon: FileOutput },
        { id: 'advanced' as const, label: '고급', icon: SlidersHorizontal },
    ])
</script>

<div class="flex items-center gap-3 px-4 py-3 border-b border-darkborderc bg-darkbg shrink-0 shadow-xs">
    <button
        type="button"
        class="w-9 h-9 rounded-xl bg-darkbutton hover:bg-darkborderc border border-darkborderc flex items-center justify-center text-textcolor transition active:scale-95 shrink-0"
        onclick={onClose}
        aria-label="뒤로가기"
    >
        <ChevronLeft size={20} />
    </button>
    {#if charInfo.avatarUrl}
        <img src={charInfo.avatarUrl} alt={charInfo.name} class="w-9 h-9 rounded-xl object-cover border border-darkborderc shadow-xs shrink-0" />
    {/if}
    <div class="flex flex-col min-w-0 flex-1">
        <span class="text-sm font-bold text-textcolor truncate">로그 내보내기</span>
        <span class="text-[11px] text-textcolor2 truncate">
            {charInfo.name}{charInfo.chatName ? ` · ${charInfo.chatName}` : ''}
        </span>
    </div>
    <button
        type="button"
        class="p-2 rounded-xl border transition-colors active:scale-95 {isEditable ? 'bg-selected text-white border-selected shadow-xs' : 'bg-darkbutton text-textcolor2 hover:text-textcolor border-darkborderc'}"
        onclick={onToggleEdit}
        title="메시지 편집"
        aria-label="메시지 편집"
    >
        <Pencil size={16} />
    </button>
</div>

<!-- Mobile Sub-Header Navigation Tabs -->
<div class="flex items-center border-b border-darkborderc bg-darkbg p-1.5 gap-1 overflow-x-auto no-scrollbar shrink-0">
    {#each mobileNavTabs as tab (tab.id)}
        <button
            type="button"
            class="flex-1 flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-lg text-xs font-semibold transition-all shrink-0 relative {activeTab === tab.id ? 'bg-selected text-white shadow-xs' : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/80 bg-darkbutton/40'}"
            onclick={() => (activeTab = tab.id)}
        >
            <tab.icon size={14} />
            <span>{tab.label}</span>
            {#if tab.badge && tab.badge > 0}
                <span class="text-[10px] px-1.5 py-0.2 rounded-full font-bold tabular-nums {activeTab === tab.id ? 'bg-white text-selected' : 'bg-selected/25 text-selected'}">
                    {tab.badge}
                </span>
            {/if}
        </button>
    {/each}
</div>
