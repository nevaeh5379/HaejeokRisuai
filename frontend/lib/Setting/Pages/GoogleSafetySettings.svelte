<script lang="ts">
    import { language } from "src/lang";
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

    const id = $props.id();
    const presetQuery = createSqlQuery({
        domains: ["preset"],
        query: async () => {
            const sql = await getSqlStorage();
            const active = await sql.preset.active.get();
            const targetId = active?.id ?? (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ?? null;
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
        const targetId = active?.id ?? (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ?? null;
        if (targetId) {
            await sql.preset.update(targetId, {
                googleSafetySettings: next as Record<GoogleSafetyCategory, GoogleSafetyThreshold>,
            });
        }
    }
</script>

<details class="mt-2 border-t border-darkborderc/40 pt-2 text-textcolor">
    <summary class="cursor-pointer text-sm font-medium">{language.googleSafetySettings.title}</summary>
    <div class="mt-3 flex flex-col gap-3">
        {#each GOOGLE_SAFETY_CATEGORIES as category}
            <div class="flex flex-col gap-1">
                <label for={`${id}-${category}`} class="text-xs text-textcolor2 [overflow-wrap:anywhere]">
                    {language.googleSafetySettings.categories[category]} ({category})
                </label>
                <SelectInput
                    id={`${id}-${category}`}
                    size="sm"
                    className="w-full min-w-0"
                    value={safetySettings?.[category] ?? "OFF"}
                    onchange={(event) => setThreshold(category, event.currentTarget.value as GoogleSafetyThreshold)}
                >
                    {#each GOOGLE_SAFETY_THRESHOLDS as threshold}
                        <OptionInput value={threshold}>{language.googleSafetySettings.thresholds[threshold]} ({threshold})</OptionInput>
                    {/each}
                </SelectInput>
            </div>
        {/each}
    </div>
</details>
