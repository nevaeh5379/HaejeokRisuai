<script lang="ts">
  import * as m from "src/paraglide/messages";
  import { MobileGUI, selectedCharID } from "../../ts/core/stores.svelte";
  import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
  import { getCharImage } from "../../ts/character/image";
  import {
    changeCharImage,
    selectCharImg,
  } from "src/ts/character/operations";
  import { makeGroupImage } from "src/ts/process/chat/group";
  import { addCharEmotion, addingEmotion, rmCharEmotion } from "../../ts/character/emotion";
  import { PlusIcon, TrashIcon } from "@lucide/svelte";
  import IllustrationSettings from "../Setting/Pages/IllustrationSettings.svelte";
  import AdditionalAssetsSection from "./Character/AdditionalAssetsSection.svelte";
  import Check from "../UI/GUI/CheckInput.svelte";
  import CheckInput from "../UI/GUI/CheckInput.svelte";
  import Button from "../UI/GUI/Button.svelte";
  import TextInput from "../UI/GUI/TextInput.svelte";
  import TextAreaInput from "../UI/GUI/TextAreaInput.svelte";
  import SelectInput from "../UI/GUI/SelectInput.svelte";
  import OptionInput from "../UI/GUI/OptionInput.svelte";
  import Help from "../Others/Help.svelte";
  import {
    updateActiveCharacter,
    updateConfigInlayScreen,
    type CharacterConfigData,
  } from "./charConfigHelpers";

  interface Props {
    config: CharacterConfigData;
    useChatIllustrations: boolean;
  }

  let { config, useChatIllustrations }: Props = $props();
  let viewSubMenu = $state(0);
  let iconRemoveMode = $state(false);
  let emos = $derived(config.emotionImages);
</script>

{#if !$MobileGUI}
  <h2 class="mb-2 text-2xl font-bold mt-2">{m.characterDisplay()}</h2>
{/if}

<div
  class="rs-segmented-control flex w-full rounded-md border border-selected mb-4"
>
  <button
    onclick={() => {
      viewSubMenu = 0;
    }}
    class="p-2 flex-1"
    class:bg-selected={viewSubMenu === 0}
  >
    <span>
      {config.type !== "group" ? m.charIcon() : m.groupIcon()}
    </span>
  </button>
  <button
    onclick={() => {
      viewSubMenu = 1;
    }}
    class="p2 flex-1 border-r border-l border-selected"
    class:bg-selected={viewSubMenu === 1}
  >
    <span>{m.viewScreen()}</span>
  </button>
  <button
    onclick={() => {
      viewSubMenu = 2;
    }}
    class="p-2 flex-1"
    class:bg-selected={viewSubMenu === 2}
  >
    <span>{m.additionalAssets()}</span>
  </button>
</div>

{#if viewSubMenu === 0}
  {#if config.type === "group"}
    <button
      onclick={async () => {
        await selectCharImg($selectedCharID);
      }}
    >
      {#await getCharImage(config.image, "css")}
        <div
          class="rs-charconfig-avatar rounded-md h-24 w-24 shadow-lg bg-textcolor2 cursor-pointer ring-3"
        ></div>
      {:then im}
        <div
          class="rs-charconfig-avatar rounded-md h-24 w-24 shadow-lg bg-textcolor2 cursor-pointer ring-3"
          style={im}
        ></div>
      {/await}
    </button>
  {:else}
    <div
      class="rs-charconfig-card p-2 border-darkborderc border rounded-md flex flex-wrap gap-2"
    >
      {#if config.image !== "" && config.image}
        <button
          onclick={() => {
            if (
              config.type === "character" &&
              config.image !== "" &&
              config.image &&
              iconRemoveMode
            ) {
              config.image = "";
              if (config.ccAssets && config.ccAssets.length > 0) {
                void changeCharImage($selectedCharID, 0);
              }
              iconRemoveMode = false;
            }
          }}
        >
          {#await getCharImage(config.image, config.largePortrait ? "lgcss" : "css")}
            <div
              class="rs-charconfig-avatar rounded-md h-24 w-24 shadow-lg bg-textcolor2 cursor-pointer ring-3 transition-shadow"
              class:ring-red-500={iconRemoveMode}
            ></div>
          {:then im}
            <div
              class="rs-charconfig-avatar rounded-md h-24 w-24 shadow-lg bg-textcolor2 cursor-pointer ring-3 transition-shadow"
              class:ring-red-500={iconRemoveMode}
              style={im}
            ></div>
          {/await}
        </button>
      {/if}
      {#if config.ccAssets}
        {#each config.ccAssets as assets, i (assets.uri + "-" + i)}
          <button
            onclick={() => {
              if (!config.ccAssets) return;
              if (!iconRemoveMode) {
                void changeCharImage($selectedCharID, i);
              } else if (config.type === "character") {
                config.ccAssets.splice(i, 1);
                iconRemoveMode = false;
              }
            }}
          >
            {#await getCharImage(assets.uri, config.largePortrait ? "lgcss" : "css")}
              <div
                class="rs-charconfig-avatar rounded-md h-24 w-24 shadow-lg bg-textcolor2 cursor-pointer hover:ring-3 transition-shadow"
                class:ring-red-500={iconRemoveMode}
                class:ring-3={iconRemoveMode}
              ></div>
            {:then im}
              <div
                class="rs-charconfig-avatar rounded-md h-24 w-24 shadow-lg bg-textcolor2 cursor-pointer hover:ring-3 transition-shadow"
                style={im}
                class:ring-red-500={iconRemoveMode}
                class:ring-3={iconRemoveMode}
              ></div>
            {/await}
          </button>
        {/each}
      {/if}
      <button
        onclick={async () => {
          await selectCharImg($selectedCharID);
        }}
      >
        <div
          class="rs-charconfig-avatar rounded-md h-24 w-24 cursor-pointer border-darkborderc border border-dashed flex justify-center items-center hover:border-blue-500"
          style={config.largePortrait ? "height: 10.66rem;" : ""}
        >
          <PlusIcon />
        </div>
      </button>
    </div>
    <div class="flex w-full items-end justify-end mt-2">
      <button
        class={iconRemoveMode
          ? "text-red-500"
          : "text-textcolor2 hover:text-textcolor"}
        onclick={() => {
          iconRemoveMode = !iconRemoveMode;
        }}
      >
        <TrashIcon size="18" />
      </button>
    </div>
  {/if}

  {#if config.type === "character" && config.image !== ""}
    <div class="flex items-center mt-4">
      <Check
        bind:check={config.largePortrait}
        name={m.largePortrait()}
      />
    </div>
  {/if}

  {#if config.type === "group"}
    <Button onclick={makeGroupImage}>
      {m.createGroupImg()}
    </Button>
  {/if}
{:else if viewSubMenu === 1}

  {#if config.type !== "group"}
    <SelectInput
      className="mb-2"
      bind:value={config.viewScreen}
      onchange={() => {
        if (config.type === "character") {
          updateConfigInlayScreen(config);
          void updateActiveCharacter({ newGenData: config.newGenData });
        }
      }}
    >
      <OptionInput value="none">{m.none()}</OptionInput>
      <OptionInput value="emotion">{m.emotionImage()}</OptionInput>
      <OptionInput value="imggen">{m.imageGeneration()}</OptionInput>
    </SelectInput>
  {:else}
    <SelectInput className="mb-2" bind:value={config.viewScreen}>
      <OptionInput value="none">{m.none()}</OptionInput>
      <OptionInput value="single">{m.singleView()}</OptionInput>
      <OptionInput value="multiple">{m.SpacedView()}</OptionInput>
      <OptionInput value="emp">{m.emphasizedView()}</OptionInput>
    </SelectInput>
  {/if}

  {#if config.viewScreen === "emotion"}
    <span class="text-textcolor mt-6">
      {m.emotionImage()}
      <Help key="emotion" />
    </span>
    <span class="text-textcolor2 text-xs">{m.emotionWarn()}</span>

    <div
      class="rs-charconfig-card w-full max-w-full border border-selected p-2 rounded-md"
    >
      <table class="w-full max-w-full tabler">
        <tbody>
          <tr>
            <th class="font-medium w-1/3">{m.image()}</th>
            <th class="font-medium w-1/2">{m.emotion()}</th>
            <th class="font-medium"></th>
          </tr>
          {#if config.emotionImages.length === 0}
            <tr>
              <td colspan="3">{m.noImages()}</td>
            </tr>
          {:else}
            {#each emos as emo, i (emo[1] + "-" + i)}
              <tr>
                {#await getCharImage(emo[1], "plain")}
                  <td class="font-medium truncate w-1/3"></td>
                {:then im}
                  <td class="font-medium truncate w-1/3">
                    <img src={im} alt="img" class="w-full" />
                  </td>
                {/await}
                <td class="font-medium truncate w-1/2">
                  <TextInput
                    marginBottom
                    size="lg"
                    bind:value={config.emotionImages[i][0]}
                  />
                </td>
                <td>
                  <button
                    class="font-medium cursor-pointer hover:text-green-500"
                    onclick={() => {
                      void rmCharEmotion($selectedCharID, i);
                    }}
                  >
                    <TrashIcon />
                  </button>
                </td>
              </tr>
            {/each}
          {/if}
        </tbody>
      </table>
    </div>

    <div class="text-textcolor2 hover:text-textcolor mt-2 flex">
      {#if !$addingEmotion}
        <button
          class="cursor-pointer hover:text-green-500"
          onclick={() => {
            void addCharEmotion($selectedCharID);
          }}
        >
          <PlusIcon />
        </button>
      {:else}
        <span>Loading...</span>
      {/if}
    </div>

    {#if config.inlayViewScreen}
      <span class="text-textcolor mt-2">{m.imgGenInstructions()}</span>
      <TextAreaInput
        highlight
        bind:value={config.newGenData.emotionInstructions}
      />
    {/if}

    <CheckInput
      bind:check={config.inlayViewScreen}
      name={m.inlayViewScreen()}
      onChange={() => {
        if (config.type === "character") {
          if (
            config.inlayViewScreen &&
            config.additionalAssets === undefined
          ) {
            config.additionalAssets = [];
          } else if (
            !config.inlayViewScreen &&
            config.additionalAssets?.length === 0
          ) {
            config.additionalAssets = undefined;
          }

          updateConfigInlayScreen(config);
        }
      }}
    />
  {/if}
  {#if config.viewScreen === "imggen"}
    <span class="text-textcolor mt-6">
      {m.imageGeneration()}
      <Help key="imggen" />
    </span>
    <span class="text-textcolor2 text-xs">{m.emotionWarn()}</span>

    <span class="text-textcolor mt-2">{m.imgGenPrompt()}</span>
    <TextAreaInput highlight bind:value={config.newGenData.prompt} />
    <span class="text-textcolor mt-2">{m.imgGenNegatives()}</span>
    <TextAreaInput highlight bind:value={config.newGenData.negative} />
    <span class="text-textcolor mt-2">{m.imgGenInstructions()}</span>
    <TextAreaInput
      highlight
      bind:value={config.newGenData.instructions}
    />

    <CheckInput
      bind:check={config.inlayViewScreen}
      name={m.inlayViewScreen()}
      onChange={() => {
        if (config.type === "character") {
          updateConfigInlayScreen(config);
        }
      }}
    />
  {/if}
  {#if useChatIllustrations}
    <IllustrationSettings characterId={activeSelection.chaId ?? ""} />
  {/if}
{:else if viewSubMenu === 2}
  <AdditionalAssetsSection />
{/if}

<style>
  .tabler {
    table-layout: fixed;
  }

  .tabler td {
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
