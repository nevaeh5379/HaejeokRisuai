<script lang="ts">
  import * as m from "src/paraglide/messages";
  import { onDestroy } from "svelte";
  import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import {
    trackSettingKeys,
  } from "src/ts/storage/sql/storageEvents.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { CharConfigSubMenu } from "../../ts/character/stores.svelte";
  import { MobileGUI } from "../../ts/core/stores.svelte";
  import {
    SmileIcon,
    UserIcon,
    ActivityIcon,
    BookIcon,
    Braces,
    Volume2Icon,
    Share2Icon,
  } from "@lucide/svelte";
  import { createDeferredTokenCalculator } from "src/ts/tokenizer/deferredTokenCalculator";
  import { safeStructuredClone } from "src/ts/util/polyfill";
  import LoreBook from "./LoreBook/LoreBookSetting.svelte";
  import Help from "../Others/Help.svelte";
  import CharConfigMainPanel from "./CharConfigMainPanel.svelte";
  import CharConfigDisplayPanel from "./CharConfigDisplayPanel.svelte";
  import CharConfigScriptsPanel from "./CharConfigScriptsPanel.svelte";
  import CharConfigSharePanel from "./CharConfigSharePanel.svelte";
  import CharConfigTtsPanel from "./CharConfigTtsPanel.svelte";
  import CharConfigAdvancedPanel from "./CharConfigAdvancedPanel.svelte";
  import {
    buildConfigPersistencePlan,
    readCharacterConfigData,
    updateActiveCharacter,
    updateActiveGroup,
    type CharacterConfigData,
  } from "./charConfigHelpers";

  type TokenSourceState = {
    desc: string | null;
    firstMsg: string | null;
    localNote: string | null;
  };

  type TokenState = {
    desc: number | null;
    firstMsg: number | null;
    localNote: number | null;
  };

  const iconButtonSize = window.innerWidth > 360 ? 24 : 20;
  // -1: firstMessage, 0..n: alternateGreetings[n]
  let greetingIndex = $state(-1);
  let tokens = $state<TokenState>({
    desc: null,
    firstMsg: null,
    localNote: null,
  });

  const tokenCalculator = createDeferredTokenCalculator<TokenSourceState>({
    calculate: async (text) => {
      const { tokenizeAccurate } = await import("../../ts/tokenizer/tokenizer");
      return tokenizeAccurate(text);
    },
    apply: (result) => {
      tokens.desc = result.desc;
      tokens.firstMsg = result.firstMsg;
      tokens.localNote = result.localNote;
    },
  });

  onDestroy(() => tokenCalculator.dispose());

  const rootKeys = [
    "fishSpeechKey",
    "useChatIllustrations",
    "showUnrecommended",
    "hideApiKey",
    "supaModelType",
    "hypav2",
    "hypaV3",
  ] as const;
  const settingsDefaults = {
    fishSpeechKey: "",
    useChatIllustrations: false,
    showUnrecommended: false,
    hideApiKey: false,
    supaModelType: "none",
    hypav2: false,
    hypaV3: false,
  };
  const settingsQuery = createSqlQuery({
    query: async () => {
      trackSettingKeys(rootKeys);
      const sql = await getSqlStorage();
      return sql.setting.getMany(rootKeys);
    },
  });
  const settings = $derived({
    ...settingsDefaults,
    ...(settingsQuery.data ?? {}),
  });

  const characterQuery = createSqlQuery({
    domains: ["character"],
    query: async () => {
      const chaId = activeSelection.chaId;
      if (!chaId) return null;
      const sql = await getSqlStorage();
      return readCharacterConfigData(sql, chaId);
    },
  });
  const activeChatQuery = createSqlQuery({
    domains: ["chat"],
    query: async () => {
      const chatId = activeSelection.chatId;
      if (!chatId) return null;
      const sql = await getSqlStorage();
      return sql.chat.read(
        chatId,
        "id",
        "note",
        "globalAuthorNoteId",
        "supaMemoryData",
      );
    },
  });
  let activeChat = $derived(activeChatQuery.data ?? null);

  let charConfig = $state<CharacterConfigData | null>(null);
  let lastHydratedChaId: string | null = null;
  let lastHydratedCharacter: CharacterConfigData | null = null;
  let lastPersistedConfig: CharacterConfigData | null = null;
  let charPersistTimer: ReturnType<typeof setTimeout> | null = null;

  $effect(() => {
    const chaId = activeSelection.chaId;
    if (!chaId) {
      lastHydratedChaId = null;
      lastHydratedCharacter = null;
      lastPersistedConfig = null;
      charConfig = null;
      return;
    }
    if (lastHydratedChaId !== chaId) {
      lastHydratedChaId = chaId;
      lastHydratedCharacter = null;
      lastPersistedConfig = null;
      charConfig = null;
    }
    const data = characterQuery.data;
    if (!data || data.chaId !== chaId || data === lastHydratedCharacter) return;
    lastHydratedCharacter = data;
    const next = safeStructuredClone(data);
    lastPersistedConfig = safeStructuredClone(next);
    charConfig = next;
  });

  $effect(() => {
    const chaId = activeSelection.chaId;
    const current = charConfig;
    const previous = lastPersistedConfig;
    if (!chaId || !current || !previous || current.chaId !== chaId) return;
    const plan = buildConfigPersistencePlan(previous, current);
    if (!plan) return;

    const snapshot = safeStructuredClone(current);
    if (charPersistTimer) clearTimeout(charPersistTimer);
    charPersistTimer = setTimeout(() => {
      charPersistTimer = null;
      lastPersistedConfig = snapshot;
      if (plan.kind === "character") {
        void updateActiveCharacter(plan.patch);
      } else {
        void updateActiveGroup(plan.patch);
      }
    }, 400);
    return () => {
      if (charPersistTimer) {
        clearTimeout(charPersistTimer);
        charPersistTimer = null;
      }
    };
  });

  let licensed = $derived(
    charConfig && charConfig.type === "character"
      ? (charConfig.license ?? "")
      : "",
  );

  $effect(() => {
    const chara = charConfig;
    const desc = chara && chara.type !== "group" ? chara.desc : null;
    const firstMsg =
      chara && chara.type !== "group"
        ? greetingIndex >= 0
          ? (chara.alternateGreetings[greetingIndex] ?? null)
          : chara.firstMessage
        : null;
    const localNote = activeChat?.note ?? null;

    const changedTokens = tokenCalculator.update({
      desc,
      firstMsg,
      localNote,
    });
    for (const key of changedTokens) {
      tokens[key] = null;
    }
  });

  $effect.pre(() => {
    void activeSelection.chaId;
    greetingIndex = -1;
  });

  $effect.pre(() => {
    const length =
      charConfig && charConfig.type === "character"
        ? (charConfig.alternateGreetings?.length ?? 0)
        : 0;
    if (greetingIndex >= length) {
      greetingIndex = length - 1;
    }
  });

  $effect.pre(() => {
    const config = charConfig;
    if (
      config?.ttsMode === "novelai" &&
      config.naittsConfig === undefined
    ) {
      void updateActiveCharacter({
        naittsConfig: {
          customvoice: false,
          voice: "Aini",
          version: "v2",
        },
      });
    }
  });

  $effect.pre(() => {
    const config = charConfig;
    if (
      config?.ttsMode === "gptsovits" &&
      config.gptSoVitsConfig === undefined
    ) {
      void updateActiveCharacter({
        gptSoVitsConfig: {
          url: "",
          use_auto_path: false,
          ref_audio_path: "",
          use_long_audio: false,
          ref_audio_data: {
            fileName: "",
            assetId: "",
          },
          volume: 1.0,
          text_lang: "auto",
          text: "en",
          use_prompt: false,
          prompt_lang: "en",
          top_p: 1,
          temperature: 0.7,
          speed: 1,
          top_k: 5,
          text_split_method: "cut0",
        },
      });
    }
  });

  $effect.pre(() => {
    const config = charConfig;
    if (
      config?.ttsMode === "fishspeech" &&
      config.fishSpeechConfig === undefined
    ) {
      void updateActiveCharacter({
        fishSpeechConfig: {
          model: {
            _id: "",
            title: "",
            description: "",
          },
          chunk_length: 200,
          normalize: false,
        },
      });
    }
  });

  $effect.pre(() => {
    const config = charConfig;
    if (
      config?.ttsMode === "openai" &&
      config.oaiTTSConfig === undefined
    ) {
      void updateActiveCharacter({
        oaiTTSConfig: {
          enabled: false,
          format: "mp3",
        },
      });
    }
  });

  $effect.pre(() => {
    if (
      charConfig?.type === "group" &&
      ($CharConfigSubMenu === 4 || $CharConfigSubMenu === 5)
    ) {
      $CharConfigSubMenu = 0;
    }
  });
</script>


{#if charConfig}
  {#if licensed !== "private" && !$MobileGUI}
    <div
      class="rs-charconfig-subnav flex mb-2"
      class:gap-2={iconButtonSize === 24}
      class:gap-1={iconButtonSize < 24}
    >
      <button
        data-testid="sidebar-user-icon"
        class={$CharConfigSubMenu === 0 ? "text-textcolor " : "text-textcolor2"}
        onclick={() => {
          $CharConfigSubMenu = 0;
        }}
      >
        <UserIcon size={iconButtonSize} />
      </button>
      <button
        data-testid="sidebar-smile-icon"
        class={$CharConfigSubMenu === 1 ? "text-textcolor" : "text-textcolor2"}
        onclick={() => {
          $CharConfigSubMenu = 1;
        }}
      >
        <SmileIcon size={iconButtonSize} />
      </button>
      <button
        data-testid="sidebar-book-icon"
        class={$CharConfigSubMenu === 3 ? "text-textcolor" : "text-textcolor2"}
        onclick={() => {
          $CharConfigSubMenu = 3;
        }}
      >
        <BookIcon size={iconButtonSize} />
      </button>
      {#if charConfig.type === "character"}
        <button
          data-testid="sidebar-volume2-icon"
          class={$CharConfigSubMenu === 5
            ? "text-textcolor"
            : "text-textcolor2"}
          onclick={() => {
            $CharConfigSubMenu = 5;
          }}
        >
          <Volume2Icon size={iconButtonSize} />
        </button>
        <button
          data-testid="sidebar-braces-icon"
          class={$CharConfigSubMenu === 4
            ? "text-textcolor"
            : "text-textcolor2"}
          onclick={() => {
            $CharConfigSubMenu = 4;
          }}
        >
          <Braces size={iconButtonSize} />
        </button>
      {/if}
      <button
        data-testid="sidebar-activity-icon"
        class={$CharConfigSubMenu === 2 ? "text-textcolor" : "text-textcolor2"}
        onclick={() => {
          $CharConfigSubMenu = 2;
        }}
      >
        <ActivityIcon size={iconButtonSize} />
      </button>
      {#if charConfig.type === "character"}
        <button
          data-testid="sidebar-share2-icon"
          class={$CharConfigSubMenu === 6
            ? "text-textcolor"
            : "text-textcolor2"}
          onclick={() => {
            $CharConfigSubMenu = 6;
          }}
        >
          <Share2Icon size={iconButtonSize} />
        </button>
      {/if}
    </div>
  {/if}

  {#if $CharConfigSubMenu === 0}
    <CharConfigMainPanel
      config={charConfig}
      {tokens}
      {activeChat}
      {licensed}
      bind:greetingIndex
    />
  {:else if licensed === "private"}
    <span>You are not allowed</span>
    {(() => {
      $CharConfigSubMenu = 0;
    })()}
  {:else if $CharConfigSubMenu === 1}
    <CharConfigDisplayPanel
      config={charConfig}
      useChatIllustrations={settings.useChatIllustrations}
    />
  {:else if $CharConfigSubMenu === 3}
    {#if !$MobileGUI}
      <h2 class="mb-2 text-2xl font-bold mt-2">
        {m.loreBook()}
        <Help key="lorebook" />
      </h2>
    {/if}
    <LoreBook />
  {:else if $CharConfigSubMenu === 4}
    <CharConfigScriptsPanel
      config={charConfig}
      showUnrecommended={settings.showUnrecommended}
    />
  {:else if $CharConfigSubMenu === 6}
    <CharConfigSharePanel config={charConfig} />
  {:else if $CharConfigSubMenu === 5}
    <CharConfigTtsPanel
      config={charConfig}
      fishSpeechKey={settings.fishSpeechKey}
      hideApiKey={settings.hideApiKey}
    />
  {:else if $CharConfigSubMenu === 2}
    <CharConfigAdvancedPanel
      config={charConfig}
      {activeChat}
      showUnrecommended={settings.showUnrecommended}
      supaModelType={settings.supaModelType}
      hypav2={settings.hypav2}
      hypaV3={settings.hypaV3}
    />
  {/if}
{/if}
