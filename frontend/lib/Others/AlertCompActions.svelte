<script lang="ts">
  import { User } from "@lucide/svelte";
  import type { SqlCharacterListItem } from "@risuai/storage-core/sqlStorage";
  import { alertStore } from "src/ts/core/stores.svelte";
  import { getCharImage } from "src/ts/character/image";
  import BarIcon from "../SideBars/BarIcon.svelte";
  import TextInput from "../UI/GUI/TextInput.svelte";
  import Button from "../UI/GUI/Button.svelte";
  import { isLegalConfigured } from "./AlertCompUtils";

  interface Props {
    characterItems: SqlCharacterListItem[];
  }

  let { characterItems }: Props = $props();
</script>

      {#if $alertStore.type === "ask" || $alertStore.type === "pluginconfirm"}
        <div class="flex gap-2 w-full">
          <Button
            className="mt-4 grow"
            onclick={() => {
              alertStore.set({
                type: "none",
                msg: "yes",
              });
            }}
          >
            YES
          </Button>
          <Button
            className="mt-4 grow"
            onclick={() => {
              alertStore.set({
                type: "none",
                msg: "no",
              });
            }}
          >
            NO
          </Button>
        </div>
      {:else if ($alertStore.type === "tos" || $alertStore.type === "risu-tos") && isLegalConfigured()}
        <div class="flex gap-2 w-full">
          <Button
            className="mt-4 grow"
            onclick={() => {
              alertStore.set({
                type: "none",
                msg: "yes",
              });
            }}
          >
            Accept
          </Button>
          <Button
            styled="outlined"
            className="mt-4 grow"
            onclick={() => {
              alertStore.set({
                type: "none",
                msg: "no",
              });
            }}
          >
            Do not Accept
          </Button>
        </div>
      {:else if $alertStore.type === "select"}
        {@const hasDisplay = $alertStore.msg.startsWith("__DISPLAY__")}
        {#if hasDisplay}
          {@const parts = $alertStore.msg.substring(11).split("||")}
          <div class="mb-4 text-textcolor">{parts[0]}</div>
          {#each parts.slice(1) as n, i (i)}
            <Button
              className="mt-4"
              onclick={() => {
                alertStore.set({
                  type: "none",
                  msg: i.toString(),
                });
              }}
            >
              {n}
            </Button>
          {/each}
        {:else}
          {@const parts = $alertStore.msg.split("||")}
          {#each parts as n, i (i)}
            <Button
              className="mt-4"
              onclick={() => {
                alertStore.set({
                  type: "none",
                  msg: i.toString(),
                });
              }}
            >
              {n}
            </Button>
          {/each}
        {/if}
      {:else if $alertStore.type === "error" || $alertStore.type === "normal" || $alertStore.type === "markdown"}
        <Button
          className={$alertStore.mascot === "help"
            ? "mt-2.5 py-1.5 font-bold"
            : "mt-4"}
          onclick={() => {
            alertStore.set({
              type: "none",
              msg: "",
            });
          }}
        >
          OK
        </Button>
      {:else if $alertStore.type === "input"}
        <TextInput
          value={$alertStore.defaultValue ?? ""}
          id="alert-input"
          autocomplete="off"
          marginTop
          list="alert-input-list"
        />
        <Button
          className="mt-4"
          onclick={() => {
            alertStore.set({
              type: "none",
              msg: document.querySelector<HTMLInputElement>("#alert-input")?.value ?? "",
            });
          }}
        >
          OK
        </Button>
        {#if $alertStore.datalist}
          <datalist id="alert-input-list">
            {#each $alertStore.datalist as item (item[0])}
              <option value={item[0]} label={item[1] ? item[1] : item[0]}>
                {item[1] ? item[1] : item[0]}
              </option>
            {/each}
          </datalist>
        {/if}
      {:else if $alertStore.type === "selectChar"}
        <div class="flex w-full items-start flex-wrap gap-2 justify-start">
          {#each characterItems as char (char.chaId)}
            {#if char.type !== "group"}
              {#if char.image}
                {#await getCharImage(char.image, "css", { thumbnail: true })}
                  <BarIcon
                    onClick={() => {
                      alertStore.set({ type: "none", msg: char.chaId });
                    }}
                  >
                    <User />
                  </BarIcon>
                {:then im}
                  <BarIcon
                    onClick={() => {
                      alertStore.set({ type: "none", msg: char.chaId });
                    }}
                    additionalStyle={im ?? ""}
                  />
                {/await}
              {:else}
                <BarIcon
                  onClick={() => {
                    alertStore.set({ type: "none", msg: char.chaId });
                  }}
                >
                  <User />
                </BarIcon>
              {/if}
            {/if}
          {/each}
        </div>
      {/if}
