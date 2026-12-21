<script lang="ts">
  import * as m from "src/paraglide/messages";
  import { MobileGUI, hypaV3ModalOpen } from "../../ts/core/stores.svelte";
  import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { batchStorageNotifications } from "src/ts/storage/sql/storageEvents.svelte";
  import { applyModule } from "src/ts/process/modules/modules";
  import { convertCharacterToModule } from "src/ts/character/convert";
  import { alertNormal, showHypaV2Alert } from "../../ts/gui/alert";
  import { PlusIcon, TrashIcon, ArrowUp, ArrowDown } from "@lucide/svelte";
  import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
  import {
    toLegacyCharacter,
    updateActiveChat,
    type CharacterConfigData,
  } from "./charConfigHelpers";
  import Check from "../UI/GUI/CheckInput.svelte";
  import Button from "../UI/GUI/Button.svelte";
  import TextInput from "../UI/GUI/TextInput.svelte";
  import NumberInput from "../UI/GUI/NumberInput.svelte";
  import TextAreaInput from "../UI/GUI/TextAreaInput.svelte";
  import MultiLangInput from "../UI/GUI/MultiLangInput.svelte";
  import Help from "../Others/Help.svelte";

  interface Props {
    config: CharacterConfigData;
    activeChat: Pick<ChatFields, "supaMemoryData"> | null;
    showUnrecommended: boolean;
    supaModelType: string;
    hypav2: boolean;
    hypaV3: boolean;
  }

  let {
    config,
    activeChat,
    showUnrecommended,
    supaModelType,
    hypav2,
    hypaV3,
  }: Props = $props();

  /**
   * Moves an alternate greeting one position upward.
   * 대체 인사말을 한 칸 위로 이동합니다.
   *
   * @param index - Greeting index to move. 이동할 인사말 인덱스입니다.
   */
  function moveAlternateGreetingUp(index: number): void {
    if (index === 0) return;
    if (config.type === "character") {
      const alternateGreetings = [...config.alternateGreetings];
      const temp = alternateGreetings[index];
      alternateGreetings[index] = alternateGreetings[index - 1];
      alternateGreetings[index - 1] = temp;
      config.alternateGreetings = alternateGreetings;
    }
  }

  /**
   * Moves an alternate greeting one position downward.
   * 대체 인사말을 한 칸 아래로 이동합니다.
   *
   * @param index - Greeting index to move. 이동할 인사말 인덱스입니다.
   */
  function moveAlternateGreetingDown(index: number): void {
    if (index === config.alternateGreetings.length - 1) return;
    if (config.type === "character") {
      const alternateGreetings = [...config.alternateGreetings];
      const temp = alternateGreetings[index];
      alternateGreetings[index] = alternateGreetings[index + 1];
      alternateGreetings[index + 1] = temp;
      config.alternateGreetings = alternateGreetings;
    }
  }

  /**
   * Persists the super-memory textarea value to the active chat.
   * 슈퍼 메모리 텍스트 영역 값을 활성 채팅에 저장합니다.
   *
   * @param event - Change event from the textarea or div. 텍스트 영역 또는 div의 변경 이벤트입니다.
   */
  function handleSupaMemoryChange(event: {
    currentTarget: HTMLTextAreaElement | HTMLDivElement;
  }): void {
    const target = event.currentTarget;
    const value =
      target instanceof HTMLTextAreaElement ? target.value : target.textContent;
    void updateActiveChat({ supaMemoryData: value });
  }
</script>

{#if !$MobileGUI}
  <h2 class="mb-2 text-2xl font-bold mt-2">{m.advancedSettings()}</h2>
{/if}
{#if config.type !== "group"}
  <span class="text-textcolor mt-2">Bias <Help key="bias" /></span>
  <div
    class="rs-charconfig-card w-full max-w-full border border-selected rounded-md p-2 mb-2"
  >
    <table class="w-full max-w-full tabler mt-2">
      <tbody>
        <tr>
          <th class="font-medium w-1/2">Bias</th>
          <th class="font-medium w-1/3">{m.value()}</th>
          <th>
            <button
              class="font-medium cursor-pointer hover:text-green-500"
              onclick={() => {
                if (config.type === "character") {
                  config.bias.push(["", 0]);
                }
              }}
            >
              <PlusIcon />
            </button>
          </th>
        </tr>
        {#if config.bias.length === 0}
          <tr>
            <td colspan="3">{m.noBias()}</td>
          </tr>
        {/if}
        {#each config.bias as bias, i (bias[0] + "-" + i)}
          <tr class="align-middle text-center">
            <td class="font-medium truncate w-1/2">
              <TextInput
                fullh
                fullwidth
                bind:value={config.bias[i][0]}
                placeholder="string"
              />
            </td>
            <td class="font-medium truncate w-1/3">
              <NumberInput
                fullh
                fullwidth
                bind:value={config.bias[i][1]}
                max={100}
                min={-100}
              />
            </td>
            <td>
              <button
                class="font-medium flex justify-center items-center w-full h-full cursor-pointer hover:text-green-500"
                onclick={() => {
                  if (config.type === "character") {
                    config.bias.splice(i, 1);
                  }
                }}
              >
                <TrashIcon />
              </button>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>

  <span class="text-textcolor">
    {m.exampleMessage()}
    <Help key="exampleMessage" />
  </span>
  <TextAreaInput
    highlight
    margin="both"
    autocomplete="off"
    bind:value={config.exampleMessage}
  ></TextAreaInput>

  <span class="text-textcolor">
    {m.creatorNotes()}
    <Help key="creatorQuotes" />
  </span>
  <MultiLangInput
    bind:value={config.creatorNotes}
    className="my-2"
    onInput={() => {
      config.removedQuotes = false;
    }}
  ></MultiLangInput>

  <span class="text-textcolor">
    {m.systemPrompt()}
    <Help key="systemPrompt" />
  </span>
  <TextAreaInput
    highlight
    margin="both"
    autocomplete="off"
    bind:value={config.systemPrompt}
  ></TextAreaInput>

  <span class="text-textcolor">
    {m.replaceGlobalNote()}
    <Help key="replaceGlobalNote" />
  </span>
  <TextAreaInput
    highlight
    margin="both"
    autocomplete="off"
    bind:value={config.replaceGlobalNote}
  ></TextAreaInput>

  <span class="text-textcolor mt-2">
    {m.additionalText()}
    <Help key="additionalText" />
  </span>
  <TextAreaInput
    highlight
    margin="both"
    autocomplete="off"
    bind:value={config.additionalText}
  ></TextAreaInput>

  {#if showUnrecommended || config.personality.length > 3}
    <span class="text-textcolor">
      {m.personality()}
      <Help key="personality" unrecommended />
    </span>
    <TextAreaInput
      highlight
      margin="both"
      autocomplete="off"
      bind:value={config.personality}
    ></TextAreaInput>
  {/if}
  {#if showUnrecommended || config.scenario.length > 3}
    <span class="text-textcolor">
      {m.scenario()}
      <Help key="scenario" unrecommended />
    </span>
    <TextAreaInput
      highlight
      margin="both"
      autocomplete="off"
      bind:value={config.scenario}
    ></TextAreaInput>
  {/if}

  <span class="text-textcolor mt-2">
    {m.defaultVariables()}
    <Help key="defaultVariables" />
  </span>
  <TextAreaInput
    margin="both"
    autocomplete="off"
    bind:value={config.defaultVariables}
  ></TextAreaInput>

  <span class="text-textcolor mt-2">
    {m.translatorNote()}
    <Help key="translatorNote" />
  </span>
  <TextAreaInput
    margin="both"
    autocomplete="off"
    bind:value={config.translatorNote}
  ></TextAreaInput>

  <span class="text-textcolor mt-2">
    {m.customPromptTemplateToggle()}
    <Help key="customPromptTemplateToggle" />
  </span>
  <TextAreaInput
    margin="both"
    autocomplete="off"
    bind:value={config.customModuleToggle}
  ></TextAreaInput>

  <span class="text-textcolor">{m.creator()}</span>
  <TextInput
    size="sm"
    autocomplete="off"
    bind:value={config.additionalData.creator}
  />

  <span class="text-textcolor">{m.CharVersion()}</span>
  <TextInput
    size="sm"
    bind:value={config.additionalData.character_version}
  />

  <span class="text-textcolor">
    {m.nickname()}
    <Help key="nickname" />
  </span>
  <TextInput size="sm" bind:value={config.nickname} />

  <span class="text-textcolor">{m.depthPrompt()}</span>
  <div class="flex justify-center items-center">
    <NumberInput
      size="sm"
      bind:value={config.depth_prompt.depth}
      className="w-12"
    />
    <TextInput
      size="sm"
      bind:value={config.depth_prompt.prompt}
      className="flex-1"
    />
  </div>

  <span class="text-textcolor mt-2">{m.altGreet()}</span>
  <div
    class="rs-charconfig-card w-full max-w-full border border-selected rounded-md p-2"
  >
    <table class="contain w-full max-w-full tabler mt-2">
      <tbody>
        <tr>
          <th class="font-medium">{m.value()}</th>
          <th class="font-medium cursor-pointer w-8">
            <button
              class="hover:text-green-500"
              onclick={() => {
                if (config.type === "character") {
                  const alternateGreetings = config.alternateGreetings;
                  alternateGreetings.push("");
                  config.alternateGreetings = alternateGreetings;
                }
              }}
            >
              <PlusIcon />
            </button>
          </th>
        </tr>
        {#if config.alternateGreetings.length === 0}
          <tr>
            <td colspan="3">{m.noData()}</td>
          </tr>
        {/if}
        {#each config.alternateGreetings as bias, i (bias.length + "-" + i)}
          <tr>
            <td class="font-medium truncate">
              <TextAreaInput
                highlight
                bind:value={config.alternateGreetings[i]}
                placeholder="..."
                fullwidth
              />
            </td>
            <th class="font-medium cursor-pointer w-8">
              <div class="flex flex-col items-center">
                <button
                  class="hover:text-blue-500 p-1"
                  onclick={() => moveAlternateGreetingUp(i)}
                  disabled={i === 0}
                >
                  <ArrowUp size={16} />
                </button>
                <button
                  class="hover:text-blue-500 p-1"
                  onclick={() => moveAlternateGreetingDown(i)}
                  disabled={i === config.alternateGreetings.length - 1}
                >
                  <ArrowDown size={16} />
                </button>
                <button
                  class="hover:text-red-500 p-1"
                  onclick={() => {
                    if (config.type === "character") {
                      if (activeSelection.chatId) {
                        void updateActiveChat({ fmIndex: -1 });
                      }
                      const alternateGreetings = [
                        ...config.alternateGreetings,
                      ];
                      alternateGreetings.splice(i, 1);
                      config.alternateGreetings = alternateGreetings;
                    }
                  }}
                >
                  <TrashIcon size={16} />
                </button>
              </div>
            </th>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>

  <div class="flex items-center mt-4">
    <Check
      bind:check={config.lowLevelAccess}
      name={m.lowLevelAccess()}
    />
    <span>
      <Help key="lowLevelAccess" name={m.lowLevelAccess()} />
    </span>
  </div>

  <div class="flex items-center mt-4">
    <Check
      bind:check={config.hideChatIcon}
      name={m.hideChatIcon()}
    />
  </div>

  <div class="flex items-center mt-4">
    <Check bind:check={config.utilityBot} name={m.utilityBot()} />
    <span> <Help key="utilityBot" name={m.utilityBot()} /></span>
  </div>

  <div class="flex items-center mt-4">
    <Check
      bind:check={config.escapeOutput}
      name={m.escapeOutput()}
    />
  </div>

  {#if supaModelType !== "none" && hypav2}
    <Button
      onclick={() => {
        void updateActiveChat({
          hypaV2Data: {
            lastMainChunkID: 0,
            mainChunks: [],
            chunks: [],
          },
        });
        showHypaV2Alert();
      }}
      className="mt-4"
    >
      {m.hypaMemoryV2Modal()}
    </Button>
  {:else if hypaV3}
    <Button
      onclick={() => {
        $hypaV3ModalOpen = true;
      }}
      className="mt-4"
    >
      {m.hypaMemoryV3Modal()}
    </Button>
  {:else if (activeChat?.supaMemoryData && activeChat.supaMemoryData.length > 4) || config.supaMemory}
    <span class="text-textcolor mt-4">{m.SuperMemory()}</span>
    <TextAreaInput
      margin="both"
      autocomplete="off"
      value={activeChat?.supaMemoryData ?? ""}
      onchange={handleSupaMemoryChange}
    ></TextAreaInput>
  {/if}

  <Button onclick={applyModule} className="mt-4">
    {m.applyModule()}
  </Button>

  <Button
    onclick={async () => {
      const char = config;
      if (char.type === "group") {
        return;
      }
      const convertedModule = convertCharacterToModule(toLegacyCharacter(char));
      const sql = await getSqlStorage();
      await batchStorageNotifications(async () => {
        const created = await sql.module.create(
          convertedModule.name || "Untitled Module",
        );
        const { id, ...patch } = convertedModule;
        if (id.length === 0) return;
        await created.update(patch);
        const currentOrder = (await sql.setting.get("moduleOrder")) ?? [];
        if (!currentOrder.includes(created.id)) {
          await sql.setting.set("moduleOrder", [
            ...currentOrder,
            created.id,
          ]);
        }
      });
      alertNormal(m.successfullyConverted());
    }}
    className="mt-4"
  >
    {m.convertToModule()}
  </Button>
{:else}
  {#if (activeChat?.supaMemoryData && activeChat.supaMemoryData.length > 4) || config.supaMemory}
    <span class="text-textcolor mt-4">{m.SuperMemory()}</span>
    <TextAreaInput
      margin="both"
      autocomplete="off"
      value={activeChat?.supaMemoryData ?? ""}
      onchange={handleSupaMemoryChange}
    ></TextAreaInput>
  {/if}

  <div class="flex items-center mt-4">
    <Check
      bind:check={config.lowLevelAccess}
      name={m.lowLevelAccess()}
    />
    <span>
      <Help key="lowLevelAccess" name={m.lowLevelAccess()} />
    </span>
  </div>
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
