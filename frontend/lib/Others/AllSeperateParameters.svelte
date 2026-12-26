<script lang="ts">

  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";

    import Help from "./Help.svelte";
    import * as m from "src/paraglide/messages";
    import SliderInput from "../UI/GUI/SliderInput.svelte";
    import SegmentedControl from "../UI/GUI/SegmentedControl.svelte";
    import ClaudeThinkingSeparateParams from "../Setting/Pages/ClaudeThinkingSeparateParams.svelte";
import type { SeparateParameters } from "@risuai/protocol/domain/database.ts";
    import { downloadFile } from "src/ts/core/globalApi.svelte";
    import { FileDownIcon, FileUpIcon } from "@lucide/svelte";
    import { selectSingleFile } from "src/ts/util/util";
    import { getModelInfo } from "src/ts/model/modellist";
    import { z } from "zod";

    type AuxModelKey = 'memory' | 'emotion' | 'translate' | 'otherAx'
    const auxModelKeys: AuxModelKey[] = ['memory', 'emotion', 'translate', 'otherAx']
    const separateParametersImportSchema = z.object({
        temperature: z.number().optional(),
        top_k: z.number().optional(),
        repetition_penalty: z.number().optional(),
        min_p: z.number().optional(),
        top_a: z.number().optional(),
        top_p: z.number().optional(),
        frequency_penalty: z.number().optional(),
        presence_penalty: z.number().optional(),
        reasoning_effort: z.number().optional(),
        thinking_tokens: z.number().optional(),
        thinking_type: z.enum(["off", "budget", "adaptive"]).optional(),
        deepseek_thinking_type: z.enum(["off", "enabled"]).optional(),
        adaptive_thinking_effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
        deepseek_reasoning_effort: z.enum(["low", "high", "max"]).optional(),
        outputImageModal: z.boolean().optional(),
        verbosity: z.number().optional(),
    })

    let {
        value = $bindable(),
        withImportExport = false,
        paramKey,
    }:{
        value: SeparateParameters
        withImportExport?: boolean
        paramKey?: string
    } = $props()

    const presetQuery = createSqlQuery({
        domains: ["preset"],
        query: async () => {
            const sql = await getSqlStorage();
            const active = await sql.preset.active.get();
            const targetId = active?.id ?? (await sql.preset.list({ offset: 0, limit: 1 }))[0].id;
            if (!targetId) return null;
            const fields = await sql.preset.read(
                targetId,
                "subModel",
                "seperateModelsForAxModels",
                "seperateModels",
            );
            return { ...fields, id: targetId };
        },
    });
    let presetData = $derived(presetQuery.data);

    let effectiveModel = $derived.by(() => {
        if (!paramKey) return presetData?.subModel ?? ''
        const auxKey = auxModelKeys.find((key) => key === paramKey)
        if (!auxKey) return paramKey
        if (!presetData) return ''
        const fallback = presetData.subModel
        if (!presetData.seperateModelsForAxModels) return fallback
        const separateModel = presetData.seperateModels[auxKey]
        if (separateModel) return separateModel
        return fallback
    })
    let modelInfo = $derived(getModelInfo(effectiveModel))
    let hasTemperature = $derived(modelInfo.parameters.includes('temperature'))
    let hasReasoningEffort = $derived(
        modelInfo.parameters.includes('reasoning_effort') ||
        modelInfo.parameters.includes('reasoning_effort_min_medium') ||
        modelInfo.parameters.includes('reasoning_effort_none') ||
        modelInfo.parameters.includes('reasoning_effort_xhigh') ||
        modelInfo.parameters.includes('reasoning_effort_max')
    )
    let hasVerbosity = $derived(modelInfo.parameters.includes('verbosity'))
    const verbosityOptions = [
        { value: 0, label: 'Low' },
        { value: 1, label: 'Medium' },
        { value: 2, label: 'High' },
    ]
    let reasoningEffortOptions = $derived([
        ...(!modelInfo.parameters.includes('reasoning_effort_min_medium') ? [{
            value: -1,
            label: modelInfo.parameters.includes('reasoning_effort_none') ? 'None' : 'Minimal',
        }] : []),
        ...(!modelInfo.parameters.includes('reasoning_effort_min_medium') ? [{ value: 0, label: 'Low' }] : []),
        { value: 1, label: 'Medium' },
        { value: 2, label: 'High' },
        ...(modelInfo.parameters.includes('reasoning_effort_xhigh') ? [{ value: 3, label: 'XHigh' }] : []),
        ...(modelInfo.parameters.includes('reasoning_effort_max') ? [{ value: 4, label: 'Max' }] : []),
    ])

    $effect(() => {
        if (!modelInfo.parameters.includes('reasoning_effort_max') && value.reasoning_effort === 4) {
            value.reasoning_effort = modelInfo.parameters.includes('reasoning_effort_xhigh') ? 3 : 2
        }
        if (!modelInfo.parameters.includes('reasoning_effort_xhigh') && value.reasoning_effort === 3) {
            value.reasoning_effort = 2
        }
        if (modelInfo.parameters.includes('reasoning_effort_min_medium') && value.reasoning_effort !== undefined && value.reasoning_effort < 1) {
            value.reasoning_effort = 1
        }
    })
</script>

{#if hasTemperature}
<span class="text-textcolor">{m.temperature()} <Help key="tempature"/></span>
<SliderInput min={0} max={200} marginBottom bind:value={() => value.temperature ?? -1000, (v: number) => value.temperature = v} multiple={0.01} fixed={2} disableable/>
{/if}
<span class="text-textcolor">Top K</span>
<SliderInput min={0} max={100} marginBottom step={1} bind:value={() => value.top_k ?? -1000, (v: number) => value.top_k = v} disableable/>
<span class="text-textcolor">Repetition Penalty</span>
<SliderInput min={0} max={2} marginBottom step={0.01} fixed={2} bind:value={() => value.repetition_penalty ?? -1000, (v: number) => value.repetition_penalty = v} disableable/>
<span class="text-textcolor">Min P</span>
<SliderInput min={0} max={1} marginBottom step={0.01} fixed={2} bind:value={() => value.min_p ?? -1000, (v: number) => value.min_p = v} disableable/>
<span class="text-textcolor">Top A</span>
<SliderInput min={0} max={1} marginBottom step={0.01} fixed={2} bind:value={() => value.top_a ?? -1000, (v: number) => value.top_a = v} disableable/>
<span class="text-textcolor">Top P</span>
<SliderInput min={0} max={1} marginBottom step={0.01} fixed={2} bind:value={() => value.top_p ?? -1000, (v: number) => value.top_p = v} disableable/>
<span class="text-textcolor">{m.frequencyPenalty()}</span>
<SliderInput min={0} max={200} marginBottom step={0.01} fixed={2} bind:value={() => value.frequency_penalty ?? -1000, (v: number) => value.frequency_penalty = v} disableable/>
<span class="text-textcolor">{m.presensePenalty()}</span>
<SliderInput min={0} max={200} marginBottom step={0.01} fixed={2} bind:value={() => value.presence_penalty ?? -1000, (v: number) => value.presence_penalty = v} disableable/>
<ClaudeThinkingSeparateParams bind:value={value} {paramKey} />
{#if hasReasoningEffort}
<span class="text-textcolor">Reasoning Effort</span>
<SegmentedControl bind:value={() => value.reasoning_effort ?? 1, (v: string | number) => value.reasoning_effort = Number(v)} options={reasoningEffortOptions} />
{/if}
{#if hasVerbosity}
<span class="text-textcolor">Verbosity</span>
<SegmentedControl bind:value={() => value.verbosity ?? 0, (v: string | number) => value.verbosity = Number(v)} options={verbosityOptions} />
{/if}

{#if withImportExport}
    <div class="flex">
        <button class="bg-blue-600 hover:bg-blue-700 text-white font-bold py-2 px-4 rounded" onclick={() => {
            const json = JSON.stringify(value, null, 2)
            void downloadFile(`parameters-${Date.now()}.json`, json)
        }}>
            <FileDownIcon />
        </button>
        <button class="bg-green-600 hover:bg-green-700 text-white font-bold py-2 px-4 rounded ml-2" onclick={async () => {
            const file = await selectSingleFile(['json'])
            if (!file) return
            const fileText = new TextDecoder().decode(file.data)
            try {
                const parsed: unknown = JSON.parse(fileText)
                const result = separateParametersImportSchema.safeParse(parsed)
                if (!result.success) {
                    alert(m.noData())
                    return
                }
                value = result.data
            } catch {
                alert(m.noData())
            }
        }}>
            <FileUpIcon />
        </button>
    </div>
{/if}
