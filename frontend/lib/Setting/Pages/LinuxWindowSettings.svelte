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
    const settingsDefaults: {
        linuxWindowDecoration: LinuxWindowDecoration;
        linuxCsdSidebarOpacity: number;
    } = {
        linuxWindowDecoration: "ssd",
        linuxCsdSidebarOpacity: 94,
    };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    const settings = $derived({
        ...settingsDefaults,
        ...(settingsQuery.data ?? {}),
    });
    let requested = $state<LinuxWindowDecoration>("ssd");
    let opacity = $state(94);

    $effect(() => {
        requested = settings.linuxWindowDecoration ?? "ssd";
        opacity = settings.linuxCsdSidebarOpacity ?? 94;
    });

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
    onchange={(event) =>
        void updateDecoration(
            event.currentTarget.value as LinuxWindowDecoration,
        )}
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
