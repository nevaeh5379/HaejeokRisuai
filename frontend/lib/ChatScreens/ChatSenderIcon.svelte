<script lang="ts">
  import { BotIcon, UserIcon } from "@lucide/svelte";
  import { HideIconStore } from "../../ts/core/stores.svelte";

  interface Props {
    blankMessage: boolean;
    playground: boolean;
    img: string | Promise<string>;
    largePortrait: boolean;
    iconsize: number;
    name: string;
    rounded?: boolean;
    styleFix?: string;
  }

  let {
    blankMessage,
    playground,
    img,
    largePortrait,
    iconsize,
    name,
    rounded = false,
    styleFix = undefined,
  }: Props = $props();

  let iconSize = $derived(
    `height:${(iconsize * 3.5) / 100}rem;width:${(iconsize * 3.5) / 100}rem;min-width:${(iconsize * 3.5) / 100}rem`,
  );
  let portraitSize = $derived(
    `height:${(iconsize * 3.5) / 100 / 0.75}rem;width:${(iconsize * 3.5) / 100}rem;min-width:${(iconsize * 3.5) / 100}rem`,
  );
</script>

{#if !blankMessage && !$HideIconStore}
  {#if playground}
    <div
      class="rs-chat-avatar shadow-lg border-textcolor2 border flex justify-center items-center text-textcolor2"
      style={styleFix ?? iconSize}
      class:rounded-md={rounded}
      class:rounded-full={rounded}
    >
      {#if name === "assistant"}
        <BotIcon />
      {:else}
        <UserIcon />
      {/if}
    </div>
  {:else}
    {#await img}
      <div
        class="rs-chat-avatar shadow-lg bg-textcolor2"
        style={styleFix ?? iconSize}
        class:rounded-md={!rounded}
        class:rounded-full={rounded}
      ></div>
    {:then source}
      {#if largePortrait && !rounded}
        <div
          class="rs-chat-avatar shadow-lg bg-textcolor2"
          style={source + (styleFix ?? portraitSize)}
          class:rounded-md={!rounded}
          class:rounded-full={rounded}
        ></div>
      {:else}
        <div
          class="rs-chat-avatar shadow-lg bg-textcolor2"
          style={source + (styleFix ?? iconSize)}
          class:rounded-md={!rounded}
          class:rounded-full={rounded}
        ></div>
      {/if}
    {/await}
  {/if}
{/if}
