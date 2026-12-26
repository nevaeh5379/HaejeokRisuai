<script lang="ts">
  import * as m from "src/paraglide/messages";
  import { MobileGUI } from "../../ts/core/stores.svelte";
  import { exportRegex, importRegex } from "src/ts/process/scripts/scripts";
  import { PlusIcon, DownloadIcon, HardDriveUploadIcon } from "@lucide/svelte";
  import TextAreaInput from "../UI/GUI/TextAreaInput.svelte";
  import RegexList from "./Scripts/RegexList.svelte";
  import TriggerList from "./Scripts/TriggerList.svelte";
  import OnboardingEditor from "./OnboardingEditor.svelte";
  import Help from "../Others/Help.svelte";
  import type { CharacterConfigData } from "./charConfigHelpers";

  interface Props {
    config: CharacterConfigData;
    showUnrecommended: boolean;
  }

  let { config, showUnrecommended }: Props = $props();
</script>

{#if config.type === "character"}
  {#if !$MobileGUI}
    <h2 class="mb-2 text-2xl font-bold mt-2">{m.scripts()}</h2>
  {/if}

  <span class="text-textcolor mt-2">
    {m.backgroundHTML()}
    <Help key="backgroundHTML" />
  </span>
  <TextAreaInput
    highlight
    margin="both"
    autocomplete="off"
    popupLanguage="html"
    bind:value={config.backgroundHTML}
  ></TextAreaInput>

  <span class="text-textcolor mt-4">
    {m.regexScript()}
    <Help key="regexScript" />
  </span>
  <RegexList bind:value={config.customscript} />
  <div class="text-textcolor2 mt-2 flex gap-2">
    <button
      class="font-medium cursor-pointer hover:text-green-500"
      onclick={() => {
        if (config.type === "character") {
          const script = config.customscript;
          script.push({
            comment: "",
            in: "",
            out: "",
            type: "editinput",
          });
          config.customscript = script;
        }
      }}
    >
      <PlusIcon />
    </button>
    <button
      class="font-medium cursor-pointer hover:text-green-500"
      onclick={() => {
        void exportRegex(config.customscript);
      }}
    >
      <DownloadIcon />
    </button>
    <button
      class="font-medium cursor-pointer hover:text-green-500"
      onclick={async () => {
        config.customscript = await importRegex(config.customscript);
      }}
    >
      <HardDriveUploadIcon />
    </button>
  </div>

  <span class="text-textcolor mt-4">
    {m.triggerScript()}
    <Help key="triggerScript" />
  </span>
  <TriggerList
    bind:value={config.triggerscript}
    lowLevelAble={config.lowLevelAccess}
  />

  <OnboardingEditor />

  {#if config.virtualscript || showUnrecommended}
    <span class="text-textcolor mt-4">
      {m.charjs()}
      <Help key="charjs" unrecommended />
    </span>
    <TextAreaInput
      margin="both"
      autocomplete="off"
      bind:value={config.virtualscript}
    ></TextAreaInput>
  {/if}
{/if}
