<script lang="ts">
  import {
    MessageCircleMore,
    Plus,
    Send,
    Settings2,
    Square,
    Trash2,
    X,
  } from "@lucide/svelte";
  import { tick } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
import type { BtwSession } from "@risuai/protocol/domain/database.ts";
  import { getCharImage } from "../../ts/character/image";
  import { createSimpleCharacter } from "../../ts/character/convert";
  import {
    getUserIcon,
    getUserIconProtrait,
    getUserName,
  } from "../../ts/util/util";
  import {
    cancelBtwGeneration,
    closeBtwPanel,
    createBtwSession,
    deleteBtwSession,
    renameBtwSession,
    resolveBtwTarget,
    selectBtwSession,
    sendBtwMessage,
    syncBtwToggleValues,
    updateBtwSessionConfig,
    type BtwToggleDefinition,
  } from "src/ts/process/btw/btwSession.svelte";
  import { btwRuntime } from "src/ts/process/btw/btwRuntime.svelte";
  import { selectedCharID } from "src/ts/core/stores.svelte";
  import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { CHARACTER_READ_KEYS } from "./characterReadKeys";
  import ChatMessage from "./Chat.svelte";

  let input = $state("");
  let toggleDefinitions = $state<BtwToggleDefinition[]>([]);
  let settingsOpen = $state(false);
  let moduleSearch = $state("");
  let messagesElement: HTMLDivElement | undefined = $state();

  let characterIndex = $derived(btwRuntime.characterIndex);
  let chatIndex = $derived(btwRuntime.chatIndex);
  let btwTarget = $state<Awaited<ReturnType<typeof resolveBtwTarget>>>(null);
  $effect(() => {
    if (characterIndex !== $selectedCharID) {
      btwTarget = null;
      return;
    }
    let cancelled = false;
    void resolveBtwTarget(characterIndex, chatIndex)
      .then((target) => {
        if (!cancelled) btwTarget = target;
      })
      .catch(() => {
        if (!cancelled) btwTarget = null;
      });
    return () => {
      cancelled = true;
    };
  });
  let chat = $derived(btwTarget?.chat ?? null);
  let room = $derived(btwTarget?.room ?? null);
  let chatTarget = $derived.by(() => {
    const chatId = chat?.id;
    return room?.chaId && chatId
      ? { characterId: room.chaId, chatId }
      : undefined;
  });
  const charQuery = createSqlQuery({
    domains: ["character"],
    query: async () => {
      const chaId = activeSelection.chaId;
      if (!chaId) return null;
      const sql = await getSqlStorage();
      return sql.character.read(chaId, ...CHARACTER_READ_KEYS);
    },
  });
  let simpleCharacter = $derived.by(() => {
    const character = charQuery.data;
    return character ? createSimpleCharacter(character) : null;
  });
  const userInfoQuery = createSqlQuery({
    domains: ["persona", "chat"],
    query: async () => {
      const target = chatTarget;
      const [userName, userLargePortrait, userIcon] = await Promise.all([
        getUserName(target),
        getUserIconProtrait(target),
        getUserIcon(target),
      ]);
      return {
        userName,
        userLargePortrait,
        userIcon: await getCharImage(userIcon, "css", { thumbnail: true }),
      };
    },
  });
  let userName = $derived(userInfoQuery.data?.userName ?? "User");
  let userIcon = $derived(userInfoQuery.data?.userIcon ?? "");
  let userLargePortrait = $derived(userInfoQuery.data?.userLargePortrait ?? false);
  const characterIconQuery = createSqlQuery({
    domains: ["character", "chat"],
    query: async () => {
      const image = room?.image;
      return image ? await getCharImage(image, "css", { thumbnail: true }) : "";
    },
  });
  let characterIcon = $derived(characterIconQuery.data ?? "");
  const sessions = $derived(chat?.btwSessions ?? []);
  let activeSession = $derived(
    sessions.find((session) => session.id === chat?.activeBtwSessionId) ??
      sessions.at(-1),
  );
  let generating = $derived(
    activeSession ? Boolean(btwRuntime.generating[activeSession.id]) : false,
  );
  const presetQuery = createSqlQuery({
    domains: ["preset"],
    query: async () => {
      const sql = await getSqlStorage();
      const total = await sql.preset.count();
      const rows = total > 0
        ? await sql.preset.list({ offset: 0, limit: total }, "name", "image", "apiType", "aiModel")
        : [];
      const summaries = rows.map((row) => ({
        id: row.id,
        name: row.name,
      }));
      const active = await sql.preset.active.get();
      let activeId = active?.id ?? "";
      if (!activeId) {
        const first = await sql.preset.list({ offset: 0, limit: 1 });
        activeId = first[0]?.id ?? "";
      }
      return { summaries, activeId };
    },
  });
  let presetSummaries = $derived(presetQuery.data?.summaries ?? []);
  let activePresetId = $derived(presetQuery.data?.activeId ?? "");
  const moduleCatalogQuery = createSqlQuery({
    domains: ["module"],
    query: async () => {
      const sql = await getSqlStorage();
      const total = await sql.module.count();
      if (total === 0) return [];
      return await sql.module.list(
        { offset: 0, limit: total },
        "name",
        "description",
        "namespace",
        "folderId",
        "hideIcon",
        "icon",
        "mcp",
        "subModel",
        "lowLevelAccess",
        "subModelRequestRules",
      );
    },
  });
  let moduleCatalog = $derived(moduleCatalogQuery.data ?? []);
  let filteredModules = $derived(
    moduleCatalog.filter((module) =>
      (module.name || module.namespace || module.id)
        .toLowerCase()
        .includes(moduleSearch.trim().toLowerCase()),
    ),
  );

  /**
   * Reads the id of the currently active BTW session, if any.
   *
   * 활성 BTW 세션이 있으면 그 id를 읽습니다. 없으면 undefined입니다.
   */
  function currentActiveBtwSessionId(): string | undefined {
    return activeSession?.id;
  }

  $effect(() => {
    const session = activeSession;
    if (!session || !chat) {
      toggleDefinitions = [];
      return;
    }
    const id = session.id;
    void syncBtwToggleValues(characterIndex, chat, session).then(
      (definitions) => {
        if (currentActiveBtwSessionId() === id) toggleDefinitions = definitions;
      },
    );
  });

  $effect(() => {
    const session = activeSession;
    const lastMessage = session?.messages.at(-1);
    const messageCount = session?.messages.length;
    void messageCount;
    void lastMessage?.data;
    void tick().then(() => {
      if (messagesElement) messagesElement.scrollTop = messagesElement.scrollHeight;
    });
  });

  function setConfig(
    session: BtwSession,
    patch: Parameters<typeof updateBtwSessionConfig>[2],
  ) {
    if (!chat) return;
    updateBtwSessionConfig(chat, session, patch);
  }

  async function refreshToggles(session: BtwSession) {
    if (!chat) return;
    toggleDefinitions = await syncBtwToggleValues(
      characterIndex,
      chat,
      session,
    );
  }

  async function addSession() {
    if (!chat) return;
    const session = await createBtwSession(characterIndex, chatIndex);
    selectBtwSession(chat, session.id);
    input = "";
    settingsOpen = false;
  }

  async function submit() {
    const session = activeSession;
    const text = input.trim();
    if (!session || !text || generating) return;
    input = "";
    await sendBtwMessage(characterIndex, chatIndex, session.id, text);
  }

  function toggleModule(session: BtwSession, moduleId: string) {
    const ids = new SvelteSet(session.config.moduleIds);
    if (ids.has(moduleId)) ids.delete(moduleId);
    else ids.add(moduleId);
    setConfig(session, { moduleIds: [...ids] });
    void refreshToggles(session);
  }

  function toggleValue(
    session: BtwSession,
    definition: BtwToggleDefinition,
    value: string,
  ) {
    if (!definition.key) return;
    setConfig(session, {
      toggleValues: {
        ...session.config.toggleValues,
        [`toggle_${definition.key}`]: value,
      },
    });
  }

  function isRenderableToggle(definition: BtwToggleDefinition) {
    return Boolean(
      definition.key &&
        !["group", "groupEnd", "divider", "caption"].includes(
          definition.type ?? "",
        ),
    );
  }
</script>

<svelte:window
  onkeydown={(event: KeyboardEvent) => {
    if (event.key === "Escape" && settingsOpen) settingsOpen = false;
  }}
/>

<div class="relative flex h-full min-h-0 w-full flex-col bg-darkbg text-textcolor">
  <header class="flex min-h-12 shrink-0 items-center gap-2 border-b border-darkborderc px-2">
    <MessageCircleMore size={19} class="shrink-0 text-textcolor2" />
    <strong class="grow truncate">BTW</strong>
    <button
      class="rounded-md p-1.5 text-textcolor2 hover:bg-darkborderc hover:text-textcolor"
      title="New BTW"
      aria-label="New BTW"
      onclick={() => void addSession()}
    ><Plus size={18} /></button>
    {#if activeSession}
      <button
        class:bg-selected={settingsOpen}
        class:text-white={settingsOpen}
        class="rounded-md p-1.5 text-textcolor2 hover:bg-darkborderc hover:text-textcolor"
        title="BTW settings"
        aria-label="BTW settings"
        aria-expanded={settingsOpen}
        onclick={() => (settingsOpen = !settingsOpen)}
      ><Settings2 size={18} /></button>
    {/if}
    <button
      class="rounded-md p-1.5 text-textcolor2 hover:bg-darkborderc hover:text-textcolor"
      title="Close BTW"
      aria-label="Close BTW"
      onclick={closeBtwPanel}
    ><X size={19} /></button>
  </header>

  {#if activeSession && chat}
    <div class="shrink-0 border-b border-darkborderc p-2">
      <div class="flex items-center gap-1.5">
        <select
          class="min-w-0 grow rounded-md border border-darkborderc bg-bgcolor px-2 py-1.5 text-sm text-textcolor"
          value={activeSession.id}
          aria-label="BTW session"
          onchange={(event) => selectBtwSession(chat, event.currentTarget.value)}
        >
          {#each sessions as session (session.id)}
            <option value={session.id}>{session.name} ({session.messages.length})</option>
          {/each}
        </select>
        <button
          class="rounded-md p-2 text-textcolor2 hover:bg-red-500/15 hover:text-red-400"
          title="Delete BTW"
          aria-label="Delete BTW"
          onclick={() => deleteBtwSession(chat, activeSession.id)}
        ><Trash2 size={16} /></button>
      </div>
    </div>

    {#if settingsOpen}
      <button
        class="absolute inset-0 top-12 z-20 cursor-default bg-black/35"
        aria-label="Close BTW settings"
        onclick={() => (settingsOpen = false)}
      ></button>
      <div
        class="absolute inset-x-2 top-14 z-30 m-0 flex w-auto max-h-[70%] flex-col overflow-hidden rounded-xl border border-darkborderc bg-darkbg p-0 text-textcolor shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-label="BTW settings"
        tabindex="-1"
      >
        <div class="flex shrink-0 items-center gap-2 border-b border-darkborderc px-3 py-2.5">
          <Settings2 size={17} class="text-textcolor2" />
          <strong class="grow text-sm">BTW settings</strong>
          <button
            class="rounded-md p-1 text-textcolor2 hover:bg-darkborderc hover:text-textcolor"
            aria-label="Close BTW settings"
            onclick={() => (settingsOpen = false)}
          ><X size={17} /></button>
        </div>

        <div class="min-h-0 space-y-4 overflow-y-auto p-3 text-sm">
          <label class="flex flex-col gap-1.5">
            <span class="text-xs font-medium text-textcolor2">Thread name</span>
            <input
              class="rounded-md border border-darkborderc bg-bgcolor px-2.5 py-2 text-textcolor outline-none focus:border-selected"
              value={activeSession.name}
              aria-label="BTW name"
              onchange={(event) =>
                renameBtwSession(chat, activeSession, event.currentTarget.value)}
            />
          </label>

          <label class="flex flex-col gap-1.5">
            <span class="text-xs font-medium text-textcolor2">Prompt preset</span>
            <select
              class="rounded-md border border-darkborderc bg-bgcolor px-2.5 py-2 text-textcolor"
              value={activeSession.config.promptPresetId ?? activePresetId}
              onchange={(event) => {
                setConfig(activeSession, {
                  promptPresetId: event.currentTarget.value || undefined,
                });
                void refreshToggles(activeSession);
              }}
            >
              {#each presetSummaries as preset (preset.id)}
                <option value={preset.id}>{preset.name}</option>
              {/each}
            </select>
          </label>

          <div class="overflow-hidden rounded-lg border border-darkborderc">
            <label class="flex items-center justify-between gap-3 px-3 py-2.5 hover:bg-darkborderc/30">
              <span>Jailbreak prompt</span>
              <input
                type="checkbox"
                checked={activeSession.config.jailbreakToggle}
                onchange={(event) =>
                  setConfig(activeSession, {
                    jailbreakToggle: event.currentTarget.checked,
                  })}
              />
            </label>
            <label class="flex items-center justify-between gap-3 border-t border-darkborderc px-3 py-2.5 hover:bg-darkborderc/30">
              <span>Plugin chat hooks</span>
              <input
                type="checkbox"
                checked={activeSession.config.pluginsEnabled}
                onchange={(event) =>
                  setConfig(activeSession, {
                    pluginsEnabled: event.currentTarget.checked,
                  })}
              />
            </label>
          </div>

          <div class="space-y-2">
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs font-medium text-textcolor2">Modules</span>
              <span class="rounded-full bg-selected/20 px-2 py-0.5 text-xs text-textcolor">
                {activeSession.config.moduleIds.length} selected
              </span>
            </div>
            <input
              class="w-full rounded-md border border-darkborderc bg-bgcolor px-2.5 py-2 text-textcolor outline-none placeholder:text-textcolor2 focus:border-selected"
              placeholder="Search modules…"
              aria-label="Search modules"
              bind:value={moduleSearch}
            />
            <div class="overflow-hidden rounded-lg border border-darkborderc">
              {#each filteredModules as module (module.id)}
                <label class="flex items-center gap-2 border-b border-darkborderc px-3 py-2.5 last:border-b-0 hover:bg-darkborderc/30">
                  <input
                    type="checkbox"
                    checked={activeSession.config.moduleIds.includes(module.id)}
                    onchange={() => toggleModule(activeSession, module.id)}
                  />
                  <span class="min-w-0 truncate">{module.name || module.namespace || module.id}</span>
                </label>
              {:else}
                <div class="px-3 py-5 text-center text-xs text-textcolor2">No matching modules</div>
              {/each}
            </div>
          </div>

          {#if toggleDefinitions.some(isRenderableToggle)}
            <div class="space-y-2 rounded-lg border border-darkborderc p-3">
              <div class="text-xs font-medium text-textcolor2">Prompt controls</div>
              {#each toggleDefinitions as toggle, index (`${toggle.key}-${index}`)}
                {#if toggle.type === "caption"}
                  <div class="text-xs text-textcolor2">{toggle.value}</div>
                {:else if toggle.type === "divider"}
                  <hr class="border-darkborderc" />
                {:else if isRenderableToggle(toggle)}
                  <label class="flex items-center justify-between gap-2 py-0.5">
                    <span class="min-w-0 truncate" title={toggle.value}>{toggle.value}</span>
                    {#if toggle.type === "select"}
                      <select
                        class="w-32 rounded border border-darkborderc bg-bgcolor px-1 py-1"
                        value={activeSession.config.toggleValues[`toggle_${toggle.key}`] ?? ""}
                        onchange={(event) =>
                          toggleValue(activeSession, toggle, event.currentTarget.value)}
                      >
                        <option value=""></option>
                        {#each toggle.options as option, optionIndex (optionIndex)}
                          <option value={optionIndex.toString()}>{option}</option>
                        {/each}
                      </select>
                    {:else if toggle.type === "text" || toggle.type === "textarea"}
                      <input
                        class="w-32 rounded border border-darkborderc bg-bgcolor px-2 py-1"
                        value={activeSession.config.toggleValues[`toggle_${toggle.key}`] ?? ""}
                        onchange={(event) =>
                          toggleValue(activeSession, toggle, event.currentTarget.value)}
                      />
                    {:else}
                      <input
                        type="checkbox"
                        checked={activeSession.config.toggleValues[`toggle_${toggle.key}`] === "1"}
                        onchange={(event) =>
                          toggleValue(
                            activeSession,
                            toggle,
                            event.currentTarget.checked ? "1" : "0",
                          )}
                      />
                    {/if}
                  </label>
                {/if}
              {/each}
            </div>
          {/if}
        </div>
      </div>
    {/if}

    <div bind:this={messagesElement} class="min-h-0 grow space-y-3 overflow-y-auto p-3">
      <div class="rounded-md border border-dashed border-darkborderc px-2 py-1.5 text-[11px] leading-relaxed text-textcolor2">
        Parent context frozen at {activeSession.baseMessageCount} messages. This thread stays out of the main chat.
      </div>
      {#if room && chatTarget}
        {#each activeSession.messages as message, index (message.chatId)}
          <ChatMessage
            message={message.data}
            name={message.role === "user" ? userName : message.name || room.name}
            largePortrait={message.role === "user"
              ? userLargePortrait
              : room.type === "character" && room.largePortrait}
            isLastMemory={false}
            img={message.role === "user" ? userIcon : characterIcon}
            idx={index}
            scriptIdx={activeSession.baseMessageCount + index}
            messageGenerationInfo={message.generationInfo}
            role={message.role}
            totalLength={activeSession.messages.length}
            character={simpleCharacter}
            isComment={message.isComment ?? false}
            disabled={message.disabled ?? false}
            hideButtons={true}
            sourceMessage={message}
            {chatTarget}
          />
        {/each}
      {/if}
    </div>

    <div class="flex shrink-0 items-end gap-2 border-t border-darkborderc p-2">
      <textarea
        class="max-h-28 min-h-11 grow resize-none rounded-lg border border-darkborderc bg-bgcolor px-3 py-2 text-sm text-textcolor outline-none focus:border-selected"
        rows="2"
        placeholder="Ask on the side…"
        bind:value={input}
        onkeydown={(event) => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            void submit();
          }
        }}
      ></textarea>
      {#if generating}
        <button
          class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-red-500 text-red-400 hover:bg-red-500/10"
          title="Stop"
          aria-label="Stop"
          onclick={() => cancelBtwGeneration(activeSession.id)}
        ><Square size={16} /></button>
      {:else}
        <button
          class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-selected text-white disabled:opacity-40"
          title="Send"
          aria-label="Send"
          disabled={!input.trim()}
          onclick={() => void submit()}
        ><Send size={17} /></button>
      {/if}
    </div>
  {:else}
    <div class="flex grow flex-col items-center justify-center gap-3 p-4 text-center text-textcolor2">
      <MessageCircleMore size={28} />
      <span>No BTW session</span>
      <button
        class="rounded-md bg-selected px-3 py-2 text-sm text-white"
        onclick={() => void addSession()}
      >New BTW</button>
    </div>
  {/if}
</div>
