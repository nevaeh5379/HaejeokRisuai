<script lang="ts">
    import { Plus, Trash2, ArrowLeftRight, Download, Upload } from '@lucide/svelte'
    import CheckInput from 'src/lib/UI/GUI/CheckInput.svelte'
    import { v4 as uuidv4 } from 'uuid'
    import { selectSingleFile } from 'src/ts/util'
    import { alert } from 'src/ts/alert'
    import { saveAsFile } from 'src/ts/logexporter/fileService'
    import {
        buildReplacementRulesFilename,
        parseReplacementRulesJson,
        serializeReplacementRules,
    } from 'src/ts/logexporter/replacementRulesCodec'
    import type { LogExporterSettings, ReplacementRule } from 'src/ts/logexporter/types'

    interface Props {
        settings: LogExporterSettings
        onChange: <K extends keyof LogExporterSettings>(key: K, value: LogExporterSettings[K]) => void
    }

    let { settings, onChange }: Props = $props()

    const rules = $derived(settings.replacementRules ?? [])

    function updateRules(next: ReplacementRule[]) {
        onChange('replacementRules', next)
    }

    function addRule() {
        updateRules([
            ...rules,
            {
                id: uuidv4(),
                pattern: '',
                replacement: '',
                isRegex: false,
                isEnabled: true,
                flags: 'g',
            },
        ])
    }

    function removeRule(id: string) {
        updateRules(rules.filter((r) => r.id !== id))
    }

    function patchRule(id: string, patch: Partial<ReplacementRule>) {
        updateRules(rules.map((r) => (r.id === id ? { ...r, ...patch } : r)))
    }

    async function exportRules() {
        if (rules.length === 0) return
        const json = serializeReplacementRules(rules)
        const ok = await saveAsFile(buildReplacementRulesFilename(), json)
        if (ok) {
            alert.toast(`치환 규칙 ${rules.length}개를 JSON으로 내보냈습니다.`)
        }
    }

    async function importRules() {
        try {
            const file = await selectSingleFile(['json'])
            if (!file) return

            const text = new TextDecoder('utf-8').decode(file.data)
            const imported = parseReplacementRulesJson(text)

            if (rules.length > 0) {
                const choice = await alert.select(
                    ['기존 규칙에 추가', '기존 규칙 덮어쓰기', '취소'],
                    `${imported.length}개의 치환 규칙을 불러왔습니다. 어떻게 적용할까요?`
                )
                if (choice === '0') {
                    updateRules([...rules, ...imported])
                    alert.toast(`치환 규칙 ${imported.length}개를 추가했습니다.`)
                } else if (choice === '1') {
                    updateRules(imported)
                    alert.toast(`치환 규칙 ${imported.length}개로 덮어썼습니다.`)
                }
            } else {
                updateRules(imported)
                alert.toast(`치환 규칙 ${imported.length}개를 가져왔습니다.`)
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            alert.error(`치환 규칙 가져오기에 실패했습니다: ${msg}`)
        }
    }
</script>

<div class="flex flex-col h-full min-h-0 text-sm">
    <!-- Header -->
    <div class="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-darkborderc bg-darkbg/40">
        <div class="flex items-center gap-2">
            <span class="text-xs font-semibold text-textcolor">텍스트 치환 규칙</span>
            <span class="text-[11px] px-2 py-0.2 rounded-full bg-selected/20 text-textcolor border border-selected/40 font-bold tabular-nums">
                {rules.length}
            </span>
        </div>
        <div class="flex items-center gap-1.5">
            <button
                type="button"
                class="flex items-center gap-1 px-2 py-1.5 rounded-lg bg-darkbutton hover:bg-darkborderc border border-darkborderc text-textcolor text-xs font-medium transition active:scale-95"
                title="JSON에서 치환 규칙 가져오기"
                aria-label="JSON에서 치환 규칙 가져오기"
                onclick={importRules}
            >
                <Upload size={13} />
                <span>가져오기</span>
            </button>
            <button
                type="button"
                class="flex items-center gap-1 px-2 py-1.5 rounded-lg bg-darkbutton hover:bg-darkborderc border border-darkborderc text-textcolor text-xs font-medium transition active:scale-95 disabled:opacity-40 disabled:pointer-events-none"
                title="치환 규칙을 JSON으로 내보내기"
                aria-label="치환 규칙을 JSON으로 내보내기"
                disabled={rules.length === 0}
                onclick={exportRules}
            >
                <Download size={13} />
                <span>내보내기</span>
            </button>
            <button
                type="button"
                class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-selected text-white hover:brightness-110 active:scale-95 text-xs font-medium transition shadow-xs"
                onclick={addRule}
            >
                <Plus size={13} strokeWidth={2.5} />
                규칙 추가
            </button>
        </div>
    </div>

    <!-- Rule list -->
    <div class="flex-1 overflow-y-auto p-4 space-y-3.5">
        {#if rules.length === 0}
            <div class="flex flex-col items-center justify-center py-10 px-4 text-center rounded-xl border border-dashed border-darkborderc bg-darkbg/20">
                <div class="w-10 h-10 rounded-xl bg-darkbutton border border-darkborderc flex items-center justify-center text-textcolor2 mb-3">
                    <ArrowLeftRight size={20} />
                </div>
                <h4 class="text-xs font-semibold text-textcolor mb-1">치환 규칙이 없습니다</h4>
                <p class="text-[11px] text-textcolor2 max-w-xs leading-relaxed mb-4">
                    로그 내보내기 시 특정 텍스트나 정규식 패턴을 원하는 내용으로 자동 변환합니다.
                </p>
                <div class="flex flex-wrap items-center justify-center gap-2">
                    <button
                        type="button"
                        class="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-darkbutton hover:bg-darkborderc border border-darkborderc text-xs font-medium text-textcolor transition active:scale-95"
                        onclick={addRule}
                    >
                        <Plus size={13} />
                        첫 번째 규칙 만들기
                    </button>
                    <button
                        type="button"
                        class="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-darkbutton hover:bg-darkborderc border border-darkborderc text-xs font-medium text-textcolor transition active:scale-95"
                        onclick={importRules}
                    >
                        <Upload size={13} />
                        JSON 가져오기
                    </button>
                </div>
            </div>
        {/if}

        {#each rules as rule, i (rule.id)}
            <div class="rounded-xl border border-darkborderc bg-darkbg p-4 space-y-3.5 shadow-sm">
                <!-- Rule Header Bar -->
                <div class="flex items-center justify-between gap-2 pb-2 border-b border-darkborderc/60">
                    <div class="flex items-center gap-2">
                        <span class="text-[11px] font-bold px-2 py-0.5 rounded-md bg-darkbutton border border-darkborderc text-textcolor">
                            #{i + 1}
                        </span>
                        <CheckInput
                            check={rule.isEnabled !== false}
                            onChange={(v) => patchRule(rule.id, { isEnabled: v })}
                            name="활성화"
                            grayText={rule.isEnabled === false}
                            margin={false}
                        />
                    </div>
                    <button
                        type="button"
                        class="p-1.5 rounded-md hover:bg-red-500/15 text-textcolor2 hover:text-red-400 transition-colors active:scale-95"
                        title="규칙 삭제"
                        onclick={() => removeRule(rule.id)}
                        aria-label={`규칙 ${i + 1} 삭제`}
                    >
                        <Trash2 size={14} />
                    </button>
                </div>

                <!-- Pattern Input -->
                <div>
                    <label for={`rule-pattern-${rule.id}`} class="block text-[11px] font-medium text-textcolor/90 mb-1">
                        찾을 패턴
                    </label>
                    <input
                        id={`rule-pattern-${rule.id}`}
                        class="w-full border border-darkborderc focus:border-selected rounded-lg bg-darkbutton/60 px-2.5 py-1.5 text-xs font-mono text-textcolor placeholder:text-textcolor2/50 focus:outline-hidden focus:ring-1 focus:ring-selected transition-colors"
                        value={rule.pattern}
                        oninput={(e) => patchRule(rule.id, { pattern: (e.currentTarget as HTMLInputElement).value })}
                        placeholder={rule.isRegex ? '예: \\d{4}-\\d{2}' : '예: 찾을 단어'}
                    />
                </div>

                <!-- Replacement Input -->
                <div>
                    <label for={`rule-replace-${rule.id}`} class="block text-[11px] font-medium text-textcolor/90 mb-1">
                        바꿀 내용
                    </label>
                    <input
                        id={`rule-replace-${rule.id}`}
                        class="w-full border border-darkborderc focus:border-selected rounded-lg bg-darkbutton/60 px-2.5 py-1.5 text-xs font-mono text-textcolor placeholder:text-textcolor2/50 focus:outline-hidden focus:ring-1 focus:ring-selected transition-colors"
                        value={rule.replacement}
                        oninput={(e) => patchRule(rule.id, { replacement: (e.currentTarget as HTMLInputElement).value })}
                        placeholder={rule.isRegex ? '$1로 캡처 그룹 참조 가능' : '바꿀 단어'}
                    />
                </div>

                <!-- Regex Options Row -->
                <div class="flex items-center justify-between gap-3 pt-1 border-t border-darkborderc/40">
                    <CheckInput
                        check={rule.isRegex === true}
                        onChange={(v) => patchRule(rule.id, { isRegex: v })}
                        name="정규식 (Regex)"
                        hiddenName={false}
                        margin={false}
                    />
                    {#if rule.isRegex}
                        <div class="flex items-center gap-1.5">
                            <label for={`rule-flags-${rule.id}`} class="text-[11px] text-textcolor2 font-mono">flags:</label>
                            <input
                                id={`rule-flags-${rule.id}`}
                                class="w-16 border border-darkborderc focus:border-selected rounded-md bg-darkbutton/60 px-2 py-1 text-xs font-mono text-textcolor focus:outline-hidden focus:ring-1 focus:ring-selected"
                                value={rule.flags ?? 'g'}
                                onchange={(e) => patchRule(rule.id, { flags: (e.currentTarget as HTMLInputElement).value || 'g' })}
                                placeholder="g"
                            />
                        </div>
                    {/if}
                </div>
            </div>
        {/each}
    </div>
</div>
