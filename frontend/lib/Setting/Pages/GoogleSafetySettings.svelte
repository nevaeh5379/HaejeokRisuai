<script lang="ts">
    import * as m from "src/paraglide/messages";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import {
        GOOGLE_SAFETY_CATEGORIES,
        GOOGLE_SAFETY_THRESHOLDS,
        type GoogleSafetyCategory,
        type GoogleSafetyThreshold,
    } from "@risuai/chat-core/googleProvider.ts";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import { z } from "zod";

    /**
     * Explicit lookup maps from Paraglide message functions, keyed by safety category and threshold.
     *
     * 한국어: 안전 카테고리 및 임계값별 Paraglide 메시지 함수의 명시적 조회 맵.
     */
    const categoryLabels: Record<GoogleSafetyCategory, () => string> = {
        HARM_CATEGORY_SEXUALLY_EXPLICIT: m.googleSafetySettings_categories_HARM_CATEGORY_SEXUALLY_EXPLICIT,
        HARM_CATEGORY_HATE_SPEECH: m.googleSafetySettings_categories_HARM_CATEGORY_HATE_SPEECH,
        HARM_CATEGORY_HARASSMENT: m.googleSafetySettings_categories_HARM_CATEGORY_HARASSMENT,
        HARM_CATEGORY_DANGEROUS_CONTENT: m.googleSafetySettings_categories_HARM_CATEGORY_DANGEROUS_CONTENT,
        HARM_CATEGORY_CIVIC_INTEGRITY: m.googleSafetySettings_categories_HARM_CATEGORY_CIVIC_INTEGRITY,
        HARM_CATEGORY_JAILBREAK: m.googleSafetySettings_categories_HARM_CATEGORY_JAILBREAK,
    };
    const thresholdLabels: Record<GoogleSafetyThreshold, () => string> = {
        OFF: m.googleSafetySettings_thresholds_OFF,
        BLOCK_NONE: m.googleSafetySettings_thresholds_BLOCK_NONE,
        BLOCK_ONLY_HIGH: m.googleSafetySettings_thresholds_BLOCK_ONLY_HIGH,
        BLOCK_MEDIUM_AND_ABOVE: m.googleSafetySettings_thresholds_BLOCK_MEDIUM_AND_ABOVE,
        BLOCK_LOW_AND_ABOVE: m.googleSafetySettings_thresholds_BLOCK_LOW_AND_ABOVE,
        HARM_BLOCK_THRESHOLD_UNSPECIFIED: m.googleSafetySettings_thresholds_HARM_BLOCK_THRESHOLD_UNSPECIFIED,
    };

    const thresholdSchema = z.enum(GOOGLE_SAFETY_THRESHOLDS);

    /**
     * Parses a select value into a known Google safety threshold.
     * 선택 값을 알려진 Google 안전 임계값으로 파싱합니다.
     *
     * @param value - Raw select value. 원시 선택 값입니다.
     * @returns Parsed threshold, or `null` for an unknown value. 파싱한 임계값이며 알 수 없는 값이면 `null`입니다.
     */
    function parseThreshold(value: string): GoogleSafetyThreshold | null {
        const parsed = thresholdSchema.safeParse(value);
        return parsed.success ? parsed.data : null;
    }

    /**
     * Handles a threshold select change for one safety category.
     * 안전 카테고리 하나의 임계값 선택 변경을 처리합니다.
     *
     * @param category - Safety category being edited. 편집 중인 안전 카테고리입니다.
     * @param value - Raw select value. 원시 선택 값입니다.
     */
    function handleThresholdChange(category: GoogleSafetyCategory, value: string): void {
        const threshold = parseThreshold(value);
        if (threshold === null) return;
        void setThreshold(category, threshold);
    }

    const id = $props.id();
    const presetQuery = createSqlQuery({
        domains: ["preset"],
        query: async () => {
            const sql = await getSqlStorage();
            const active = await sql.preset.active.get();
            const targetId = active?.id ?? (await sql.preset.list({ offset: 0, limit: 1 })).at(0)?.id ?? null;
            if (!targetId) return { googleSafetySettings: undefined };
            const fields = await sql.preset.read(targetId, "googleSafetySettings");
            return { googleSafetySettings: fields.googleSafetySettings };
        },
    });
    const safetySettings = $derived(
        presetQuery.data?.googleSafetySettings,
    );

    /**
     * Persists one Google safety category threshold on the active preset.
     * 활성 프리셋에 Google 안전 카테고리 임계값 하나를 저장합니다.
     *
     * @param category - Safety category to update. 갱신할 안전 카테고리입니다.
     * @param threshold - New threshold, or OFF to remove the override. 새 임계값 또는 덮어쓰기 제거용 OFF입니다.
     */
    async function setThreshold(category: GoogleSafetyCategory, threshold: GoogleSafetyThreshold) {
        const next: Partial<Record<GoogleSafetyCategory, GoogleSafetyThreshold>> = {
            ...(safetySettings ?? {}),
        };
        if (threshold === "OFF") {
            delete next[category];
        } else {
            next[category] = threshold;
        }
        const sql = await getSqlStorage();
        const active = await sql.preset.active.get();
        const targetId = active?.id ?? (await sql.preset.list({ offset: 0, limit: 1 })).at(0)?.id ?? null;
        if (targetId) {
            await sql.preset.update(targetId, {
                googleSafetySettings: next,
            });
        }
    }
</script>

<details class="mt-2 border-t border-darkborderc/40 pt-2 text-textcolor">
    <summary class="cursor-pointer text-sm font-medium">{m.googleSafetySettings_title()}</summary>
    <div class="mt-3 flex flex-col gap-3">
        {#each GOOGLE_SAFETY_CATEGORIES as category (category)}
            <div class="flex flex-col gap-1">
                <label for={`${id}-${category}`} class="text-xs text-textcolor2 [overflow-wrap:anywhere]">
                    {categoryLabels[category]()} ({category})
                </label>
                <SelectInput
                    id={`${id}-${category}`}
                    size="sm"
                    className="w-full min-w-0"
                    value={safetySettings?.[category] ?? "OFF"}
                    onchange={(event: Event & { currentTarget: EventTarget & HTMLSelectElement }) =>
                        handleThresholdChange(category, event.currentTarget.value)}
                >
                    {#each GOOGLE_SAFETY_THRESHOLDS as threshold (threshold)}
                        <OptionInput value={threshold}>{thresholdLabels[threshold]()} ({threshold})</OptionInput>
                    {/each}
                </SelectInput>
            </div>
        {/each}
    </div>
</details>
