<script lang="ts">
    import GlobalAuthorNoteSettings from "./GlobalAuthorNoteSettings.svelte";
    import { advancedSettingsItems } from "src/ts/setting/advancedSettingsData";
    import { usesAndroidNativeIntegration } from "src/ts/android/androidNativeIntegration";
    import SettingRenderer from "../SettingRenderer.svelte";
    import AndroidIntegrationSettings from "./AndroidIntegrationSettings.svelte";
    import * as m from "src/paraglide/messages";
    import { canChooseUpdateChannel, getUpdateChannel, setUpdateChannel } from "src/ts/core/updateChannel";
    import SelectInput from "../../UI/GUI/SelectInput.svelte";

    function changeChannel(event: Event & { currentTarget: HTMLSelectElement }) {
        setUpdateChannel(event.currentTarget.value);
    }
</script>

{#await canChooseUpdateChannel() then available}
    {#if available}
        <div class="mb-4">
            <label class="flex items-center justify-between gap-2">
                {m.updateChannel()}
                <SelectInput value={getUpdateChannel()} onchange={changeChannel}>
                    <option value="stable">{m.updateStable()} (vYY.M.N)</option>
                    <option value="build">{m.updateBuild()} (bxxxx)</option>
                </SelectInput>
            </label>
            <p class="text-sm text-textcolor2 mt-1">{m.updateChannelHint()}</p>
        </div>
    {/if}
{/await}

<GlobalAuthorNoteSettings />
<SettingRenderer items={advancedSettingsItems} />
{#if usesAndroidNativeIntegration()}
    <AndroidIntegrationSettings />
{/if}
