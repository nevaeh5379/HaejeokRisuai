<script lang="ts">

  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
  import {
    notifyStorageChanged,
    trackSettingKeys,
  } from "src/ts/storage/sql/storageEvents.svelte";
  import { ParseMarkdown } from "../../ts/parser/parser.svelte";
  import { ChevronRightIcon } from "@lucide/svelte";
  import { openURL } from "src/ts/core/globalApi.svelte";
  import Button from "../UI/GUI/Button.svelte";
  import {
    XIcon,
    CopyIcon,
    CheckIcon,
    SparkleIcon,
  } from "@lucide/svelte";
  import * as m from "src/paraglide/messages";
  import { alertStore } from "src/ts/core/stores.svelte";
  import ModuleChatMenu from "../Setting/Pages/Module/ModuleChatMenu.svelte";
  import { ColorSchemeTypeStore } from "src/ts/gui/colorscheme";
  import AirisuMascot from "../UI/AirisuMascot.svelte";
  import BranchGraphModal from "./BranchGraphModal.svelte";
  import { appVer } from "../../ts/core/appVersion";
  import { translateStackTrace } from "../../ts/util/sourcemap";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import type { SqlChatBranchGraphData } from "@risuai/storage-core/sqlStorage";
  import type { Chat } from "@risuai/protocol/domain/legacy/chat.ts";
  import {
    getDetailedOSLabel,
    getFallbackOSLabel,
    getRisuEnvironmentLabel,
  } from "src/ts/core/platform";
  import {
    HAEJEOK_PRIVACY_URL,
    HAEJEOK_TERMS_URL,
    RISU_REALM_CONTENT_RULES_URL,
    RISU_SERVICE_TERMS_URL,
  } from "src/ts/core/legal";
  import { safeHtml } from "../Playground/PlaygroundSafeHtml";
  import AlertCompProgress from "./AlertCompProgress.svelte";
  import AlertCompActions from "./AlertCompActions.svelte";
  import AlertCompRequestData from "./AlertCompRequestData.svelte";
  import AlertCompAddChar from "./AlertCompAddChar.svelte";
  import AlertCompCardExport from "./AlertCompCardExport.svelte";
  import AlertCompRequestLogs from "./AlertCompRequestLogs.svelte";

  type StackTraceTranslationUiState =
    | "idle"
    | "translating"
    | "translated"
    | "not-applicable"
    | "failed";

  let showDetails = $state(false);
  let translatedStackTrace = $state("");
  let stackTraceTranslationState = $state<StackTraceTranslationUiState>("idle");
  let stackTraceTranslationGeneration = 0;
  let stackTraceAbortController: AbortController | null = null;
  let persistedBranchGraphChat = $state<Chat | null>(null);
  let persistedBranchGraph = $state<SqlChatBranchGraphData | null>(null);
  let branchGraphLoading = $state(false);
  let branchGraphLoadGeneration = 0;

  const settingsKeys = ["useExperimental"] as const;
  const settingsDefaults = { useExperimental: false };
  const settingsQuery = createSqlQuery({
    query: async () => {
      trackSettingKeys(settingsKeys);
      const sql = await getSqlStorage();
      return sql.setting.getMany(settingsKeys);
    },
  });
  const settings = $derived({
    ...settingsDefaults,
    ...(settingsQuery.data ?? {}),
  });
  let useExperimental = $derived(settings.useExperimental);

  const charactersQuery = createSqlQuery({
    domains: ["character"],
    query: async () => {
      const sql = await getSqlStorage();
      const total = await sql.character.count();
      if (total === 0) return [];
      return sql.character.list({ offset: 0, limit: total });
    },
  });
  let characterItems = $derived(charactersQuery.data ?? []);

  const activeCharQuery = createSqlQuery({
    domains: ["character"],
    query: async () => {
      const chaId = activeSelection.chaId;
      if (!chaId) return null;
      const sql = await getSqlStorage();
      try {
        const fields = await sql.character.read(
          chaId,
          "additionalAssets",
          "emotionImages",
          "ccAssets",
        );
        return {
          additionalAssets: fields.additionalAssets ?? [],
          emotionImages: fields.emotionImages,
          ccAssets: fields.ccAssets ?? [],
        };
      } catch {
        return null;
      }
    },
  });
  let activeCharAssets = $derived(activeCharQuery.data);
  let activeCharHasExtraAssets = $derived(Boolean(
    activeCharAssets &&
      (activeCharAssets.additionalAssets.length > 0 ||
        activeCharAssets.emotionImages.length > 0 ||
        activeCharAssets.ccAssets.length > 0),
  ));

  const messagesQuery = createSqlQuery({
    domains: ["message", "chat"],
    query: async () => {
      const chatId = activeSelection.chatId;
      if (!chatId) return [];
      const sql = await getSqlStorage();
      return sql.message.list(chatId);
    },
  });
  let activeMessages = $derived(messagesQuery.data ?? []);

  const activeChatQuery = createSqlQuery({
    domains: ["chat"],
    query: async () => {
      const chatId = activeSelection.chatId;
      if (!chatId) return null;
      const sql = await getSqlStorage();
      return sql.chat.read(chatId, "hypaV2Data");
    },
  });
  let activeChatData = $derived(activeChatQuery.data);

  const presetMetaQuery = createSqlQuery({
    domains: ["preset"],
    query: async () => {
      const sql = await getSqlStorage();
      const active = await sql.preset.active.get();
      const targetId =
        active?.id ??
        (await sql.preset.list({ offset: 0, limit: 1 }))[0].id;
      if (!targetId) return null;
      const fields = await sql.preset.read(targetId, "image", "regex");
      return { ...fields, id: targetId };
    },
  });
  let presetMetaData = $derived(presetMetaQuery.data);
  let osLabel = $state(getFallbackOSLabel());
  const displayedStackTrace = $derived(
    translatedStackTrace || $alertStore.stackTrace || "",
  );
  const risuVersion = appVer;
  const risuEnvironment = getRisuEnvironmentLabel();
  const userAgent =
    typeof navigator === "undefined"
      ? "Unknown"
      : navigator.userAgent || "Unknown";
  const stackTraceCodeBlock = $derived.by(() => {
    const lines = [
      `Risu version: ${risuVersion}`,
      `OS: ${osLabel}`,
      `User-Agent: ${userAgent}`,
      `Risu environment: ${risuEnvironment}`,
    ];

    if (stackTraceTranslationState === "failed") {
      lines.push(m.stackTraceTranslationFailed());
    } else if (stackTraceTranslationState === "translating") {
      lines.push(m.translating());
    }

    if (displayedStackTrace) {
      lines.push("", displayedStackTrace);
    }

    return lines.join("\n");
  });
  let btn: HTMLElement | undefined = $state();
  let generationInfoMenuIndex = $state(0);
  let copiedKey: string | null = $state(null);

  $effect(() => {
    void loadDetailedOSLabel();
  });

  async function copyToClipboard(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // fallback
      const textarea = document.createElement("textarea");
      textarea.value = text;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      document.body.removeChild(textarea);
    }
    copiedKey = key;
    setTimeout(() => {
      if (copiedKey === key) copiedKey = null;
    }, 1500);
  }

  async function loadDetailedOSLabel() {
    try {
      osLabel = await getDetailedOSLabel();
    } catch (error) {
      console.warn("Failed to load detailed OS information:", error);
    }
  }

  $effect.pre(() => {
    void $alertStore.type;
    void $alertStore.stackTrace;
    stackTraceAbortController?.abort();
    stackTraceAbortController = null;
    stackTraceTranslationGeneration += 1;
    showDetails = false;
    translatedStackTrace = "";
    stackTraceTranslationState = "idle";
    if (btn) {
      btn.focus();
    }
    return () => {
      stackTraceAbortController?.abort();
      stackTraceAbortController = null;
    };
  });

  $effect(() => {
    const rawStackTrace = $alertStore.stackTrace;
    if (
      $alertStore.type === "error" &&
      rawStackTrace &&
      stackTraceTranslationState === "idle"
    ) {
      void loadTranslatedTrace(rawStackTrace);
    }
  });

  function isStaleTranslation(
    controller: AbortController,
    generation: number,
  ): boolean {
    return (
      controller.signal.aborted || generation !== stackTraceTranslationGeneration
    );
  }

  async function loadTranslatedTrace(rawStackTrace: string) {
    if (stackTraceTranslationState !== "idle" || !rawStackTrace) {
      return;
    }
    const generation = stackTraceTranslationGeneration;
    const controller = new AbortController();
    stackTraceAbortController = controller;
    stackTraceTranslationState = "translating";
    try {
      const result = await translateStackTrace(
        rawStackTrace,
        controller.signal,
      );
      if (isStaleTranslation(controller, generation)) return;
      if (result.status === "translated") {
        translatedStackTrace = result.stackTrace;
      }
      stackTraceTranslationState = result.status;
    } catch (e) {
      if (isStaleTranslation(controller, generation)) return;
      console.error("Failed to translate stack trace:", e);
      stackTraceTranslationState = "failed";
    } finally {
      if (stackTraceAbortController === controller) {
        stackTraceAbortController = null;
      }
    }
  }

  async function switchBranchFromGraph(branchId: string) {
    if (branchId === "__current__") {
      alertStore.set({ type: "none", msg: "" });
      return;
    }
    const chatId = $alertStore.msg || activeSelection.chatId;
    if (!chatId) return;
    const storage = await getSqlStorage();
    await storage.branch.activate(chatId, branchId);
    notifyStorageChanged("chat", "message");
    alertStore.set({ type: "none", msg: "" });
  }

  $effect(() => {
    const type = $alertStore.type;
    const chatId = $alertStore.msg;
    const generation = ++branchGraphLoadGeneration;
    if (type !== "branches") {
      persistedBranchGraphChat = null;
      persistedBranchGraph = null;
      branchGraphLoading = false;
      return;
    }
    void (async () => {
      const targetChatId = chatId || activeSelection.chatId;
      if (!targetChatId) return;
      persistedBranchGraphChat = null;
      persistedBranchGraph = null;
      branchGraphLoading = true;

      const storage = await getSqlStorage();
      const snapshot = await storage.branch.graph(targetChatId);
      if (
        generation !== branchGraphLoadGeneration ||
        $alertStore.type !== "branches"
      ) {
        return;
      }
      persistedBranchGraph = snapshot;
      branchGraphLoading = false;
    })().catch((error) => {
      // Keep the immediate snapshot non-interactive when the persistent
      // graph could not be loaded; closing the modal resets this state.
      if (generation === branchGraphLoadGeneration) branchGraphLoading = true;
      console.error("[BranchGraph] Failed to load persistent graph", error);
    });
  });
</script>

{#if $alertStore.type !== "none" && $alertStore.type !== "toast" && $alertStore.type !== "cardexport" && $alertStore.type !== "branches" && $alertStore.type !== "selectModule" && $alertStore.type !== "pukmakkurit" && $alertStore.type !== "requestlogs"}
  <div
    class="fixed inset-0 z-[1000] bg-black/50 flex justify-center items-center p-3"
    class:vis={$alertStore.type === "wait2"}
  >
    <div
      class="bg-darkbg p-4 break-any rounded-2xl flex flex-col {$alertStore.mascot ===
      'help'
        ? 'w-full max-w-lg shadow-2xl border border-darkborderc'
        : 'max-w-3xl max-h-full'} overflow-y-auto"
    >
      {#if $alertStore.type === "error"}
        <div
          class="mb-3 flex items-center gap-3 border-b border-draculared/20 pb-3"
        >
          <AirisuMascot
            variant="error"
            className="h-20 w-20 shrink-0 drop-shadow-md"
          />
          <h2 class="m-0 text-xl font-bold text-draculared">Error</h2>
        </div>
      {:else if $alertStore.type === "ask"}
        <h2 class="text-green-700 mt-0 mb-2 w-40 max-w-full">Confirm</h2>
      {:else if $alertStore.type === "pluginconfirm"}
        <h2 class="text-green-700 mt-0 mb-2 w-40 max-w-full">Plugin Import</h2>
      {:else if $alertStore.type === "selectChar"}
        <h2 class="text-green-700 mt-0 mb-2 w-40 max-w-full">Select</h2>
      {:else if $alertStore.type === "input"}
        <h2 class="text-green-700 mt-0 mb-2 w-40 max-w-full">Input</h2>
      {/if}
      {#if $alertStore.type === "markdown"}
        {#if $alertStore.mascot === "help"}
          <div class="flex items-center gap-3.5 py-1">
            <AirisuMascot
              variant="help"
              className="h-20 w-20 shrink-0 drop-shadow-md"
            />
            <div
              class="overflow-y-auto max-h-[60vh] flex-1 bg-darkbutton/40 p-3 rounded-xl border border-darkborderc/50 flex flex-col justify-center gap-1"
            >
              <div
                class="flex items-center gap-1 text-[11px] font-bold text-textcolor2 uppercase tracking-wider"
              >
                <SparkleIcon size={12} />
                <span>{m.showHelp() || "Help"}</span>
              </div>
              {#await ParseMarkdown($alertStore.msg) then msg}
                <span
                  class="text-textcolor chattext prose chattext2 text-sm leading-relaxed"
                  class:prose-invert={$ColorSchemeTypeStore === "dark"}
                  use:safeHtml={msg}
                ></span>
              {/await}
            </div>
          </div>
        {:else}
          <div class="overflow-y-auto">
            {#await ParseMarkdown($alertStore.msg) then msg}
              <span
                class="text-gray-300 chattext prose chattext2"
                class:prose-invert={$ColorSchemeTypeStore === "dark"}
                use:safeHtml={msg}
              ></span>
            {/await}
          </div>
        {/if}
      {:else if $alertStore.type === "tos" || $alertStore.type === "risu-tos"}
        <!-- svelte-ignore a11y_missing_attribute -->
        <!-- svelte-ignore a11y_click_events_have_key_events -->

        {#if $alertStore.type === "tos"}
          <div class="text-textcolor">
            To use Haejeok RisuAI, please review and accept the
            <a
              role="button"
              tabindex="0"
              class="text-green-600 hover:text-green-500 transition-colors duration-200 cursor-pointer"
              onclick={() => {
                openURL(HAEJEOK_TERMS_URL);
              }}
            >
              Terms of Use
            </a>
            and
            <a
              role="button"
              tabindex="0"
              class="text-green-600 hover:text-green-500 transition-colors duration-200 cursor-pointer"
              onclick={() => {
                openURL(HAEJEOK_PRIVACY_URL);
              }}
            >
              Privacy Notice
            </a>.
          </div>
          <div class="text-gray-500 mt-4 text-sm">
            Haejeok RisuAI is an independent fork. RisuRealm and related
            upstream services are operated separately and may require a separate
            acceptance.
          </div>
        {:else}
          <div class="text-textcolor">
            This feature connects to a service operated by the original RisuAI
            maintainers. To continue, please review and accept their
            <a
              role="button"
              tabindex="0"
              class="text-green-600 hover:text-green-500 transition-colors duration-200 cursor-pointer"
              onclick={() => {
                openURL(RISU_SERVICE_TERMS_URL);
              }}
            >
              Terms of Service
            </a>
            and the
            <a
              role="button"
              tabindex="0"
              class="text-green-600 hover:text-green-500 transition-colors duration-200 cursor-pointer"
              onclick={() => {
                openURL(RISU_REALM_CONTENT_RULES_URL);
              }}
            >
              RisuRealm Content Rules
            </a>.
          </div>
          <div class="text-gray-500 mt-4 text-sm">
            These upstream services are not operated by the Haejeok RisuAI
            project.
          </div>
        {/if}
      {:else if $alertStore.type === "pluginconfirm"}
        {@const parts = $alertStore.msg.split("\n\n")}
        {@const mainPart = parts[0]}
        {@const confirmMessage = parts[1]}
        {@const mainParts = mainPart.split("\n")}
        {@const pluginName = mainParts[0]}
        {@const warnings = mainParts.slice(1)}
        <div class="plugin-confirm-content">
          <p class="plugin-name">{pluginName}</p>
          {#if warnings.length > 0}
            <ul class="warnings-list">
              {#each warnings as warning, warningIndex (warningIndex)}
                <li class="warning-item">{warning}</li>
              {/each}
            </ul>
          {/if}
          <p class="confirm-message">{confirmMessage}</p>
        </div>
      {:else if $alertStore.type !== "select" && $alertStore.type !== "requestdata" && $alertStore.type !== "addchar" && $alertStore.type !== "hypaV2" && $alertStore.type !== "chatOptions" && $alertStore.type !== "progress"}
        <span
          data-testid="error-message"
          class="text-gray-300 whitespace-pre-wrap"
        >
          {$alertStore.msg}
        </span>
        {#if $alertStore.submsg}
          <span class="text-gray-500 text-sm">{$alertStore.submsg}</span>
        {/if}

        {#if $alertStore.type === "error" && $alertStore.stackTrace}
          <div class="mt-4">
            <Button
              styled="outlined"
              size="sm"
              onclick={() => (showDetails = !showDetails)}
            >
              {showDetails
                ? m.hideErrorDetails()
                : m.showErrorDetails()}
              {#if showDetails}
                <XIcon class="inline ml-2" />
              {:else}
                <ChevronRightIcon class="inline ml-2" />
              {/if}
            </Button>
            {#if showDetails}
              <div class="stack-trace-wrap">
                <button
                  class="stack-trace-copy"
                  onclick={() =>
                    copyToClipboard(stackTraceCodeBlock, "stack-trace")}
                  title={m.copy()}
                  aria-label={m.copy()}
                >
                  {#if copiedKey === "stack-trace"}
                    <CheckIcon size={14} />
                  {:else}
                    <CopyIcon size={14} />
                  {/if}
                </button>
                <pre
                  class="stack-trace"
                  data-translation-state={stackTraceTranslationState}
                >{stackTraceCodeBlock}</pre>
              </div>
            {/if}
          </div>
        {/if}
      {/if}
      {#if $alertStore.type === "progress"}
        <AlertCompProgress />
      {/if}

      <AlertCompActions {characterItems} />

      {#if $alertStore.type === "requestdata" || $alertStore.type === "hypaV2"}
        <AlertCompRequestData
          bind:generationInfoMenuIndex
          {activeMessages}
          {activeChatData}
        />
      {/if}

      {#if $alertStore.type === "addchar" || $alertStore.type === "chatOptions"}
        <AlertCompAddChar {useExperimental} />
      {/if}
    </div>
  </div>
{:else if $alertStore.type === "cardexport"}
  <AlertCompCardExport
    {presetMetaData}
    hasNonCharxAssets={activeCharHasExtraAssets}
  />
{:else if $alertStore.type === "toast"}
  <div
    class="toast-anime absolute right-0 bottom-0 bg-darkbg p-4 break-any rounded-md flex flex-col max-w-3xl max-h-11/12 overflow-y-auto z-[1000] text-textcolor"
    onanimationend={() => {
      alertStore.set({
        type: "none",
        msg: "",
      });
    }}
  >
    {$alertStore.msg}
  </div>
{:else if $alertStore.type === "selectModule"}
  <ModuleChatMenu
    alertMode
    close={(d: string) => {
      alertStore.set({
        type: "none",
        msg: d,
      });
    }}
  />
{:else if $alertStore.type === "pukmakkurit"}
  <!-- Log Generator by dootaang, GPL3 -->
  <!-- Svelte, Typescript version by Kwaroran -->

  <div
    class="absolute w-full h-full z-[1000] bg-black/50 flex justify-center items-center"
  >
    <div
      class="bg-darkbg p-4 break-any rounded-md flex flex-col max-w-3xl max-h-full overflow-y-auto"
    >
      <h2 class="text-green-700 mt-0 mb-2 w-40 max-w-full">
        {m.preview()}
      </h2>
    </div>
  </div>
{:else if $alertStore.type === "branches"}
  {#if persistedBranchGraphChat || persistedBranchGraph}
    <BranchGraphModal
      chat={persistedBranchGraphChat}
      branchGraph={persistedBranchGraph}
      loading={branchGraphLoading}
      onselect={switchBranchFromGraph}
      onclose={() => alertStore.set({ type: "none", msg: "" })}
    />
  {:else}
    <div
      class="fixed inset-0 z-[1000] bg-black/50 flex items-center justify-center text-textcolor"
    >
      Loading branch graph…
    </div>
  {/if}
{:else if $alertStore.type === "requestlogs"}
  <AlertCompRequestLogs {copiedKey} {copyToClipboard} />
{/if}

<style>
  .plugin-confirm-content .plugin-name {
    font-size: 1.25rem;
    font-weight: bold;
    color: white;
  }
  .plugin-confirm-content .warnings-list {
    list-style-type: disc;
    list-style-position: inside;
    margin-top: 0.5rem;
    margin-bottom: 0.5rem;
    padding-left: 1rem;
    color: #f87171; /* red-400 */
  }
  .plugin-confirm-content .warning-item {
    margin-bottom: 0.25rem;
  }
  .plugin-confirm-content .confirm-message {
    margin-top: 1rem;
    color: #d1d5db; /* gray-300 */
  }
  .break-any {
    word-break: normal;
    overflow-wrap: anywhere;
  }
  @keyframes toastAnime {
    0% {
      opacity: 0;
    }
    50% {
      opacity: 1;
    }
    100% {
      opacity: 0;
    }
  }

  .toast-anime {
    animation: toastAnime 1s ease-out;
  }

  .vis {
    opacity: 1 !important;
    --tw-bg-opacity: 1 !important;
  }

  .stack-trace-wrap {
    position: relative;
    margin-top: 0.5rem;
  }

  .stack-trace {
    background-color: var(--risu-theme-bgcolor);
    color: var(--risu-theme-textcolor2);
    border: 1px solid var(--risu-theme-darkborderc);
    border-radius: 0.25rem;
    padding: 0.75rem 2.75rem 0.75rem 0.75rem;
    font-family: monospace;
    font-size: 0.75rem;
    white-space: pre-wrap;
    word-break: break-all;
    max-height: 200px;
    overflow-y: auto;
  }

  .stack-trace-copy {
    position: absolute;
    top: 0.5rem;
    right: 0.5rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.75rem;
    height: 1.75rem;
    border: 1px solid var(--risu-theme-darkborderc);
    border-radius: 0.375rem;
    background-color: var(--risu-theme-darkbg);
    color: var(--risu-theme-textcolor2);
    transition:
      background-color 0.2s ease,
      color 0.2s ease,
      border-color 0.2s ease;
  }

  .stack-trace-copy:hover {
    background-color: var(--risu-theme-bgcolor);
    color: var(--risu-theme-textcolor);
  }


</style>
