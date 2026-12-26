<script lang="ts">
  import * as m from "src/paraglide/messages";
  import { selectedCharID, ShowRealmFrameStore } from "../../ts/core/stores.svelte";
  import { alertRisuServiceTOS } from "../../ts/gui/alert";
  import { exportChar } from "src/ts/character/cards/export";
  import { removeChar } from "src/ts/character/operations";
  import Button from "../UI/GUI/Button.svelte";
  import type { CharacterConfigData } from "./charConfigHelpers";

  interface Props {
    config: CharacterConfigData;
  }

  let { config }: Props = $props();
</script>

{#if config.license !== "private" && config.license !== "CC BY-NC-SA 4.0" && config.license !== "CC BY-SA 4.0"}
  <Button
    size="lg"
    onclick={async () => {
      if (await alertRisuServiceTOS()) {
        $ShowRealmFrameStore = "character";
      }
    }}
    className="mt-2"
  >
    {#if config.realmId}
      {m.updateRealm()}
    {:else}
      {m.shareCloud()}
    {/if}
  </Button>
{/if}

{#if config.license !== "private" && config.license !== "CC BY-NC-SA 4.0" && config.license !== "CC BY-SA 4.0" && config.license !== "CC BY-ND 4.0" && config.license !== "CC BY-NC-ND 4.0"}
  <Button
    size="sm"
    onclick={async () => {
      await exportChar($selectedCharID);
    }}
    className="mt-2"
  >
    {m.exportCharacter()}
  </Button>
{/if}

<Button
  onclick={async () => {
    await removeChar($selectedCharID, config.name);
  }}
  className="mt-2"
  size="sm"
>
  {config.type === "group"
    ? m.removeGroup()
    : m.removeCharacter()}
</Button>
