<script lang="ts">
  import * as m from "src/paraglide/messages";
  import Button from "src/lib/UI/GUI/Button.svelte";
  import Check from "src/lib/UI/GUI/CheckInput.svelte";
  import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
  import TextInput from "src/lib/UI/GUI/TextInput.svelte";
  import { alertConfirm, alertSelect } from "src/ts/gui/alert";
  import { getCharImage } from "src/ts/character/image";
  import {
    changeUserPersona,
    exportUserPersona,
    importUserPersona,
    selectUserImg,
  } from "src/ts/character/persona";
  import Sortable from "sortablejs";
  import { onDestroy, onMount } from "svelte";
  import { sleep, sortableOptions } from "src/ts/util/util";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { storageVersion } from "src/ts/storage/sql/storageEvents.svelte";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import type { PersonaFields, PersonaUpdate } from "@risuai/protocol/domain/persona.ts";
  import {
    PlusIcon,
    UserIcon,
    CameraIcon,
    CheckIcon,
    SearchIcon,
    XIcon,
  } from "@lucide/svelte";
  import { isLight } from "src/ts/gui/colorscheme";

  type LoadedPersona = Omit<PersonaFields, "note" | "largePortrait"> & {
    note: string;
    largePortrait: boolean;
  };

  let stb: Sortable | null = null;
  let ele = $state<HTMLDivElement>();
  let sorted = $state(0);
  let searchQuery = $state("");

  const emptyPersona: LoadedPersona = {
    id: "",
    position: 0,
    name: "",
    icon: "",
    personaPrompt: "",
    note: "",
    largePortrait: false,
  };
  const personaPromptPlaceholder =
    "Put the description of this persona here.\nExample: [<user> is a 20 year old girl.]";

  let personas = $state<LoadedPersona[]>([]);
  let personasReady = $state(false);
  const activePersonaQuery = createSqlQuery({
    domains: ["persona"],
    query: async () => {
      const sql = await getSqlStorage();
      const active = await sql.persona.active.get();
      if (active) return active.get();
      const first = await sql.persona.list(
        { offset: 0, limit: 1 },
        "name",
        "icon",
        "personaPrompt",
        "note",
        "largePortrait",
      );
      return first[0] ?? null;
    },
  });
  let activeId = $derived(
    activePersonaQuery.data?.id ?? personas.at(0)?.id ?? "",
  );
  let selectedPersona = $derived(
    personas.find((p) => p.id === activeId) ?? personas.at(0) ?? emptyPersona,
  );
  let selectedPersonaIcon = $derived(selectedPersona.icon || "");

  async function loadPersonas() {
    const storage = await getSqlStorage();
    const rows = await storage.persona.list(
      { offset: 0, limit: 1000 },
      "name",
      "icon",
      "personaPrompt",
      "note",
      "largePortrait",
    );
    personas = rows.map((persona) => ({
      ...persona,
      note: persona.note ?? "",
      largePortrait: persona.largePortrait ?? false,
    }));
    personasReady = true;
  }

  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  function persistSelectedPatch(patch: PersonaUpdate) {
    const id = selectedPersona.id;
    if (!id) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void getSqlStorage().then((storage) => storage.persona.update(id, patch));
    }, 150);
  }

  $effect(() => {
    void storageVersion.persona;
    void loadPersonas();
  });

  let filteredPersonas = $derived.by(() => {
    const list = personas;
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return list.map((p, idx) => ({ persona: p, originalIndex: idx }));
    }
    return list
      .map((p, idx) => ({ persona: p, originalIndex: idx }))
      .filter(({ persona }) => {
        const name = (persona.name || "").toLowerCase();
        const note = (persona.note || "").toLowerCase();
        const prompt = (persona.personaPrompt || "").toLowerCase();
        return name.includes(q) || note.includes(q) || prompt.includes(q);
      });
  });

  /**
   * Persists persona order after a drag-and-drop reorder.
   * 드래그 앤 드롭 재정렬 후 페르소나 순서를 저장합니다.
   *
   * @param container - Persona list container element. 페르소나 목록 컨테이너 요소입니다.
   */
  async function handlePersonaDrop(container: HTMLDivElement): Promise<void> {
    const ids: string[] = [];
    container.querySelectorAll("[data-risu-id]").forEach((e) => {
      const id = e.getAttribute("data-risu-id");
      if (id) ids.push(id);
    });
    const storage = await getSqlStorage();
    for (let pos = 0; pos < ids.length; pos++) {
      await storage.persona.move(ids[pos], pos);
    }
    try {
      stb?.destroy();
    } catch {
      // Ignore cleanup errors from an already-destroyed sortable instance.
      // 이미 파괴된 sortable 인스턴스의 정리 오류를 무시합니다.
    }
    sorted += 1;
    await sleep(1);
    createStb();
  }

  const createStb = () => {
    const container = ele;
    if (!container || searchQuery.trim() !== "") return;
    stb = Sortable.create(container, {
      onEnd: () => {
        void handlePersonaDrop(container);
      },
      ...sortableOptions,
    });
  };

  onMount(() => {
    void loadPersonas().then(() => {
      createStb();
    });
  });

  onDestroy(() => {
    if (saveTimer) clearTimeout(saveTimer);
    if (stb) {
      try {
        stb.destroy();
      } catch {
        // Ignore cleanup errors from an already-destroyed sortable instance.
      // 이미 파괴된 sortable 인스턴스의 정리 오류를 무시합니다.
      }
    }
  });

  async function addNewPersona() {
    const sel = parseInt(
      await alertSelect([m.createfromScratch(), m.importCharacter()]),
    );
    if (sel === 0) {
      const storage = await getSqlStorage();
      const created = await storage.persona.create("New Persona");
      await changeUserPersona(created.id);
    } else if (sel === 1) {
      await importUserPersona();
    }
  }

  async function duplicateCurrentPersona() {
    const current = selectedPersona;
    if (!current.id) return;
    const storage = await getSqlStorage();
    const created = await storage.persona.create(
      `${current.name || "Persona"} (Copy)`,
    );
    await created.update({
      icon: current.icon || "",
      personaPrompt: current.personaPrompt || "",
      note: current.note || "",
      largePortrait: current.largePortrait || false,
    });
    await changeUserPersona(created.id);
  }

  async function removeUserImg() {
    if (!selectedPersona.id) return;
    selectedPersona.icon = "";
    const storage = await getSqlStorage();
    await storage.persona.update(selectedPersona.id, { icon: "" });
  }

  async function deleteCurrentPersona() {
    if (personas.length <= 1 || !selectedPersona.id) return;
    const currentName = selectedPersona.name || "";
    const d = await alertConfirm(`${m.removeConfirm()}${currentName}`);
    if (d) {
      const deletingId = selectedPersona.id;
      const next = personas.find((p) => p.id !== deletingId);
      const storage = await getSqlStorage();
      await storage.persona.delete(deletingId);
      if (next) {
        await changeUserPersona(next.id);
      }
    }
  }
</script>

{#if personasReady}
  <div class="flex-1 flex flex-col min-h-0 w-full">
    <h2 class="mb-2 text-xl sm:text-2xl font-bold shrink-0">
      {m.persona()}
    </h2>

    <!-- 2-Pane Responsive Grid Layout -->
    <div
      class="grid grid-cols-1 lg:grid-cols-12 gap-3.5 w-full flex-1 min-h-0 items-stretch"
    >
      <!-- Left Pane: Persona List & Search -->
      <div
        class="lg:col-span-5 xl:col-span-5 flex flex-col gap-2 h-full min-h-0"
      >
        <!-- Search & Add Toolbar in Single Line (Unified Height & Radius) -->
        <div class="flex items-center gap-1.5 shrink-0">
          <div class="relative flex-1">
            <div
              class="absolute inset-y-0 left-2.5 flex items-center pointer-events-none text-textcolor2"
            >
              <SearchIcon size={14} />
            </div>
            <input
              type="text"
              bind:value={searchQuery}
              placeholder={`${m.persona()} (${personas.length})...`}
              class="w-full h-8 pl-8 pr-7 rounded-lg border border-darkborderc bg-darkbutton/70 text-textcolor placeholder-textcolor2/60 text-xs focus:outline-none focus:ring-1 focus:ring-textcolor/30 transition-all"
            />
            {#if searchQuery}
              <button
                class="absolute inset-y-0 right-2 flex items-center text-textcolor2 hover:text-textcolor"
                onclick={() => {
                  searchQuery = "";
                }}
                title="Clear"
              >
                <XIcon size={13} />
              </button>
            {/if}
          </div>

          <button
            onclick={addNewPersona}
            class="h-8 w-8 rounded-lg bg-darkbutton/70 hover:bg-darkbutton text-textcolor hover:text-green-500 border border-darkborderc transition-colors cursor-pointer shrink-0 flex items-center justify-center"
            title={m.createfromScratch() || "Add Persona"}
          >
            <PlusIcon size={15} />
          </button>
        </div>

        <!-- Persona Cards Grid -->
        {#key sorted}
          <div
            class="grid grid-cols-1 xl:grid-cols-2 gap-1.5 flex-1 min-h-0 overflow-y-auto pr-1 content-start"
            bind:this={ele}
          >
            {#each filteredPersonas as { persona, originalIndex } (persona.id)}
              {@const isSelected = persona.id === activeId}
              <div
                data-risu-idx={originalIndex}
                data-risu-id={persona.id}
                class="group relative flex items-center gap-2 p-1.5 rounded-lg border transition-all cursor-pointer {isSelected
                  ? 'border-selected bg-selected/20 ring-1 ring-selected/70 shadow-xs'
                  : 'border-darkborderc/60 bg-darkbg/30 hover:bg-darkbutton hover:border-textcolor/30'}"
                role="button"
                class:border-gray-300={isLight()}
                tabindex="0"
                onclick={() => void changeUserPersona(persona.id)}
                onkeydown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    void changeUserPersona(persona.id);
                  }
                }}
              >
                <!-- Avatar Thumbnail (Supports Large Portrait) -->
                <div
                  class="relative w-9 rounded-md overflow-hidden bg-darkbg shrink-0 border border-darkborderc/40 flex items-center justify-center {persona.largePortrait
                    ? 'h-13'
                    : 'h-9'}"
                >
                  {#if persona.icon === ""}
                    <UserIcon size={18} class="text-textcolor2/60" />
                  {:else}
                    {#await getCharImage( persona.icon, "css", { thumbnail: true } )}
                      <div class="w-full h-full bg-darkbg animate-pulse"></div>
                    {:then im}
                      <div
                        class="w-full h-full bg-cover bg-center"
                        style={im}
                      ></div>
                    {/await}
                  {/if}
                </div>

                <!-- Name & Note Info -->
                <div class="flex flex-col min-w-0 flex-1">
                  <span
                    class="font-bold text-xs text-textcolor truncate leading-tight"
                  >
                    {persona.name || "New Persona"}
                  </span>
                  {#if persona.note}
                    <span
                      class="text-[10px] text-textcolor2/70 truncate mt-0.5"
                    >
                      {persona.note}
                    </span>
                  {/if}
                </div>

                <!-- Selected Badge / Checkmark -->
                {#if isSelected}
                  <div class="shrink-0 text-textcolor flex items-center pr-0.5">
                    <CheckIcon size={13} />
                  </div>
                {/if}
              </div>
            {/each}

            {#if filteredPersonas.length === 0}
              <div
                class="col-span-full py-6 text-center text-xs text-textcolor2"
              >
                No personas match "{searchQuery}"
              </div>
            {/if}
          </div>
        {/key}
      </div>

      <!-- Right Pane: Active Persona Editor -->
      <div
        class="lg:col-span-7 xl:col-span-7 flex flex-col gap-2.5 h-full min-h-0"
      >
        <!-- Top Section: Avatar (Left) + Name & Note (Right) Integrated -->
        <div
          class="rs-persona-editor-header flex flex-col sm:flex-row items-start gap-3 pb-2.5 border-b border-darkborderc/40 shrink-0"
        >
          <!-- Avatar with Action Buttons (Supports Large Portrait Aspect Ratio) -->
          <div class="flex flex-col items-center gap-1 shrink-0">
            <button
              onclick={() => selectUserImg()}
              class="group relative rounded-xl overflow-hidden border-2 border-darkborderc bg-darkbg hover:border-selected transition-all shadow-sm shrink-0 cursor-pointer {selectedPersona.largePortrait
                ? 'w-20 h-28 sm:w-22 sm:h-32'
                : 'w-20 h-20 sm:w-22 sm:h-22'}"
              title="Change Avatar"
            >
              {#if selectedPersonaIcon === ""}
                <div
                  class="w-full h-full flex items-center justify-center text-textcolor2/60 bg-darkbutton/50"
                >
                  <UserIcon size={32} />
                </div>
              {:else}
                {#await getCharImage(selectedPersonaIcon, selectedPersona.largePortrait ? "lgcss" : "css")}
                  <div class="w-full h-full bg-darkbg animate-pulse"></div>
                {:then im}
                  <div class="w-full h-full" style={im}></div>
                {/await}
              {/if}

              <!-- Hover Overlay -->
              <div
                class="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center gap-0.5 text-white text-[10px] sm:text-xs font-medium"
              >
                <CameraIcon size={16} />
                <span>Change</span>
              </div>
            </button>

            <div class="flex items-center gap-1">
              <button
                onclick={() => selectUserImg()}
                class="px-2 py-0.5 rounded bg-darkbutton hover:bg-darkbutton/80 text-textcolor text-[10px] font-medium transition-colors cursor-pointer"
              >
                Image
              </button>
              {#if selectedPersonaIcon !== ""}
                <button
                  onclick={removeUserImg}
                  class="px-2 py-0.5 rounded hover:bg-draculared/20 text-textcolor2 hover:text-draculared text-[10px] font-medium transition-colors cursor-pointer"
                >
                  Reset
                </button>
              {/if}
            </div>
          </div>

          <!-- Name & Note Form Inputs (Fills remaining horizontal space) -->
          <div class="flex flex-col gap-1.5 min-w-0 flex-1 w-full">
            <div>
              <span
                class="block text-[11px] font-semibold text-textcolor2 mb-0.5"
                >{m.name()}</span
              >
              <TextInput
                marginBottom={false}
                size="sm"
                placeholder="User"
                bind:value={selectedPersona.name}
                oninput={() => persistSelectedPatch({ name: selectedPersona.name })}
                fullwidth
              />
            </div>


              <div>
                <span
                  class="block text-[11px] font-semibold text-textcolor2 mb-0.5"
                  >{m.note()}</span
                >
                <TextInput
                  marginBottom={false}
                  size="sm"
                  bind:value={selectedPersona.note}
                  oninput={() => persistSelectedPatch({ note: selectedPersona.note })}
                  placeholder={m.personaNotePlaceholder()}
                  fullwidth
                />
              </div>

          </div>
        </div>

        <!-- Matching padding and margins keep the description shadow inside the clip without moving the field. -->
        <div
          class="flex flex-col min-w-0 flex-1 min-h-0 overflow-hidden p-4 -m-4"
        >
          <span
            class="block text-[11px] font-semibold text-textcolor2 mb-0.5 shrink-0"
            >{m.description()}</span
          >
          <div class="flex-1 w-full min-h-0">
            <TextAreaInput
              autocomplete="off"
              height="full"
              bind:value={selectedPersona.personaPrompt}
              onInput={() => persistSelectedPatch({ personaPrompt: selectedPersona.personaPrompt })}
              placeholder={personaPromptPlaceholder}
              fullwidth
            />
          </div>
        </div>

        <!-- Bottom Action Toolbar -->
        <div
          class="rs-persona-editor-toolbar flex items-center justify-between pt-2 border-t border-darkborderc/40 flex-wrap gap-1.5 shrink-0"
        >
          <div class="flex items-center gap-1.5 flex-wrap">
            <Button onclick={exportUserPersona} size="sm"
              >{m.export()}</Button
            >
            <Button onclick={importUserPersona} size="sm"
              >{m.import()}</Button
            >
            <Button onclick={duplicateCurrentPersona} size="sm"
              >Duplicate</Button
            >
            {#if personas.length > 1}
              <Button styled="danger" size="sm" onclick={deleteCurrentPersona}
                >{m.remove()}</Button
              >
            {/if}
          </div>

          {#if selectedPersona}
            <div class="flex items-center text-xs">
              <Check
                bind:check={selectedPersona.largePortrait}
                onChange={(checked: boolean) => persistSelectedPatch({ largePortrait: checked })}
                name={m.largePortrait()}
              />
            </div>
          {/if}
        </div>
      </div>
    </div>
  </div>
{:else}
  <div class="flex-1 flex items-center justify-center text-textcolor2">
    Loading personas...
  </div>
{/if}
