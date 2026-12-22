<script lang="ts">
  import { ChevronRightIcon } from "@lucide/svelte";
  import * as m from "src/paraglide/messages";
  import { alertStore } from "src/ts/core/stores.svelte";
  import { isTauriWindows } from "src/ts/core/platform";
  import Help from "./Help.svelte";

  interface Props {
    useExperimental: boolean;
  }

  let { useExperimental }: Props = $props();
</script>

{#if $alertStore.type === "addchar"}
        <div class="w-2xl flex flex-col max-w-full">
          <button
            class="border-darkborderc border py-12 px-8 flex rounded-md hover:ring-2 justify-center items-center"
            onclick={(e) => {
              e.stopPropagation();
              e.preventDefault();
              alertStore.set({
                type: "none",
                msg: "importFromRealm",
              });
            }}
          >
            <div class="flex flex-col justify-start items-start">
              <span class="text-2xl font-bold">{m.importFromRealm()}</span>
              <span class="text-textcolor2">
                {m.importFromRealmDesc()}
              </span>
            </div>
            <div class="ml-9 float-right flex-1 flex justify-end">
              <ChevronRightIcon />
            </div>
          </button>
          <button
            class="border-darkborderc border py-2 px-8 flex rounded-md hover:ring-2 items-center mt-2"
            onclick={(e) => {
              e.stopPropagation();
              e.preventDefault();
              alertStore.set({
                type: "none",
                msg: "importCharacter",
              });
            }}
          >
            <div class="flex flex-col justify-start items-start">
              <span>{m.importCharacter()}</span>
            </div>
            <div class="ml-9 float-right flex-1 flex justify-end">
              <ChevronRightIcon />
            </div>
          </button>
          <button
            class="border-darkborderc border py-2 px-8 flex rounded-md hover:ring-2 items-center mt-2"
            onclick={(e) => {
              e.stopPropagation();
              e.preventDefault();
              alertStore.set({
                type: "none",
                msg: "createfromScratch",
              });
            }}
          >
            <div class="flex flex-col justify-start items-start">
              <span>{m.createfromScratch()}</span>
            </div>
            <div class="ml-9 float-right flex-1 flex justify-end">
              <ChevronRightIcon />
            </div>
          </button>
          <button
            class="border-darkborderc border py-2 px-8 flex rounded-md hover:ring-2 items-center mt-2"
            onclick={(e) => {
              e.stopPropagation();
              e.preventDefault();
              alertStore.set({
                type: "none",
                msg: "createGroup",
              });
            }}
          >
            <div class="flex flex-col justify-start items-start">
              <span>{m.createGroup()}</span>
            </div>
            <div class="ml-9 float-right flex-1 flex justify-end">
              <ChevronRightIcon />
            </div>
          </button>
          <button
            class="border-darkborderc border py-2 px-8 flex rounded-md hover:ring-2 items-center mt-2"
            onclick={(e) => {
              e.stopPropagation();
              e.preventDefault();
              alertStore.set({
                type: "none",
                msg: "cancel",
              });
            }}
          >
            <div class="flex flex-col justify-start items-start">
              <span>{m.cancel()}</span>
            </div>
          </button>
        </div>
      {:else}
        <div class="w-2xl flex flex-col max-w-full">
          <h1 class="text-xl mb-4 font-bold">
            {m.chatOptions()}
          </h1>
          <button
            class="border-darkborderc border py-2 px-8 flex rounded-md hover:ring-2 items-center mt-2"
            onclick={() => alertStore.set({ type: "none", msg: "4" })}
          >
            <span>{m.aiChatTitle()}</span>
            <ChevronRightIcon class="ml-auto" />
          </button>
          <button
            class="border-darkborderc border py-2 px-8 flex rounded-md hover:ring-2 items-center mt-2"
            onclick={() => {
              alertStore.set({
                type: "none",
                msg: "0",
              });
            }}
          >
            <div class="flex flex-col justify-start items-start">
              <span>{m.createCopy()}</span>
            </div>
            <div class="ml-9 float-right flex-1 flex justify-end">
              <ChevronRightIcon />
            </div>
          </button>
          <button
            class="border-darkborderc border py-2 px-8 flex rounded-md hover:ring-2 items-center mt-2"
            onclick={() => {
              alertStore.set({
                type: "none",
                msg: "1",
              });
            }}
          >
            <div class="flex flex-col justify-start items-start">
              <span>{m.bindPersona()}</span>
            </div>
            <div class="ml-9 float-right flex-1 flex justify-end">
              <ChevronRightIcon />
            </div>
          </button>
          {#if useExperimental}
            <button
              class="border-darkborderc border py-2 px-8 flex rounded-md hover:ring-2 items-center mt-2"
              onclick={() => {
                alertStore.set({
                  type: "none",
                  msg: "2",
                });
              }}
            >
              <div class="flex flex-col justify-start items-start">
                <span>
                  {m.createMultiuserRoom()}
                  <Help key="experimental" />
                </span>
              </div>
              <div class="ml-9 float-right flex-1 flex justify-end">
                <ChevronRightIcon />
              </div>
            </button>
          {/if}
          {#if isTauriWindows}
            <button
              class="border-darkborderc border py-2 px-8 flex rounded-md hover:ring-2 items-center mt-2"
              onclick={() => {
                alertStore.set({
                  type: "none",
                  msg: "3",
                });
              }}
            >
              <div class="flex flex-col justify-start items-start">
                <span>{m.createDesktopShortcut()}</span>
              </div>
              <div class="ml-9 float-right flex-1 flex justify-end">
                <ChevronRightIcon />
              </div>
            </button>
          {/if}
          <button
            class="border-darkborderc border py-2 px-8 flex rounded-md hover:ring-2 items-center mt-2"
            onclick={() => {
              alertStore.set({
                type: "none",
                msg: "cancel",
              });
            }}
          >
            <div class="flex flex-col justify-start items-start">
              <span>{m.cancel()}</span>
            </div>
          </button>
        </div>
{/if}
