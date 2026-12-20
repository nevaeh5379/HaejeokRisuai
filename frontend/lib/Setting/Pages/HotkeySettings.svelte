<script lang="ts">
    import * as m from "src/paraglide/messages";
    import { defaultHotkeys } from "src/ts/gui/defaulthotkeys";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import type { Hotkey } from "@risuai/protocol/domain/hotkeys.ts";
    import { untrack } from "svelte";

    const settingsKeys = ["hotkeys"] as const;
    const settingsDefaults = { hotkeys: defaultHotkeys };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    const settings = $derived({ ...settingsDefaults, ...(settingsQuery.data ?? {}) });
    let hotkeys = $state<Hotkey[]>([]);
    let hydrated = $state(false);
    let pendingWrites = 0;
    /**
     * Explicit lookup map from Paraglide message functions, keyed by hotkey action.
     *
     * 한국어: 단축키 액션별 Paraglide 메시지 함수의 명시적 조회 맵.
     */
    const hotkeyDescriptions: Record<string, () => string> = {
        reroll: m.hotkeyDesc_reroll,
        unreroll: m.hotkeyDesc_unreroll,
        translate: m.hotkeyDesc_translate,
        remove: m.hotkeyDesc_remove,
        edit: m.hotkeyDesc_edit,
        copy: m.hotkeyDesc_copy,
        send: m.hotkeyDesc_send,
        settings: m.hotkeyDesc_settings,
        home: m.hotkeyDesc_home,
        presets: m.hotkeyDesc_presets,
        persona: m.hotkeyDesc_persona,
        modelSelect: m.hotkeyDesc_modelSelect,
        toggleCSS: m.hotkeyDesc_toggleCSS,
        prevChar: m.hotkeyDesc_prevChar,
        nextChar: m.hotkeyDesc_nextChar,
        quickMenu: m.hotkeyDesc_quickMenu,
        quickSettings: m.hotkeyDesc_quickSettings,
        toggleVoice: m.hotkeyDesc_toggleVoice,
        toggleLog: m.hotkeyDesc_toggleLog,
        previewRequest: m.hotkeyDesc_previewRequest,
        import: m.hotkeyDesc_import,
        export: m.hotkeyDesc_export,
        webcam: m.hotkeyDesc_webcam,
        focusInput: m.hotkeyDesc_focusInput,
        scrollToActiveChar: m.hotkeyDesc_scrollToActiveChar,
        popupEditor: m.hotkeyDesc_popupEditor,
        loadout: m.hotkeyDesc_loadout,
    };

    /**
     * Persists the complete hotkey list to root settings.
     * 전체 단축키 목록을 루트 설정에 저장합니다.
     *
     * @param next - Hotkey list to persist. 저장할 단축키 목록입니다.
     */
    async function persistHotkeys(next: Hotkey[]): Promise<void> {
        const sql = await getSqlStorage();
        await sql.setting.set("hotkeys", next.map((hotkey) => ({ ...hotkey })));
    }

    /**
     * Updates one hotkey entry and persists the resulting list immediately.
     * 단축키 항목 하나를 갱신하고 결과 목록을 즉시 저장합니다.
     *
     * @param index - Hotkey entry index. 단축키 항목 인덱스입니다.
     * @param patch - Fields to merge into the entry. 항목에 병합할 필드입니다.
     */
    function updateHotkey(index: number, patch: Partial<Hotkey>): void {
        const next = hotkeys.map((hotkey, i) =>
            i === index ? { ...hotkey, ...patch } : { ...hotkey },
        );
        hotkeys = next;
        pendingWrites += 1;
        void persistHotkeys(next).finally(() => {
            pendingWrites -= 1;
        });
    }

    $effect(() => {
        if (settingsQuery.data == null) return;
        const incoming = settings.hotkeys ?? defaultHotkeys;
        const incomingJson = JSON.stringify(incoming) ?? "";
        if (!untrack(() => hydrated)) {
            hotkeys = incoming.map((hotkey) => ({ ...hotkey }));
            hydrated = true;
            return;
        }
        if (pendingWrites > 0) return;
        const localJson = untrack(() => JSON.stringify(hotkeys) ?? "");
        if (incomingJson !== localJson) {
            hotkeys = incoming.map((hotkey) => ({ ...hotkey }));
        }
    });
</script>

{#if window.innerWidth < 768}
    <span class="text-red-500">
        {m.screenTooSmall()}
    </span>

{:else}

    <table>
        <thead>
            <tr>
                <th>{m.hotkey()}</th>
            </tr>
        </thead>
        <tbody>
            {#each hotkeys as hotkey, index}
                <tr>
                    <td>{hotkeyDescriptions[hotkey.action]?.() ?? hotkey.action}</td>
                    <td>

                        <button
                            class:text-textcolor={hotkey.ctrl}
                            class:text-textcolor2={!hotkey.ctrl}
                            onclick={() => {
                                updateHotkey(index, { ctrl: !hotkey.ctrl });
                            }}
                        >
                            Ctrl
                        </button>
                    </td>
                    <td>
                        <button
                            class:text-textcolor={hotkey.shift}
                            class:text-textcolor2={!hotkey.shift}
                            onclick={() => {
                                updateHotkey(index, { shift: !hotkey.shift });
                            }}
                        >
                            Shift
                        </button>
                    </td>
                    <td>
                        <button
                            class:text-textcolor={hotkey.alt}
                            class:text-textcolor2={!hotkey.alt}
                            onclick={() => {
                                updateHotkey(index, { alt: !hotkey.alt });
                            }}
                        >
                            Alt
                        </button>
                    </td>
                    <td>
                        <input
                            value={hotkey.key === ' ' ? "SPACE" : hotkey.key?.toLocaleUpperCase()}
                            class="bg-bgcolor border-none w-16"
                            onkeydown={(e) => {
                                e.preventDefault();
                                updateHotkey(index, { key: e.key });
                            }}
                        >
                    </td>
                </tr>
            {/each}
        </tbody>
    </table>
{/if}