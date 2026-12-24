<script lang="ts">
  import * as m from "src/paraglide/messages";
  import { MobileGUI } from "../../ts/core/stores.svelte";
  import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
  import { addGroupChar, rmCharFromGroup } from "src/ts/process/chat/group";
  import { findCharacterbyId } from "../../ts/character/lookup";
  import { getCharImage } from "../../ts/character/image";
  import { ArrowDown, ArrowUp, PlusIcon, TrashIcon, User } from "@lucide/svelte";
  import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
  import AuthorNoteEditor from "./AuthorNoteEditor.svelte";
  import BarIcon from "./BarIcon.svelte";
  import Check from "../UI/GUI/CheckInput.svelte";
  import TextInput from "../UI/GUI/TextInput.svelte";
  import TextAreaInput from "../UI/GUI/TextAreaInput.svelte";
  import Help from "../Others/Help.svelte";
  import {
    updateActiveChat,
    updateActiveGroup,
    type CharacterConfigData,
  } from "./charConfigHelpers";

  interface TokenState {
    desc: number | null;
    firstMsg: number | null;
    localNote: number | null;
  }

  interface Props {
    config: CharacterConfigData;
    tokens: TokenState;
    activeChat: Pick<ChatFields, "id" | "globalAuthorNoteId"> | null;
    licensed: string;
    greetingIndex?: number;
  }

  let {
    config,
    tokens,
    activeChat,
    licensed,
    greetingIndex = $bindable(-1),
  }: Props = $props();
  let charMainTab = $state(0);

  function moveAlternateGreetingUp(index: number): void {
    if (index <= 0 || config.type !== "character") return;
    const alternateGreetings = [...config.alternateGreetings];
    const temp = alternateGreetings[index];
    alternateGreetings[index] = alternateGreetings[index - 1];
    alternateGreetings[index - 1] = temp;
    config.alternateGreetings = alternateGreetings;
    greetingIndex = index - 1;
  }

  function moveAlternateGreetingDown(index: number): void {
    if (config.type !== "character" || index >= config.alternateGreetings.length - 1) return;
    const alternateGreetings = [...config.alternateGreetings];
    const temp = alternateGreetings[index];
    alternateGreetings[index] = alternateGreetings[index + 1];
    alternateGreetings[index + 1] = temp;
    config.alternateGreetings = alternateGreetings;
    greetingIndex = index + 1;
  }

  function addAlternateGreeting(): void {
    if (config.type !== "character") return;
    const alternateGreetings = [...config.alternateGreetings, ""];
    config.alternateGreetings = alternateGreetings;
    greetingIndex = alternateGreetings.length - 1;
  }

  function removeAlternateGreeting(index: number): void {
    if (config.type !== "character") return;
    if (activeSelection.chatId) {
      void updateActiveChat({ fmIndex: -1 });
    }
    const alternateGreetings = [...config.alternateGreetings];
    alternateGreetings.splice(index, 1);
    config.alternateGreetings = alternateGreetings;
    greetingIndex = Math.min(index, alternateGreetings.length - 1);
  }

  /**
   * Resolves a group member's thumbnail image source.
   * 그룹 구성원의 썸네일 이미지 소스를 조회함.
   *
   * @param charId - Group member character id. 그룹 구성원 캐릭터 ID.
   * @returns Image source string or empty string. 이미지 소스 문자열 또는 빈 문자열.
   */
  async function getGroupCharImage(charId: string): Promise<string> {
    const char = await findCharacterbyId(charId);
    return (
      (await getCharImage(char.image ?? "", "css", { thumbnail: true })) ?? ""
    );
  }
</script>

{#if config.type !== "group" && licensed !== "private"}
  <div class="flex flex-col flex-1 min-h-0 h-full">
    <TextInput
      size="xl"
      marginBottom
      placeholder="Character Name"
      bind:value={config.name}
    />

    <div
      class="rs-segmented-control flex w-full rounded-md border border-selected mb-3 shrink-0"
    >
      <button
        onclick={() => {
          charMainTab = 0;
        }}
        class="p-2 flex-1"
        class:bg-selected={charMainTab === 0}
      >
        <span>{m.description()}</span>
      </button>
      <button
        onclick={() => {
          charMainTab = 1;
        }}
        class="p-2 flex-1 border-r border-l border-selected"
        class:bg-selected={charMainTab === 1}
      >
        <span>{m.firstMessage()}</span>
      </button>
      <button
        onclick={() => {
          charMainTab = 2;
        }}
        class="p-2 flex-1"
        class:bg-selected={charMainTab === 2}
      >
        <span>{m.authorNote()}</span>
      </button>
    </div>

    {#if charMainTab === 0}
      <div class="flex items-center justify-between mb-1 shrink-0">
        <span class="text-textcolor flex items-center gap-1">
          {m.description()}
          <Help key="charDesc" />
        </span>
        <span class="rs-charconfig-token-badge text-textcolor2 text-sm">
          {tokens.desc ?? "…"}
          {m.tokens()}
        </span>
      </div>
      <div class="flex-1 min-h-0 flex flex-col mb-1">
        <TextAreaInput
          height="full"
          className="flex-1 h-full min-h-0"
          highlight
          autocomplete="off"
          bind:value={config.desc}
        ></TextAreaInput>
      </div>
    {:else if charMainTab === 1}
      <div class="flex items-center justify-between mb-1 shrink-0">
        <span class="text-textcolor flex items-center gap-1">
          {m.firstMessage()}
          <Help key="charFirstMessage" />
        </span>
        <span class="rs-charconfig-token-badge text-textcolor2 text-sm">
          {tokens.firstMsg ?? "…"}
          {m.tokens()}
        </span>
      </div>
      {#if config.type === "character"}
        <div class="flex items-center gap-1 mb-2 shrink-0 flex-wrap">
          <button
            type="button"
            class="px-2 py-1 text-xs rounded border border-selected transition-colors cursor-pointer"
            class:bg-selected={greetingIndex === -1}
            onclick={() => {
              greetingIndex = -1;
            }}
          >
            #1
          </button>
          {#each config.alternateGreetings as _, i (i)}
            <button
              type="button"
              class="px-2 py-1 text-xs rounded border border-selected transition-colors cursor-pointer"
              class:bg-selected={greetingIndex === i}
              onclick={() => {
                greetingIndex = i;
              }}
            >
              #{i + 2}
            </button>
          {/each}
          <button
            type="button"
            class="p-1 text-xs rounded border border-selected hover:text-green-500 transition-colors cursor-pointer"
            title={m.altGreet()}
            onclick={addAlternateGreeting}
          >
            <PlusIcon size={14} />
          </button>
        </div>
        {#if greetingIndex >= 0 && greetingIndex < config.alternateGreetings.length}
          <div class="flex items-center justify-between mb-1 shrink-0 text-xs text-textcolor2">
            <span>{m.altGreet()} #{greetingIndex + 1}</span>
            <div class="flex items-center gap-1">
              <button
                type="button"
                class="p-1 hover:text-blue-500 disabled:opacity-40 cursor-pointer"
                disabled={greetingIndex === 0}
                onclick={() => moveAlternateGreetingUp(greetingIndex)}
              >
                <ArrowUp size={14} />
              </button>
              <button
                type="button"
                class="p-1 hover:text-blue-500 disabled:opacity-40 cursor-pointer"
                disabled={greetingIndex === config.alternateGreetings.length - 1}
                onclick={() => moveAlternateGreetingDown(greetingIndex)}
              >
                <ArrowDown size={14} />
              </button>
              <button
                type="button"
                class="p-1 hover:text-red-500 cursor-pointer"
                onclick={() => removeAlternateGreeting(greetingIndex)}
              >
                <TrashIcon size={14} />
              </button>
            </div>
          </div>
          <div class="flex-1 min-h-0 flex flex-col mb-1">
            <TextAreaInput
              height="full"
              className="flex-1 h-full min-h-0"
              highlight
              autocomplete="off"
              placeholder="..."
              bind:value={config.alternateGreetings[greetingIndex]}
            ></TextAreaInput>
          </div>
        {:else}
          <div class="flex-1 min-h-0 flex flex-col mb-1">
            <TextAreaInput
              height="full"
              className="flex-1 h-full min-h-0"
              highlight
              autocomplete="off"
              bind:value={config.firstMessage}
            ></TextAreaInput>
          </div>
        {/if}
      {:else}
        <div class="flex-1 min-h-0 flex flex-col mb-1">
          <TextAreaInput
            height="full"
            className="flex-1 h-full min-h-0"
            highlight
            autocomplete="off"
            bind:value={config.firstMessage}
          ></TextAreaInput>
        </div>
      {/if}
    {:else if charMainTab === 2}
      <div class="flex items-center justify-between mb-1 shrink-0">
        <span class="text-textcolor flex items-center gap-1">
          {m.authorNote()}
          <Help key="chatNote" />
        </span>
        {#if !activeChat?.globalAuthorNoteId}
          <span class="rs-charconfig-token-badge text-textcolor2 text-sm">
            {tokens.localNote ?? "…"}
            {m.tokens()}
          </span>
        {/if}
      </div>
      <div class="flex-1 min-h-0 flex flex-col mb-1">
        {#key `${activeSelection.chaId}/${activeChat?.id}`}
          <AuthorNoteEditor chatId={activeChat?.id ?? ""} />
        {/key}
      </div>
    {/if}
  </div>
{:else if licensed !== "private" && config.type === "group"}
  <TextInput
    size="xl"
    marginBottom
    placeholder="Group Name"
    bind:value={config.name}
  />
  <span class="text-textcolor">{m.character()}</span>
  <div class="rs-charconfig-card p-4 gap-2 bg-bgcolor rounded-lg char-grid">
    {#if (config.characters?.length ?? 0) === 0}
      <span class="text-textcolor2">No Character</span>
    {:else}
      <div></div>
      <div class="text-center">{m.talkness()}</div>
      <div class="text-center">{m.active()}</div>
      {#each config.characters ?? [] as char, i (char + "-" + i)}
        {#await getGroupCharImage(char)}
          <BarIcon
            onClick={() => {
              void rmCharFromGroup(i);
            }}
          >
            <User />
          </BarIcon>
        {:then im}
          <BarIcon
            onClick={() => {
              void rmCharFromGroup(i);
            }}
            additionalStyle={im}
          />
        {/await}
        <div class="flex items-center px-2 py-3">
          {#each [1, 2, 3, 4, 5, 6] as barIndex (barIndex)}
            <button
              class="bg-selected h-full flex-1 border-r-bgcolor border-r"
              aria-labelledby="loading"
              class:bg-green-500={(config.characterTalks?.[i] ?? 0) >=
                (1 / 6) * barIndex}
              class:bg-selected={(config.characterTalks?.[i] ?? 0) <
                (1 / 6) * barIndex}
              class:rounded-l-lg={barIndex === 1}
              class:rounded-r-lg={barIndex === 6}
              onclick={() => {
                if (
                  config.type === "group" &&
                  config.characterTalks
                ) {
                  const characterTalks = [...config.characterTalks];
                  characterTalks[i] = (1 / 6) * barIndex;
                  void updateActiveGroup({ characterTalks });
                }
              }}
            ></button>
          {/each}
        </div>
        <div class="flex items-center justify-center">
          <Check
            margin={false}
            check={config.characterActive?.[i] ?? false}
            onChange={(v: boolean) => {
              if (!config.characterActive) return;
              const characterActive = [...config.characterActive];
              characterActive[i] = v;
              void updateActiveGroup({ characterActive });
            }}
          />
        </div>
      {/each}
    {/if}
  </div>
  <div class="text-textcolor2 mt-1 flex mb-6">
    <button
      onclick={() => {
      void addGroupChar();
    }}
      class="hover:text-textcolor cursor-pointer"
    >
      <PlusIcon />
    </button>
  </div>

  <span class="text-textcolor">
    {m.authorNote()}
    <Help key="chatNote" />
  </span>
  {#key `${activeSelection.chaId}/${activeChat?.id}`}
    <AuthorNoteEditor chatId={activeChat?.id ?? ""} />
  {/key}
  {#if !activeChat?.globalAuthorNoteId}
    <span class="text-textcolor2 mb-6 text-sm">
      {tokens.localNote ?? "…"}
      {m.tokens()}
    </span>
  {/if}

  {#if !$MobileGUI}
    <div class="flex mt-2 items-center">
      <Check
        check={config.orderByOrder ?? false}
        onChange={(v: boolean) =>
          void updateActiveGroup({ orderByOrder: v })}
        name={m.orderByOrder()}
      />
    </div>
  {/if}
{/if}

<style>
  .char-grid {
    display: grid;
    grid-template-columns: auto 1fr auto;
  }
</style>
