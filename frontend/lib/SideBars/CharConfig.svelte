<script lang="ts">
  import AuthorNoteEditor from "./AuthorNoteEditor.svelte";
  import IllustrationSettings from "../Setting/Pages/IllustrationSettings.svelte";
  import { language } from "../../lang";
  import { saveImage as saveAsset } from "../../ts/storage/files/assetPersistence";
  import type { groupChat } from "@risuai/protocol/domain/database.ts";
  import type { character } from "@risuai/protocol/domain/legacy/character.ts";

  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import {
    trackSettingKeys,
    batchStorageNotifications,
  } from "src/ts/storage/sql/storageEvents.svelte";
  import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import {
    CHARACTER_KEYS,
    type CharacterFields,
    type CharacterUpdate,
  } from "@risuai/protocol/domain/character.ts";
  import type { ExactChatUpdate } from "@risuai/protocol/domain/chat.ts";
  import { onDestroy } from "svelte";
  import { CharConfigSubMenu } from "../../ts/character/stores.svelte";
  import {
    MobileGUI,
    ShowRealmFrameStore,
    selectedCharID,
    hypaV3ModalOpen,
  } from "../../ts/core/stores.svelte";
  import {
    PlusIcon,
    SmileIcon,
    TrashIcon,
    UserIcon,
    ActivityIcon,
    BookIcon,
    User,
    Braces,
    Volume2Icon,
    DownloadIcon,
    HardDriveUploadIcon,
    Share2Icon,
    ImageIcon,
    ImageOffIcon,
    ArrowUp,
    ArrowDown,
  } from "@lucide/svelte";
  import Check from "../UI/GUI/CheckInput.svelte";
  import {
    addCharEmotion,
    addingEmotion,
    rmCharEmotion,
  } from "../../ts/character/emotion";
  import { getCharImage } from "../../ts/character/image";
  import {
    selectCharImg,
    removeChar,
    changeCharImage,
  } from "../../ts/character/operations";
  import { makeGroupImage } from "../../ts/process/chat/group";
  import LoreBook from "./LoreBook/LoreBookSetting.svelte";
  import {
    alertNormal,
    alertRisuServiceTOS,
    showHypaV2Alert,
  } from "../../ts/gui/alert";
  import BarIcon from "./BarIcon.svelte";
  import {
    getAuthorNoteDefaultText,
    selectMultipleFile,
    selectSingleFile,
  } from "../../ts/util/util";
  import { findCharacterbyId } from "../../ts/character/lookup";
  import Help from "../Others/Help.svelte";
  import { exportChar } from "src/ts/character/cards/export";
  import {
    getElevenTTSVoices,
    getWebSpeechTTSVoices,
    getVOICEVOXVoices,
    oaiVoices,
    getNovelAIVoices,
  } from "src/ts/process/tts/tts";
  import { getFileSrc } from "src/ts/core/globalApi.svelte";
  import { addGroupChar, rmCharFromGroup } from "src/ts/process/chat/group";
  import TextInput from "../UI/GUI/TextInput.svelte";
  import NumberInput from "../UI/GUI/NumberInput.svelte";
  import TextAreaInput from "../UI/GUI/TextAreaInput.svelte";
  import Button from "../UI/GUI/Button.svelte";
  import SelectInput from "../UI/GUI/SelectInput.svelte";
  import OptionInput from "../UI/GUI/OptionInput.svelte";
  import RegexList from "./Scripts/RegexList.svelte";
  import TriggerList from "./Scripts/TriggerList.svelte";
  import CheckInput from "../UI/GUI/CheckInput.svelte";
  import { updateInlayScreen } from "src/ts/process/files/inlayScreen";
  import MultiLangInput from "../UI/GUI/MultiLangInput.svelte";
  import { applyModule } from "src/ts/process/modules/modules";
  import { exportRegex, importRegex } from "src/ts/process/scripts/scripts";
  import SliderInput from "../UI/GUI/SliderInput.svelte";
  import { convertCharacterToModule } from "src/ts/character/convert";
  import { getMimeType } from "src/ts/media";
  import { createDeferredTokenCalculator } from "src/ts/tokenizer/deferredTokenCalculator";
  import AdditionalAssetsSection from "./Character/AdditionalAssetsSection.svelte";
  import OnboardingEditor from "./OnboardingEditor.svelte";

  async function updateActiveCharacter(patch: CharacterUpdate): Promise<void> {
    const chaId = activeSelection.chaId;
    if (!chaId) return;
    const sql = await getSqlStorage();
    await sql.character.update(chaId, patch);
  }

  async function updateActiveChat<T extends ExactChatUpdate<T>>(
    patch: T,
  ): Promise<void> {
    const chatId = activeSelection.chatId;
    if (!chatId) return;
    const sql = await getSqlStorage();
    await sql.chat.update(chatId, patch);
  }

  let iconRemoveMode = $state(false);
  let viewSubMenu = $state(0);
  let charMainTab = $state(0);
  let emos: [string, string][] = $state([]);
  let iconButtonSize = window.innerWidth > 360 ? (24 as const) : (20 as const);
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

  type GptSoVitsTextLang = NonNullable<
    NonNullable<CharacterFields["gptSoVitsConfig"]>["text_lang"]
  >;
  type GptSoVitsTextSplitMethod = NonNullable<
    NonNullable<CharacterFields["gptSoVitsConfig"]>["text_split_method"]
  >;
  type OaiTtsFormat = NonNullable<
    NonNullable<CharacterFields["oaiTTSConfig"]>["format"]
  >;

  type CharacterConfigOverrides = {
    image: string;
    newGenData: NonNullable<CharacterFields["newGenData"]>;
    additionalData: {
      tag?: string[];
      creator: string;
      character_version: string;
    };
    ttsMode: string;
    ttsSpeech: string;
    voicevoxConfig: {
      speaker: string;
      SPEED_SCALE: number;
      PITCH_SCALE: number;
      INTONATION_SCALE: number;
      VOLUME_SCALE: number;
    };
    naittsConfig?: {
      customvoice: boolean;
      voice: string;
      version: string;
    };
    gptSoVitsConfig?: {
      url: string;
      use_auto_path: boolean;
      ref_audio_path: string;
      use_long_audio: boolean;
      ref_audio_data: {
        fileName: string;
        assetId: string;
      };
      volume: number;
      text_lang: GptSoVitsTextLang;
      text: string;
      use_prompt: boolean;
      prompt: string;
      prompt_lang: GptSoVitsTextLang;
      top_p: number;
      temperature: number;
      speed: number;
      top_k: number;
      text_split_method: GptSoVitsTextSplitMethod;
    };
    fishSpeechConfig?: {
      model: {
        _id: string;
        title: string;
        description: string;
      };
      chunk_length: number;
      normalize: boolean;
    };
    oaiVoice: string;
    oaiTTSConfig?: {
      enabled: boolean;
      baseURL: string;
      apiKey: string;
      model: string;
      voice: string;
      format: OaiTtsFormat;
    };
    backgroundHTML: string;
    virtualscript: string;
    depth_prompt: {
      depth: number;
      prompt: string;
    };
    hfTTS: {
      model: string;
      language: string;
    };
    defaultVariables: string;
    translatorNote: string;
    customModuleToggle: string;
    nickname: string;
  };

  type CharacterConfigData = Omit<
    CharacterFields,
    "type" | keyof CharacterConfigOverrides
  > &
    CharacterConfigOverrides & {
      type: "character" | "group";
      characters?: string[];
      characterTalks?: number[];
      characterActive?: boolean[];
      orderByOrder?: boolean;
    };

  type RawCharacterConfig = Omit<CharacterFields, "type"> & {
    type: "character" | "group";
    characters?: string[];
    characterTalks?: number[];
    characterActive?: boolean[];
    orderByOrder?: boolean;
  };

  function normalizeCharacterConfig(
    raw: RawCharacterConfig,
  ): CharacterConfigData {
    const voicevox = raw.voicevoxConfig;
    const naitts = raw.naittsConfig;
    const gptSoVits = raw.gptSoVitsConfig;
    const fishSpeech = raw.fishSpeechConfig;
    const oaiTTS = raw.oaiTTSConfig;

    return {
      ...raw,
      image: raw.image ?? "",
      newGenData: {
        prompt: raw.newGenData?.prompt ?? "",
        negative: raw.newGenData?.negative ?? "",
        instructions: raw.newGenData?.instructions ?? "",
        emotionInstructions: raw.newGenData?.emotionInstructions ?? "",
      },
      additionalData: {
        ...(raw.additionalData ?? {}),
        creator: raw.additionalData?.creator ?? "",
        character_version: raw.additionalData?.character_version ?? "",
      },
      ttsMode: raw.ttsMode ?? "",
      ttsSpeech: raw.ttsSpeech ?? "",
      voicevoxConfig: {
        speaker: voicevox?.speaker ?? "",
        SPEED_SCALE: voicevox?.SPEED_SCALE ?? 1,
        PITCH_SCALE: voicevox?.PITCH_SCALE ?? 0,
        INTONATION_SCALE: voicevox?.INTONATION_SCALE ?? 0,
        VOLUME_SCALE: voicevox?.VOLUME_SCALE ?? 1,
      },
      naittsConfig: naitts
        ? {
            customvoice: naitts.customvoice ?? false,
            voice: naitts.voice ?? "Aini",
            version: naitts.version ?? "v2",
          }
        : undefined,
      gptSoVitsConfig: gptSoVits
        ? {
            url: gptSoVits.url ?? "",
            use_auto_path: gptSoVits.use_auto_path ?? false,
            ref_audio_path: gptSoVits.ref_audio_path ?? "",
            use_long_audio: gptSoVits.use_long_audio ?? false,
            ref_audio_data: {
              fileName: gptSoVits.ref_audio_data?.fileName ?? "",
              assetId: gptSoVits.ref_audio_data?.assetId ?? "",
            },
            volume: gptSoVits.volume ?? 1.0,
            text_lang: gptSoVits.text_lang ?? "auto",
            text: gptSoVits.text ?? "en",
            use_prompt: gptSoVits.use_prompt ?? false,
            prompt: gptSoVits.prompt ?? "",
            prompt_lang: gptSoVits.prompt_lang ?? "en",
            top_p: gptSoVits.top_p ?? 1,
            temperature: gptSoVits.temperature ?? 0.7,
            speed: gptSoVits.speed ?? 1,
            top_k: gptSoVits.top_k ?? 5,
            text_split_method: gptSoVits.text_split_method ?? "cut0",
          }
        : undefined,
      fishSpeechConfig: fishSpeech
        ? {
            model: {
              _id: fishSpeech.model?._id ?? "",
              title: fishSpeech.model?.title ?? "",
              description: fishSpeech.model?.description ?? "",
            },
            chunk_length: fishSpeech.chunk_length ?? 200,
            normalize: fishSpeech.normalize ?? false,
          }
        : undefined,
      oaiVoice: raw.oaiVoice ?? "",
      oaiTTSConfig: oaiTTS
        ? {
            enabled: oaiTTS.enabled ?? false,
            baseURL: oaiTTS.baseURL ?? "",
            apiKey: oaiTTS.apiKey ?? "",
            model: oaiTTS.model ?? "",
            voice: oaiTTS.voice ?? "",
            format: oaiTTS.format ?? "mp3",
          }
        : undefined,
      backgroundHTML: raw.backgroundHTML ?? "",
      virtualscript: raw.virtualscript ?? "",
      depth_prompt: {
        depth: raw.depth_prompt?.depth ?? 0,
        prompt: raw.depth_prompt?.prompt ?? "",
      },
      hfTTS: {
        model: raw.hfTTS?.model ?? "",
        language: raw.hfTTS?.language ?? "en",
      },
      defaultVariables: raw.defaultVariables ?? "",
      translatorNote: raw.translatorNote ?? "",
      customModuleToggle: raw.customModuleToggle ?? "",
      nickname: raw.nickname ?? "",
    };
  }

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
      const keys = CHARACTER_KEYS as unknown as [
        keyof CharacterFields,
        ...(keyof CharacterFields)[],
      ];
      const fields = (await sql.character.read(
        chaId,
        ...keys,
      )) as unknown as RawCharacterConfig;
      if ((fields.type as string) === "group") {
        const groupKeys = [
          "characters",
          "characterTalks",
          "characterActive",
          "orderByOrder",
        ] as unknown as [keyof CharacterFields, ...(keyof CharacterFields)[]];
        const groupFields = (await sql.character.read(
          chaId,
          ...groupKeys,
        )) as unknown as Partial<RawCharacterConfig>;
        Object.assign(fields, groupFields);
      }
      return normalizeCharacterConfig(fields);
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

  /** Fields that must never be written back from the config mirror. */
  const CHAR_CONFIG_EXCLUDED = new Set([
    "chaId",
    "type",
    "position",
    "creationDate",
    "modificationDate",
    "lastInteraction",
    "detailsLoaded",
    "trashTime",
    "chats",
    "chatPage",
    "chatFolders",
  ]);

  /**
   * Serializes the editable character config fields, excluding identity and
   * runtime metadata, so persisted patches only contain user-editable values.
   * 식별자와 런타임 메타데이터를 제외한 편집 가능한 캐릭터 설정 필드를 직렬화하여
   * 저장 패치에 사용자 편집 값만 포함되도록 합니다.
   *
   * @param value - Character config to serialize. 직렬화할 캐릭터 설정입니다.
   * @returns Stable JSON snapshot of editable fields. 편집 가능한 필드의 안정된 JSON 스냅샷입니다.
   */
  function snapshotCharConfig(value: CharacterConfigData): string {
    const snapshot: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      if (CHAR_CONFIG_EXCLUDED.has(key)) continue;
      snapshot[key] = (value as unknown as Record<string, unknown>)[key];
    }
    return JSON.stringify(snapshot);
  }

  let charConfig = $state<CharacterConfigData | null>(null);
  let lastHydratedChaId: string | null = null;
  let lastHydratedCharacter: CharacterConfigData | null = null;
  let lastCharConfigJson = "";
  let charPersistTimer: ReturnType<typeof setTimeout> | null = null;
  $effect(() => {
    const chaId = activeSelection.chaId;
    if (!chaId) {
      lastHydratedChaId = null;
      lastHydratedCharacter = null;
      lastCharConfigJson = "";
      charConfig = null;
      return;
    }
    if (lastHydratedChaId !== chaId) {
      lastHydratedChaId = chaId;
      lastHydratedCharacter = null;
      lastCharConfigJson = "";
      charConfig = null;
    }
    const data = characterQuery.data;
    if (!data || data.chaId !== chaId || data === lastHydratedCharacter) return;
    lastHydratedCharacter = data;
    const next = structuredClone($state.snapshot(data));
    charConfig = next;
    lastCharConfigJson = snapshotCharConfig(next);
  });
  $effect(() => {
    const chaId = activeSelection.chaId;
    const char = charConfig;
    if (!chaId || !char || char.chaId !== chaId) return;
    const json = snapshotCharConfig(char);
    if (json === lastCharConfigJson) return;
    const prevJson = lastCharConfigJson;
    lastCharConfigJson = json;
    if (!prevJson) return;
    const prev = JSON.parse(prevJson) as Record<string, unknown>;
    const current = JSON.parse(json) as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    let changed = false;
    const keys = new Set([...Object.keys(prev), ...Object.keys(current)]);
    for (const key of keys) {
      if (JSON.stringify(prev[key]) !== JSON.stringify(current[key])) {
        patch[key] = current[key];
        changed = true;
      }
    }
    if (!changed) return;
    if (charPersistTimer) clearTimeout(charPersistTimer);
    charPersistTimer = setTimeout(() => {
      charPersistTimer = null;
      void updateActiveCharacter(patch as unknown as CharacterUpdate);
    }, 400);
    return () => {
      if (charPersistTimer) {
        clearTimeout(charPersistTimer);
        charPersistTimer = null;
      }
    };
  });

  let licensed = $derived(
    charConfig?.type === "character" ? (charConfig?.license ?? "") : "",
  );

  $effect.pre(() => {
    emos = charConfig?.emotionImages ?? [];
  });

  $effect(() => {
    const chara = charConfig;
    const desc = chara?.type !== "group" ? (chara?.desc ?? null) : null;
    const firstMsg =
      chara?.type !== "group" ? (chara?.firstMessage ?? null) : null;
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
    if (
      charConfig?.ttsMode === "novelai" &&
      charConfig?.naittsConfig === undefined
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
    if (
      charConfig?.ttsMode === "gptsovits" &&
      charConfig?.gptSoVitsConfig === undefined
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

  interface FishSpeechModelItem {
    _id?: string | null;
    title?: string | null;
    description?: string | null;
  }

  interface FishSpeechModelsResponse {
    items?: FishSpeechModelItem[];
  }

  let fishSpeechModels = $state<
    {
      _id: string;
      title: string;
      description: string;
    }[]
  >([]);

  $effect.pre(() => {
    if (
      charConfig?.ttsMode === "fishspeech" &&
      charConfig?.fishSpeechConfig === undefined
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
    if (
      charConfig?.ttsMode === "openai" &&
      charConfig?.oaiTTSConfig === undefined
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

  async function getFishSpeechModels() {
    try {
      const res = await fetch(`https://api.fish.audio/model?self=true`, {
        headers: {
          Authorization: `Bearer ${settings.fishSpeechKey}`,
        },
      });
      const data = (await res.json()) as FishSpeechModelsResponse;
      const items = data.items;
      console.log(items);
      console.log(charConfig);

      if (Array.isArray(items)) {
        fishSpeechModels = items.map((item: FishSpeechModelItem) => ({
          _id: item._id || "",
          title: item.title || "",
          description: item.description || "",
        }));
      } else {
        console.error("Expected an array of items, but received:", items);
        fishSpeechModels = [];
      }
    } catch (error) {
      console.error("Error fetching fish speech models:", error);
      fishSpeechModels = [];
    }
  }

  function moveAlternateGreetingUp(index: number) {
    if (index === 0) return;
    if (charConfig?.type === "character") {
      const alternateGreetings = [...(charConfig.alternateGreetings ?? [])];
      const temp = alternateGreetings[index];
      alternateGreetings[index] = alternateGreetings[index - 1];
      alternateGreetings[index - 1] = temp;
      charConfig.alternateGreetings = alternateGreetings;
    }
  }

  function moveAlternateGreetingDown(index: number) {
    if (index === (charConfig?.alternateGreetings?.length ?? 0) - 1) return;
    if (charConfig?.type === "character") {
      const alternateGreetings = [...(charConfig.alternateGreetings ?? [])];
      const temp = alternateGreetings[index];
      alternateGreetings[index] = alternateGreetings[index + 1];
      alternateGreetings[index + 1] = temp;
      charConfig.alternateGreetings = alternateGreetings;
    }
  }

  async function getGroupCharImage(charId: string): Promise<string> {
    const char = await findCharacterbyId(charId);
    return (
      (await getCharImage(char.image ?? "", "css", { thumbnail: true })) ?? ""
    );
  }

  function toLegacyCharacter(config: CharacterConfigData): character {
    return {
      ...config,
      type: "character",
      realmId: config.realmId ?? "",
      chats: [],
      chatFolders: [],
      chatPage: 0,
    };
  }

  function updateConfigInlayScreen(
    config: CharacterConfigData,
  ): CharacterConfigData {
    if (config.type !== "character") return config;
    const updated = updateInlayScreen(toLegacyCharacter(config));
    if (updated.newGenData) {
      config.newGenData = updated.newGenData;
    }
    return config;
  }

  function handleSupaMemoryChange(event: {
    currentTarget: HTMLTextAreaElement | HTMLDivElement;
  }) {
    const target = event.currentTarget;
    const value =
      target instanceof HTMLTextAreaElement
        ? target.value
        : (target.textContent ?? "");
    void updateActiveChat({ supaMemoryData: value });
  }

  /** Group-only fields are not typed CharacterFields keys; cast on read. */
  let groupChar = $derived(
    charConfig as unknown as
      | (groupChat & {
          characters: string[];
          characterTalks?: number[];
          characterActive?: boolean[];
        })
      | null,
  );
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
    {#if charConfig.type !== "group" && licensed !== "private"}
      <div class="flex flex-col flex-1 min-h-0 h-full">
        <TextInput
          size="xl"
          marginBottom
          placeholder="Character Name"
          bind:value={charConfig.name}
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
            <span>{language.description}</span>
          </button>
          <button
            onclick={() => {
              charMainTab = 1;
            }}
            class="p-2 flex-1 border-r border-l border-selected"
            class:bg-selected={charMainTab === 1}
          >
            <span>{language.firstMessage}</span>
          </button>
          <button
            onclick={() => {
              charMainTab = 2;
            }}
            class="p-2 flex-1"
            class:bg-selected={charMainTab === 2}
          >
            <span>{language.authorNote}</span>
          </button>
        </div>

        {#if charMainTab === 0}
          <div class="flex items-center justify-between mb-1 shrink-0">
            <span class="text-textcolor flex items-center gap-1">
              {language.description}
              <Help key="charDesc" />
            </span>
            <span class="rs-charconfig-token-badge text-textcolor2 text-sm">
              {tokens.desc ?? "…"}
              {language.tokens}
            </span>
          </div>
          <div class="flex-1 min-h-0 flex flex-col mb-1">
            <TextAreaInput
              height="full"
              className="flex-1 h-full min-h-0"
              highlight
              autocomplete="off"
              bind:value={charConfig.desc}
            ></TextAreaInput>
          </div>
        {:else if charMainTab === 1}
          <div class="flex items-center justify-between mb-1 shrink-0">
            <span class="text-textcolor flex items-center gap-1">
              {language.firstMessage}
              <Help key="charFirstMessage" />
            </span>
            <span class="rs-charconfig-token-badge text-textcolor2 text-sm">
              {tokens.firstMsg ?? "…"}
              {language.tokens}
            </span>
          </div>
          <div class="flex-1 min-h-0 flex flex-col mb-1">
            <TextAreaInput
              height="full"
              className="flex-1 h-full min-h-0"
              highlight
              autocomplete="off"
              bind:value={charConfig.firstMessage}
            ></TextAreaInput>
          </div>
        {:else if charMainTab === 2}
          <div class="flex items-center justify-between mb-1 shrink-0">
            <span class="text-textcolor flex items-center gap-1">
              {language.authorNote}
              <Help key="chatNote" />
            </span>
            {#if !activeChat?.globalAuthorNoteId}
              <span class="rs-charconfig-token-badge text-textcolor2 text-sm">
                {tokens.localNote ?? "…"}
                {language.tokens}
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
    {:else if licensed !== "private" && charConfig.type === "group"}
      <TextInput
        size="xl"
        marginBottom
        placeholder="Group Name"
        bind:value={charConfig.name}
      />
      <span class="text-textcolor">{language.character}</span>
      <div class="rs-charconfig-card p-4 gap-2 bg-bgcolor rounded-lg char-grid">
        {#if (groupChar?.characters?.length ?? 0) === 0}
          <span class="text-textcolor2">No Character</span>
        {:else}
          <div></div>
          <div class="text-center">{language.talkness}</div>
          <div class="text-center">{language.active}</div>
          {#each groupChar?.characters ?? [] as char, i}
            {#await getGroupCharImage(char)}
              <BarIcon
                onClick={() => {
                  rmCharFromGroup(i);
                }}
              >
                <User />
              </BarIcon>
            {:then im}
              <BarIcon
                onClick={() => {
                  rmCharFromGroup(i);
                }}
                additionalStyle={im}
              />
            {/await}
            <div class="flex items-center px-2 py-3">
              {#each [1, 2, 3, 4, 5, 6] as barIndex}
                <button
                  class="bg-selected h-full flex-1 border-r-bgcolor border-r"
                  aria-labelledby="loading"
                  class:bg-green-500={(groupChar?.characterTalks?.[i] ?? 0) >=
                    (1 / 6) * barIndex}
                  class:bg-selected={(groupChar?.characterTalks?.[i] ?? 0) <
                    (1 / 6) * barIndex}
                  class:rounded-l-lg={barIndex === 1}
                  class:rounded-r-lg={barIndex === 6}
                  onclick={() => {
                    if (
                      charConfig?.type === "group" &&
                      groupChar?.characterTalks
                    ) {
                      const characterTalks = [...groupChar.characterTalks];
                      characterTalks[i] = (1 / 6) * barIndex;
                      void updateActiveCharacter({
                        characterTalks,
                      } as unknown as CharacterUpdate);
                    }
                  }}
                ></button>
              {/each}
            </div>
            <div class="flex items-center justify-center">
              <Check
                margin={false}
                check={groupChar?.characterActive?.[i] ?? false}
                onChange={(v: boolean) => {
                  if (!groupChar?.characterActive) return;
                  const characterActive = [...groupChar.characterActive];
                  characterActive[i] = v;
                  void updateActiveCharacter({
                    characterActive,
                  } as unknown as CharacterUpdate);
                }}
              />
            </div>
          {/each}
        {/if}
      </div>
      <div class="text-textcolor2 mt-1 flex mb-6">
        <button
          onclick={addGroupChar}
          class="hover:text-textcolor cursor-pointer"
        >
          <PlusIcon />
        </button>
      </div>

      <span class="text-textcolor">
        {language.authorNote}
        <Help key="chatNote" />
      </span>
      {#key `${activeSelection.chaId}/${activeChat?.id}`}
        <AuthorNoteEditor chatId={activeChat?.id ?? ""} />
      {/key}
      {#if !activeChat?.globalAuthorNoteId}
        <span class="text-textcolor2 mb-6 text-sm">
          {tokens.localNote ?? "…"}
          {language.tokens}
        </span>
      {/if}

      {#if !$MobileGUI}
        <div class="flex mt-2 items-center">
          <Check
            check={groupChar?.orderByOrder ?? false}
            onChange={(v: boolean) =>
              void updateActiveCharacter({
                orderByOrder: v,
              } as unknown as CharacterUpdate)}
            name={language.orderByOrder}
          />
        </div>
      {/if}
    {/if}
  {:else if licensed === "private"}
    <span>You are not allowed</span>
    {(() => {
      $CharConfigSubMenu = 0;
    })()}
  {:else if $CharConfigSubMenu === 1}
    {#if !$MobileGUI}
      <h2 class="mb-2 text-2xl font-bold mt-2">{language.characterDisplay}</h2>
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
          {charConfig.type !== "group" ? language.charIcon : language.groupIcon}
        </span>
      </button>
      <button
        onclick={() => {
          viewSubMenu = 1;
        }}
        class="p2 flex-1 border-r border-l border-selected"
        class:bg-selected={viewSubMenu === 1}
      >
        <span>{language.viewScreen}</span>
      </button>
      <button
        onclick={() => {
          viewSubMenu = 2;
        }}
        class="p-2 flex-1"
        class:bg-selected={viewSubMenu === 2}
      >
        <span>{language.additionalAssets}</span>
      </button>
    </div>

    {#if viewSubMenu === 0}
      {#if charConfig.type === "group"}
        <button
          onclick={async () => {
            await selectCharImg($selectedCharID);
          }}
        >
          {#await getCharImage(charConfig.image, "css")}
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
          {#if charConfig.image !== "" && charConfig.image}
            <button
              onclick={() => {
                const config = charConfig;
                if (!config) return;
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
              {#await getCharImage(charConfig.image, charConfig.largePortrait ? "lgcss" : "css")}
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
          {#if charConfig.ccAssets}
            {#each charConfig.ccAssets as assets, i}
              <button
                onclick={async () => {
                  const config = charConfig;
                  if (!config || !config.ccAssets) return;
                  if (!iconRemoveMode) {
                    void changeCharImage($selectedCharID, i);
                  } else if (config.type === "character") {
                    config.ccAssets.splice(i, 1);
                    iconRemoveMode = false;
                  }
                }}
              >
                {#await getCharImage(assets.uri, charConfig.largePortrait ? "lgcss" : "css")}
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
              style={charConfig.largePortrait ? "height: 10.66rem;" : ""}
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

      {#if charConfig.type === "character" && charConfig.image !== ""}
        <div class="flex items-center mt-4">
          <Check
            bind:check={charConfig.largePortrait}
            name={language.largePortrait}
          />
        </div>
      {/if}

      {#if charConfig.type === "group"}
        <Button onclick={makeGroupImage}>
          {language.createGroupImg}
        </Button>
      {/if}
    {:else if viewSubMenu === 1}
      <!-- svelte-ignore block_empty -->

      {#if charConfig.type !== "group"}
        <SelectInput
          className="mb-2"
          bind:value={charConfig.viewScreen}
          onchange={() => {
            const config = charConfig;
            if (!config) return;
            if (config.type === "character") {
              const updated = updateConfigInlayScreen(config);
              charConfig = updated;
              void updateActiveCharacter({ newGenData: updated.newGenData });
            }
          }}
        >
          <OptionInput value="none">{language.none}</OptionInput>
          <OptionInput value="emotion">{language.emotionImage}</OptionInput>
          <OptionInput value="imggen">{language.imageGeneration}</OptionInput>
        </SelectInput>
      {:else}
        <SelectInput className="mb-2" bind:value={charConfig.viewScreen}>
          <OptionInput value="none">{language.none}</OptionInput>
          <OptionInput value="single">{language.singleView}</OptionInput>
          <OptionInput value="multiple">{language.SpacedView}</OptionInput>
          <OptionInput value="emp">{language.emphasizedView}</OptionInput>
        </SelectInput>
      {/if}

      {#if charConfig.viewScreen === "emotion"}
        <span class="text-textcolor mt-6">
          {language.emotionImage}
          <Help key="emotion" />
        </span>
        <span class="text-textcolor2 text-xs">{language.emotionWarn}</span>

        <div
          class="rs-charconfig-card w-full max-w-full border border-selected p-2 rounded-md"
        >
          <table class="w-full max-w-full tabler">
            <tbody>
              <tr>
                <th class="font-medium w-1/3">{language.image}</th>
                <th class="font-medium w-1/2">{language.emotion}</th>
                <th class="font-medium"></th>
              </tr>
              {#if charConfig.emotionImages.length === 0}
                <tr>
                  <td colspan="3">{language.noImages}</td>
                </tr>
              {:else}
                {#each emos as emo, i}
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
                        bind:value={charConfig.emotionImages[i][0]}
                      />
                    </td>
                    <td>
                      <button
                        class="font-medium cursor-pointer hover:text-green-500"
                        onclick={() => {
                          rmCharEmotion($selectedCharID, i);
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
                addCharEmotion($selectedCharID);
              }}
            >
              <PlusIcon />
            </button>
          {:else}
            <span>Loading...</span>
          {/if}
        </div>

        {#if charConfig.inlayViewScreen}
          <span class="text-textcolor mt-2">{language.imgGenInstructions}</span>
          <TextAreaInput
            highlight
            bind:value={charConfig.newGenData.emotionInstructions}
          />
        {/if}

        <CheckInput
          bind:check={charConfig.inlayViewScreen}
          name={language.inlayViewScreen}
          onChange={() => {
            const config = charConfig;
            if (!config) return;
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

              charConfig = updateConfigInlayScreen(config);
            }
          }}
        />
      {/if}
      {#if charConfig.viewScreen === "imggen"}
        <span class="text-textcolor mt-6">
          {language.imageGeneration}
          <Help key="imggen" />
        </span>
        <span class="text-textcolor2 text-xs">{language.emotionWarn}</span>

        <span class="text-textcolor mt-2">{language.imgGenPrompt}</span>
        <TextAreaInput highlight bind:value={charConfig.newGenData.prompt} />
        <span class="text-textcolor mt-2">{language.imgGenNegatives}</span>
        <TextAreaInput highlight bind:value={charConfig.newGenData.negative} />
        <span class="text-textcolor mt-2">{language.imgGenInstructions}</span>
        <TextAreaInput
          highlight
          bind:value={charConfig.newGenData.instructions}
        />

        <CheckInput
          bind:check={charConfig.inlayViewScreen}
          name={language.inlayViewScreen}
          onChange={() => {
            const config = charConfig;
            if (!config) return;
            if (config.type === "character") {
              charConfig = updateConfigInlayScreen(config);
            }
          }}
        />
      {/if}
      {#if settings.useChatIllustrations}
        <IllustrationSettings characterId={activeSelection.chaId ?? ""} />
      {/if}
    {:else if viewSubMenu === 2}
      <AdditionalAssetsSection />
    {/if}
  {:else if $CharConfigSubMenu === 3}
    {#if !$MobileGUI}
      <h2 class="mb-2 text-2xl font-bold mt-2">
        {language.loreBook}
        <Help key="lorebook" />
      </h2>
    {/if}
    <LoreBook />
  {:else if $CharConfigSubMenu === 4}
    {#if charConfig.type === "character"}
      {#if !$MobileGUI}
        <h2 class="mb-2 text-2xl font-bold mt-2">{language.scripts}</h2>
      {/if}

      <span class="text-textcolor mt-2">
        {language.backgroundHTML}
        <Help key="backgroundHTML" />
      </span>
      <TextAreaInput
        highlight
        margin="both"
        autocomplete="off"
        bind:value={charConfig.backgroundHTML}
      ></TextAreaInput>

      <span class="text-textcolor mt-4">
        {language.regexScript}
        <Help key="regexScript" />
      </span>
      <RegexList bind:value={charConfig.customscript} />
      <div class="text-textcolor2 mt-2 flex gap-2">
        <button
          class="font-medium cursor-pointer hover:text-green-500"
          onclick={() => {
            const config = charConfig;
            if (!config) return;
            if (config.type === "character") {
              const script = config.customscript;
              script.push({
                comment: "",
                in: "",
                out: "",
                type: "editinput",
              });
              config.customscript = script;
            }
          }}
        >
          <PlusIcon />
        </button>
        <button
          class="font-medium cursor-pointer hover:text-green-500"
          onclick={() => {
            const config = charConfig;
            if (!config) return;
            exportRegex(config.customscript);
          }}
        >
          <DownloadIcon />
        </button>
        <button
          class="font-medium cursor-pointer hover:text-green-500"
          onclick={async () => {
            const config = charConfig;
            if (!config) return;
            config.customscript = await importRegex(config.customscript);
          }}
        >
          <HardDriveUploadIcon />
        </button>
      </div>

      <span class="text-textcolor mt-4">
        {language.triggerScript}
        <Help key="triggerScript" />
      </span>
      <TriggerList
        bind:value={charConfig.triggerscript}
        lowLevelAble={charConfig.lowLevelAccess}
      />

      <OnboardingEditor />

      {#if charConfig.virtualscript || settings.showUnrecommended}
        <span class="text-textcolor mt-4">
          {language.charjs}
          <Help key="charjs" unrecommended />
        </span>
        <TextAreaInput
          margin="both"
          autocomplete="off"
          bind:value={charConfig.virtualscript}
        ></TextAreaInput>
      {/if}
    {/if}
  {:else if $CharConfigSubMenu === 6}
    {#if charConfig.license !== "CC BY-NC-SA 4.0" && charConfig.license !== "CC BY-SA 4.0"}
      <Button
        size="lg"
        onclick={async () => {
          if (await alertRisuServiceTOS()) {
            $ShowRealmFrameStore = "character";
          }
        }}
        className="mt-2"
      >
        {#if charConfig.realmId}
          {language.updateRealm}
        {:else}
          {language.shareCloud}
        {/if}
      </Button>
    {/if}

    {#if charConfig.license !== "CC BY-NC-SA 4.0" && charConfig.license !== "CC BY-SA 4.0" && charConfig.license !== "CC BY-ND 4.0" && charConfig.license !== "CC BY-NC-ND 4.0"}
      <Button
        size="sm"
        onclick={async () => {
          const res = await exportChar($selectedCharID);
        }}
        className="mt-2"
      >
        {language.exportCharacter}
      </Button>
    {/if}

    <Button
      onclick={async () => {
        const config = charConfig;
        if (!config) return;
        await removeChar($selectedCharID, config.name);
      }}
      className="mt-2"
      size="sm"
    >
      {charConfig.type === "group"
        ? language.removeGroup
        : language.removeCharacter}
    </Button>
  {:else if $CharConfigSubMenu === 5}
    {#if charConfig.type === "character"}
      {#if !$MobileGUI}
        <h2 class="mb-2 text-2xl font-bold mt-2">TTS</h2>
      {/if}
      <span class="text-textcolor">{language.provider}</span>
      <SelectInput
        className="mb-4 mt-2"
        bind:value={charConfig.ttsMode}
        onchange={(e) => {
          const config = charConfig;
          if (!config) return;
          if (config.type === "character") {
            config.ttsSpeech = "";
          }
        }}
      >
        <OptionInput value="">{language.disabled}</OptionInput>
        <OptionInput value="elevenlab">ElevenLabs</OptionInput>
        <OptionInput value="webspeech">Web Speech</OptionInput>
        <OptionInput value="VOICEVOX">VOICEVOX</OptionInput>
        <OptionInput value="openai">OpenAI</OptionInput>
        <OptionInput value="novelai">NovelAI</OptionInput>
        <OptionInput value="huggingface">Huggingface</OptionInput>
        <OptionInput value="vits">VITS</OptionInput>
        <OptionInput value="gptsovits">GPT-SoVITS</OptionInput>
        <OptionInput value="fishspeech">fish-speech</OptionInput>
      </SelectInput>

      {#if charConfig.ttsMode === "webspeech"}
        {#if !speechSynthesis}
          <span class="text-textcolor">
            Web Speech isn't supported in your browser or OS
          </span>
        {:else}
          <span class="text-textcolor">{language.Speech}</span>
          <SelectInput className="mb-4 mt-2" bind:value={charConfig.ttsSpeech}>
            <OptionInput value="">Auto</OptionInput>
            {#each getWebSpeechTTSVoices() as voice}
              <OptionInput value={voice}>{voice}</OptionInput>
            {/each}
          </SelectInput>
          {#if charConfig.ttsSpeech !== ""}
            <span class="text-red-400 text-sm">
              If you do not set it to Auto, it may not work properly when
              importing from another OS or browser.
            </span>
          {/if}
        {/if}
      {:else if charConfig.ttsMode === "elevenlab"}
        <span class="text-sm mb-2 text-textcolor2">
          Please set the ElevenLabs API key in "global Settings → Bot Settings →
          Others → ElevenLabs API key"
        </span>
        {#await getElevenTTSVoices() then voices}
          <span class="text-textcolor">{language.Speech}</span>
          <SelectInput className="mb-4 mt-2" bind:value={charConfig.ttsSpeech}>
            <OptionInput value="">Unset</OptionInput>
            {#each voices as voice}
              <OptionInput value={voice.voice_id}>{voice.name}</OptionInput>
            {/each}
          </SelectInput>
        {/await}
      {:else if charConfig.ttsMode === "VOICEVOX"}
        <span class="text-textcolor">Speaker</span>
        <SelectInput
          className="mb-4 mt-2"
          bind:value={charConfig.voicevoxConfig.speaker}
        >
          {#await getVOICEVOXVoices() then voices}
            {#each voices as voice}
              <OptionInput
                value={voice.list ?? ""}
                selected={charConfig.voicevoxConfig.speaker === voice.list}
              >
                {voice.name}
              </OptionInput>
            {/each}
          {/await}
        </SelectInput>
        {#if charConfig.voicevoxConfig.speaker}
          <span class="text=neutral-200">Style</span>
          <SelectInput className="mb-4 mt-2" bind:value={charConfig.ttsSpeech}>
            {#each JSON.parse(charConfig.voicevoxConfig.speaker) as styles}
              <OptionInput
                value={styles.id}
                selected={charConfig.ttsSpeech === styles.id}
              >
                {styles.name}
              </OptionInput>
            {/each}
          </SelectInput>
        {/if}
        <span class="text-textcolor">Speed scale</span>
        <NumberInput
          size={"sm"}
          marginBottom
          bind:value={charConfig.voicevoxConfig.SPEED_SCALE}
        />

        <span class="text-textcolor">Pitch scale</span>
        <NumberInput
          size={"sm"}
          marginBottom
          bind:value={charConfig.voicevoxConfig.PITCH_SCALE}
        />

        <span class="text-textcolor">Volume scale</span>
        <NumberInput
          size={"sm"}
          marginBottom
          bind:value={charConfig.voicevoxConfig.VOLUME_SCALE}
        />

        <span class="text-textcolor">Intonation scale</span>
        <NumberInput
          size={"sm"}
          marginBottom
          bind:value={charConfig.voicevoxConfig.INTONATION_SCALE}
        />
        <span class="text-sm mb-2 text-textcolor2">
          To use VOICEVOX, you need to run a colab and put the localtunnel URL
          in "Settings → Other Bots".
          https://colab.research.google.com/drive/1tyeXJSklNfjW-aZJAib1JfgOMFarAwze
        </span>
      {:else if charConfig.ttsMode === "novelai"}
        {#if charConfig.naittsConfig}
          {@const naittsConfig = charConfig.naittsConfig}
          <span class="text-textcolor">Custom Voice Seed</span>
          <Check bind:check={naittsConfig.customvoice} />
          {#if !naittsConfig.customvoice}
            <span class="text-textcolor">Voice</span>
            <SelectInput className="mb-4 mt-2" bind:value={naittsConfig.voice}>
              {#await getNovelAIVoices() then voices}
                {#each voices as voiceGroup}
                  <optgroup
                    label={voiceGroup.gender}
                    class="bg-darkbg appearance-none"
                  >
                    {#each voiceGroup.voices as voice}
                      <OptionInput
                        value={voice}
                        selected={naittsConfig.voice === voice}
                      >
                        {voice}
                      </OptionInput>
                    {/each}
                  </optgroup>
                {/each}
              {/await}
            </SelectInput>
          {:else}
            <span class="text-textcolor">Voice</span>
            <TextInput size={"sm"} bind:value={naittsConfig.voice} />
          {/if}
          <span class="text-textcolor">Version</span>
          <SelectInput className="mb-4 mt-2" bind:value={naittsConfig.version}>
            <OptionInput value="v1">v1</OptionInput>
            <OptionInput value="v2">v2</OptionInput>
          </SelectInput>
        {/if}
      {:else if charConfig.ttsMode === "openai"}
        {#if charConfig.oaiTTSConfig}
          {@const oaiTTSConfig = charConfig.oaiTTSConfig}
          <span class="text-textcolor">Voice</span>
          {#if !oaiTTSConfig.enabled}
            <SelectInput className="mb-4 mt-2" bind:value={charConfig.oaiVoice}>
              <OptionInput value="">Unset</OptionInput>
              {#each oaiVoices as voice}
                <OptionInput value={voice}>{voice}</OptionInput>
              {/each}
            </SelectInput>
          {:else}
            <TextInput
              className="mb-4 mt-2"
              bind:value={oaiTTSConfig.voice}
              placeholder={charConfig.oaiVoice || "alloy"}
            />
          {/if}

          <span class="text-textcolor">
            Advanced (OpenAI-compatible endpoint)
          </span>
          <Check bind:check={oaiTTSConfig.enabled} />

          {#if oaiTTSConfig.enabled}
            <span class="text-textcolor">Base URL</span>
            <TextInput
              className="mb-4 mt-2"
              bind:value={oaiTTSConfig.baseURL}
              placeholder="https://api.openai.com/v1"
            />

            <span class="text-textcolor">API Key (overrides global)</span>
            <TextInput
              className="mb-4 mt-2"
              hideText={settings.hideApiKey}
              bind:value={oaiTTSConfig.apiKey}
              placeholder="Leave empty to use global OpenAI API key"
            />

            <span class="text-textcolor">Model</span>
            <TextInput
              className="mb-4 mt-2"
              bind:value={oaiTTSConfig.model}
              placeholder="tts-1"
            />

            <span class="text-textcolor">Response Format</span>
            <SelectInput className="mb-4 mt-2" bind:value={oaiTTSConfig.format}>
              <OptionInput value="mp3">mp3</OptionInput>
              <OptionInput value="opus">opus</OptionInput>
              <OptionInput value="aac">aac</OptionInput>
              <OptionInput value="flac">flac</OptionInput>
              <OptionInput value="wav">wav</OptionInput>
              <OptionInput value="pcm">pcm</OptionInput>
            </SelectInput>
          {/if}
        {/if}
      {:else if charConfig.ttsMode === "huggingface"}
        <span class="text-textcolor">Model</span>
        <TextInput className="mb-4 mt-2" bind:value={charConfig.hfTTS.model} />

        <span class="text-textcolor">Language</span>
        <TextInput
          className="mb-4 mt-2"
          bind:value={charConfig.hfTTS.language}
          placeholder="en"
        />
      {:else if charConfig.ttsMode === "vits"}
        {#if charConfig.vits}
          <span class="text-textcolor">
            {charConfig.vits.name ?? "Unnamed VitsModel"}
          </span>
        {:else}
          <span class="text-textcolor">No Model</span>
        {/if}
        <Button
          onclick={async () => {
            const { registerOnnxModel } =
              await import("src/ts/process/models/transformers");
            const model = await registerOnnxModel();
            const config = charConfig;
            if (model && config && config.type === "character") {
              config.vits = model;
            }
          }}
        >
          {language.selectModel}
        </Button>
      {:else if charConfig.ttsMode === "gptsovits"}
        {#if charConfig.gptSoVitsConfig}
          {@const gptSoVitsConfig = charConfig.gptSoVitsConfig}
          <span class="text-textcolor">Volume</span>
          <SliderInput
            min={0.0}
            max={1.0}
            step={0.01}
            fixed={2}
            bind:value={gptSoVitsConfig.volume}
          />
          <span class="text-textcolor">URL</span>
          <TextInput className="mb-4 mt-2" bind:value={gptSoVitsConfig.url} />

          <span class="text-textcolor">Use Auto Path</span>
          <Check bind:check={gptSoVitsConfig.use_auto_path} />

          {#if !gptSoVitsConfig.use_auto_path}
            <span class="text-textcolor">
              Reference Audio Path (e.g.
              C:/Users/user/Downloads/GPT-SoVITS-v2-240821)
            </span>
            <TextInput
              className="mb-4 mt-2"
              bind:value={gptSoVitsConfig.ref_audio_path}
            />
          {/if}

          <span class="text-textcolor">Use Long Audio</span>
          <Check bind:check={gptSoVitsConfig.use_long_audio} />

          <span class="text-textcolor">
            Reference Audio Data (3~10s audio file)
          </span>
          <Button
            onclick={async () => {
              const audio = await selectSingleFile([
                "wav",
                "ogg",
                "aac",
                "mp3",
              ]);
              if (!audio) {
                return null;
              }
              const saveId = await saveAsset(audio.data);
              gptSoVitsConfig.ref_audio_data = {
                fileName: audio.name,
                assetId: saveId,
              };
            }}
            className="h-10"
          >
            {#if gptSoVitsConfig.ref_audio_data.assetId === "" || gptSoVitsConfig.ref_audio_data.assetId === undefined}
              {language.selectFile}
            {:else}
              {gptSoVitsConfig.ref_audio_data.fileName}
            {/if}
          </Button>
          <span class="text-textcolor">Text Language</span>
          <SelectInput
            className="mb-4 mt-2"
            bind:value={gptSoVitsConfig.text_lang}
          >
            <OptionInput value="auto">Multi-language Mixed</OptionInput>
            <OptionInput value="auto_yue">
              Multi-language Mixed (Cantonese)
            </OptionInput>
            <OptionInput value="en">English</OptionInput>
            <OptionInput value="zh">Chinese-English Mixed</OptionInput>
            <OptionInput value="ja">Japanese-English Mixed</OptionInput>
            <OptionInput value="yue">Cantonese-English Mixed</OptionInput>
            <OptionInput value="ko">Korean-English Mixed</OptionInput>
            <OptionInput value="all_zh">Chinese</OptionInput>
            <OptionInput value="all_ja">Japanese</OptionInput>
            <OptionInput value="all_yue">Cantonese</OptionInput>
            <OptionInput value="all_ko">Korean</OptionInput>
          </SelectInput>

          {#if !gptSoVitsConfig.use_long_audio}
            <span class="text-textcolor">Use Reference Audio Script</span>
            <Check bind:check={gptSoVitsConfig.use_prompt} />
          {/if}

          {#if gptSoVitsConfig.use_prompt && !gptSoVitsConfig.use_long_audio}
            <span class="text-textcolor">Reference Audio Script</span>
            <TextAreaInput
              className="mb-4 mt-2"
              bind:value={gptSoVitsConfig.prompt}
            />
          {/if}

          <span class="text-textcolor">Reference Audio Language</span>
          <SelectInput
            className="mb-4 mt-2"
            bind:value={gptSoVitsConfig.prompt_lang}
          >
            <OptionInput value="auto">Multi-language Mixed</OptionInput>
            <OptionInput value="auto_yue">
              Multi-language Mixed (Cantonese)
            </OptionInput>
            <OptionInput value="en">English</OptionInput>
            <OptionInput value="zh">Chinese-English Mixed</OptionInput>
            <OptionInput value="ja">Japanese-English Mixed</OptionInput>
            <OptionInput value="yue">Cantonese-English Mixed</OptionInput>
            <OptionInput value="ko">Korean-English Mixed</OptionInput>
            <OptionInput value="all_zh">Chinese</OptionInput>
            <OptionInput value="all_ja">Japanese</OptionInput>
            <OptionInput value="all_yue">Cantonese</OptionInput>
            <OptionInput value="all_ko">Korean</OptionInput>
          </SelectInput>
          <span class="text-textcolor">Top P</span>
          <SliderInput
            min={0.0}
            max={1.0}
            step={0.05}
            fixed={2}
            bind:value={gptSoVitsConfig.top_p}
          />

          <span class="text-textcolor">Temperature</span>
          <SliderInput
            min={0.0}
            max={1.0}
            step={0.05}
            fixed={2}
            bind:value={gptSoVitsConfig.temperature}
          />

          <span class="text-textcolor">Speed</span>
          <SliderInput
            min={0.6}
            max={1.65}
            step={0.05}
            fixed={2}
            bind:value={gptSoVitsConfig.speed}
          />

          <span class="text-textcolor">Top K</span>
          <SliderInput
            min={1}
            max={100}
            step={1}
            bind:value={gptSoVitsConfig.top_k}
          />

          <span class="text-textcolor">Text Split Method</span>
          <SelectInput
            className="mb-4 mt-2"
            bind:value={gptSoVitsConfig.text_split_method}
          >
            <OptionInput value="cut0">Cut 0 (No splitting)</OptionInput>
            <OptionInput value="cut1">
              Cut 1 (Split every 4 sentences)
            </OptionInput>
            <OptionInput value="cut2">
              Cut 2 (Split every 50 characters)
            </OptionInput>
            <OptionInput value="cut3">
              Cut 3 (Split by Chinese periods)
            </OptionInput>
            <OptionInput value="cut4">
              Cut 4 (Split by English periods)
            </OptionInput>
            <OptionInput value="cut5">
              Cut 5 (Split by various punctuation marks)
            </OptionInput>
          </SelectInput>
        {/if}
      {:else if charConfig.ttsMode === "fishspeech"}
        {#if charConfig.fishSpeechConfig}
          {@const fishSpeechConfig = charConfig.fishSpeechConfig}
          {#await getFishSpeechModels()}
            <span class="text-textcolor">Loading...</span>
          {:then}
            <span class="text-textcolor">Model</span>
            <SelectInput
              className="mb-4 mt-2"
              bind:value={fishSpeechConfig.model._id}
            >
              <OptionInput value="">Not selected</OptionInput>
              {#each fishSpeechModels as model}
                <OptionInput value={model._id}>
                  <div class="flex items-center">
                    <span>{model.title}</span>
                    <span class="text-sm text-textcolor2">
                      {model.description}
                    </span>
                  </div>
                </OptionInput>
              {/each}
            </SelectInput>
          {:catch}
            <span class="text-textcolor">
              An error occurred while fetching the models.
            </span>
          {/await}

          <span class="text-textcolor">Chunk Length</span>
          <NumberInput
            className="mb-4 mt-2"
            bind:value={fishSpeechConfig.chunk_length}
          />

          <span class="mt-2 text-textcolor">Normalize</span>
          <Check
            className="mb-4 mt-2"
            bind:check={fishSpeechConfig.normalize}
          />
        {/if}
      {/if}
      {#if charConfig.ttsMode}
        <div class="flex items-center mt-2">
          <Check
            bind:check={charConfig.ttsReadOnlyQuoted}
            name={language.ttsReadOnlyQuoted}
          />
        </div>
      {/if}
    {/if}
  {:else if $CharConfigSubMenu === 2}
    {#if !$MobileGUI}
      <h2 class="mb-2 text-2xl font-bold mt-2">{language.advancedSettings}</h2>
    {/if}
    {#if charConfig.type !== "group"}
      <span class="text-textcolor mt-2">Bias <Help key="bias" /></span>
      <div
        class="rs-charconfig-card w-full max-w-full border border-selected rounded-md p-2 mb-2"
      >
        <table class="w-full max-w-full tabler mt-2">
          <tbody>
            <tr>
              <th class="font-medium w-1/2">Bias</th>
              <th class="font-medium w-1/3">{language.value}</th>
              <th>
                <button
                  class="font-medium cursor-pointer hover:text-green-500"
                  onclick={() => {
                    const config = charConfig;
                    if (!config) return;
                    if (config.type === "character") {
                      config.bias.push(["", 0]);
                    }
                  }}
                >
                  <PlusIcon />
                </button>
              </th>
            </tr>
            {#if charConfig.bias.length === 0}
              <tr>
                <td colspan="3">{language.noBias}</td>
              </tr>
            {/if}
            {#each charConfig.bias as bias, i}
              <tr class="align-middle text-center">
                <td class="font-medium truncate w-1/2">
                  <TextInput
                    fullh
                    fullwidth
                    bind:value={charConfig.bias[i][0]}
                    placeholder="string"
                  />
                </td>
                <td class="font-medium truncate w-1/3">
                  <NumberInput
                    fullh
                    fullwidth
                    bind:value={charConfig.bias[i][1]}
                    max={100}
                    min={-100}
                  />
                </td>
                <td>
                  <button
                    class="font-medium flex justify-center items-center w-full h-full cursor-pointer hover:text-green-500"
                    onclick={() => {
                      const config = charConfig;
                      if (!config) return;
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
        {language.exampleMessage}
        <Help key="exampleMessage" />
      </span>
      <TextAreaInput
        highlight
        margin="both"
        autocomplete="off"
        bind:value={charConfig.exampleMessage}
      ></TextAreaInput>

      <span class="text-textcolor">
        {language.creatorNotes}
        <Help key="creatorQuotes" />
      </span>
      <MultiLangInput
        bind:value={charConfig.creatorNotes}
        className="my-2"
        onInput={() => {
          const config = charConfig;
          if (!config) return;
          config.removedQuotes = false;
        }}
      ></MultiLangInput>

      <span class="text-textcolor">
        {language.systemPrompt}
        <Help key="systemPrompt" />
      </span>
      <TextAreaInput
        highlight
        margin="both"
        autocomplete="off"
        bind:value={charConfig.systemPrompt}
      ></TextAreaInput>

      <span class="text-textcolor">
        {language.replaceGlobalNote}
        <Help key="replaceGlobalNote" />
      </span>
      <TextAreaInput
        highlight
        margin="both"
        autocomplete="off"
        bind:value={charConfig.replaceGlobalNote}
      ></TextAreaInput>

      <span class="text-textcolor mt-2">
        {language.additionalText}
        <Help key="additionalText" />
      </span>
      <TextAreaInput
        highlight
        margin="both"
        autocomplete="off"
        bind:value={charConfig.additionalText}
      ></TextAreaInput>

      {#if settings.showUnrecommended || charConfig.personality.length > 3}
        <span class="text-textcolor">
          {language.personality}
          <Help key="personality" unrecommended />
        </span>
        <TextAreaInput
          highlight
          margin="both"
          autocomplete="off"
          bind:value={charConfig.personality}
        ></TextAreaInput>
      {/if}
      {#if settings.showUnrecommended || charConfig.scenario.length > 3}
        <span class="text-textcolor">
          {language.scenario}
          <Help key="scenario" unrecommended />
        </span>
        <TextAreaInput
          highlight
          margin="both"
          autocomplete="off"
          bind:value={charConfig.scenario}
        ></TextAreaInput>
      {/if}

      <span class="text-textcolor mt-2">
        {language.defaultVariables}
        <Help key="defaultVariables" />
      </span>
      <TextAreaInput
        margin="both"
        autocomplete="off"
        bind:value={charConfig.defaultVariables}
      ></TextAreaInput>

      <span class="text-textcolor mt-2">
        {language.translatorNote}
        <Help key="translatorNote" />
      </span>
      <TextAreaInput
        margin="both"
        autocomplete="off"
        bind:value={charConfig.translatorNote}
      ></TextAreaInput>

      <span class="text-textcolor mt-2">
        {language.customPromptTemplateToggle}
        <Help key="customPromptTemplateToggle" />
      </span>
      <TextAreaInput
        margin="both"
        autocomplete="off"
        bind:value={charConfig.customModuleToggle}
      ></TextAreaInput>

      <span class="text-textcolor">{language.creator}</span>
      <TextInput
        size="sm"
        autocomplete="off"
        bind:value={charConfig.additionalData.creator}
      />

      <span class="text-textcolor">{language.CharVersion}</span>
      <TextInput
        size="sm"
        bind:value={charConfig.additionalData.character_version}
      />

      <span class="text-textcolor">
        {language.nickname}
        <Help key="nickname" />
      </span>
      <TextInput size="sm" bind:value={charConfig.nickname} />

      <span class="text-textcolor">{language.depthPrompt}</span>
      <div class="flex justify-center items-center">
        <NumberInput
          size="sm"
          bind:value={charConfig.depth_prompt.depth}
          className="w-12"
        />
        <TextInput
          size="sm"
          bind:value={charConfig.depth_prompt.prompt}
          className="flex-1"
        />
      </div>

      <span class="text-textcolor mt-2">{language.altGreet}</span>
      <div
        class="rs-charconfig-card w-full max-w-full border border-selected rounded-md p-2"
      >
        <table class="contain w-full max-w-full tabler mt-2">
          <tbody>
            <tr>
              <th class="font-medium">{language.value}</th>
              <th class="font-medium cursor-pointer w-8">
                <button
                  class="hover:text-green-500"
                  onclick={() => {
                    const config = charConfig;
                    if (!config) return;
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
            {#if charConfig.alternateGreetings.length === 0}
              <tr>
                <td colspan="3">{language.noData}</td>
              </tr>
            {/if}
            {#each charConfig.alternateGreetings as bias, i}
              <tr>
                <td class="font-medium truncate">
                  <TextAreaInput
                    highlight
                    bind:value={charConfig.alternateGreetings[i]}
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
                      disabled={i ===
                        (charConfig.alternateGreetings?.length ?? 0) - 1}
                    >
                      <ArrowDown size={16} />
                    </button>
                    <button
                      class="hover:text-red-500 p-1"
                      onclick={() => {
                        const config = charConfig;
                        if (!config) return;
                        if (config.type === "character") {
                          if (activeSelection.chatId)
                            void updateActiveChat({ fmIndex: -1 });
                          const alternateGreetings = [
                            ...(config.alternateGreetings ?? []),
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
          bind:check={charConfig.lowLevelAccess}
          name={language.lowLevelAccess}
        />
        <span>
          <Help key="lowLevelAccess" name={language.lowLevelAccess} />
        </span>
      </div>

      <div class="flex items-center mt-4">
        <Check
          bind:check={charConfig.hideChatIcon}
          name={language.hideChatIcon}
        />
      </div>

      <div class="flex items-center mt-4">
        <Check bind:check={charConfig.utilityBot} name={language.utilityBot} />
        <span> <Help key="utilityBot" name={language.utilityBot} /></span>
      </div>

      <div class="flex items-center mt-4">
        <Check
          bind:check={charConfig.escapeOutput}
          name={language.escapeOutput}
        />
      </div>

      {#if settings.supaModelType !== "none" && settings.hypav2}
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
          {language.hypaMemoryV2Modal}
        </Button>
      {:else if settings.hypaV3}
        <Button
          onclick={() => {
            $hypaV3ModalOpen = true;
          }}
          className="mt-4"
        >
          {language.hypaMemoryV3Modal}
        </Button>
      {:else if (activeChat?.supaMemoryData && activeChat.supaMemoryData.length > 4) || charConfig.supaMemory}
        <span class="text-textcolor mt-4">{language.SuperMemory}</span>
        <TextAreaInput
          margin="both"
          autocomplete="off"
          value={activeChat?.supaMemoryData ?? ""}
          onchange={handleSupaMemoryChange}
        ></TextAreaInput>
      {/if}

      <Button onclick={applyModule} className="mt-4">
        {language.applyModule}
      </Button>

      <Button
        onclick={async () => {
          const char = charConfig;
          if (!char || char.type === "group") {
            return;
          }
          const m = convertCharacterToModule(toLegacyCharacter(char));
          const sql = await getSqlStorage();
          await batchStorageNotifications(async () => {
            const created = await sql.module.create(
              m.name || "Untitled Module",
            );
            const { id: _ignoredId, ...patch } = m;
            await created.update(patch);
            const currentOrder = (await sql.setting.get("moduleOrder")) ?? [];
            if (!currentOrder.includes(created.id)) {
              await sql.setting.set("moduleOrder", [
                ...currentOrder,
                created.id,
              ]);
            }
          });
          alertNormal(language.successfullyConverted);
        }}
        className="mt-4"
      >
        {language.convertToModule}
      </Button>
    {:else}
      {#if (activeChat?.supaMemoryData && activeChat.supaMemoryData.length > 4) || charConfig.supaMemory}
        <span class="text-textcolor mt-4">{language.SuperMemory}</span>
        <TextAreaInput
          margin="both"
          autocomplete="off"
          value={activeChat?.supaMemoryData ?? ""}
          onchange={handleSupaMemoryChange}
        ></TextAreaInput>
      {/if}

      <div class="flex items-center mt-4">
        <Check
          bind:check={charConfig.lowLevelAccess}
          name={language.lowLevelAccess}
        />
        <span>
          <Help key="lowLevelAccess" name={language.lowLevelAccess} />
        </span>
      </div>
    {/if}
  {/if}
{/if}

<style>
  .tabler {
    table-layout: fixed;
  }

  .tabler td {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .char-grid {
    display: grid;
    grid-template-columns: auto 1fr auto;
  }
</style>
