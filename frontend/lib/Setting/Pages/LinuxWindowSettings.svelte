<script lang="ts">
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import SliderInput from "src/lib/UI/GUI/SliderInput.svelte";
    import * as m from "src/paraglide/messages";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import {
        setLinuxWindowDecorationPreference,
        type LinuxWindowDecoration,
    } from "src/ts/desktop/linuxWindowIntegration";

    const settingsKeys = ["linuxWindowDecoration", "linuxCsdSidebarOpacity"] as const;
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    let requested = $state<LinuxWindowDecoration>("ssd");
    let opacity = $state(94);

    $effect(() => {
        requested = settingsQuery.data?.linuxWindowDecoration ?? "ssd";
        opacity = settingsQuery.data?.linuxCsdSidebarOpacity ?? 94;
    });

    /**
     * Parses a select value into a supported Linux window decoration.
     * 선택 값을 지원되는 Linux 창 장식으로 파싱합니다.
     *
     * @param value - Raw select value. 원시 선택 값입니다.
     * @returns Parsed decoration, or `null` for an unknown value. 파싱한 장식이며 알 수 없는 값이면 `null`입니다.
     */
    function parseWindowDecoration(value: string): LinuxWindowDecoration | null {
        if (value === "ssd" || value === "csd") return value;
        return null;
    }

    /**
     * Handles a window decoration select change.
     * 창 장식 선택 변경을 처리합니다.
     *
     * @param event - Select change event. 선택 변경 이벤트입니다.
     */
    function handleDecorationChange(event: Event & { currentTarget: EventTarget & HTMLSelectElement }): void {
        const value = parseWindowDecoration(event.currentTarget.value);
        if (value === null) return;
        void updateDecoration(value);
    }

    /**
     * Saves the selected window decoration and notifies the Linux window host.
     * 선택한 창 장식 설정을 저장하고 Linux 창 호스트에 알립니다.
     *
     * @param value - Decoration preference to apply. 적용할 장식 환경설정입니다.
     */
    async function updateDecoration(value: LinuxWindowDecoration) {
        requested = value;
        const sql = await getSqlStorage();
        await Promise.all([
            sql.setting.set("linuxWindowDecoration", value),
            setLinuxWindowDecorationPreference(value),
        ]);
    }

    /**
     * Saves the Linux CSD sidebar opacity setting.
     * Linux CSD 사이드바 불투명도 설정을 저장합니다.
     *
     * @param value - Opacity percentage to persist. 저장할 불투명도 백분율입니다.
     */
    async function updateOpacity(value: number) {
        opacity = value;
        const sql = await getSqlStorage();
        await sql.setting.set("linuxCsdSidebarOpacity", value);
    }
</script>

<SelectInput
    value={requested}
    onchange={handleDecorationChange}
    className="mt-5 w-full"
>
    <option class="bg-darkbg text-textcolor" value="ssd">
        SSD — compositor-native titlebar
    </option>
    <option class="bg-darkbg text-textcolor" value="csd">
        CSD — GTK native titlebar
    </option>
</SelectInput>

{#if requested === "csd"}
    <div class="mt-4 flex flex-col gap-2 text-sm text-textcolor">
        <span>{m.linuxCsdSidebarOpacity()}</span>
        <SliderInput
            min={0}
            max={100}
            step={1}
            customText={`${opacity}%`}
            bind:value={() => opacity, (value: number) => {
                void updateOpacity(value);
            }}
        />
    </div>
{/if}
