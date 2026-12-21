import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { ExactChatUpdate } from "@risuai/protocol/domain/chat.ts";
import {
  CHARACTER_KEYS,
  type CharacterFields,
  type CharacterUpdate,
} from "@risuai/protocol/domain/character.ts";
import {
  GROUP_CHAT_KEYS,
  type GroupChatFields,
  type GroupChatUpdate,
} from "@risuai/protocol/domain/groupChat.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { updateInlayScreen } from "src/ts/process/files/inlayScreen";
import { z } from "zod";

/** Localized GPT-SoVITS text language option. */
/** GPT-SoVITS 텍스트 언어 옵션입니다. */
type GptSoVitsTextLang = NonNullable<
  NonNullable<CharacterFields["gptSoVitsConfig"]>["text_lang"]
>;
/** Localized GPT-SoVITS text split method option. */
/** GPT-SoVITS 텍스트 분할 방식 옵션입니다. */
type GptSoVitsTextSplitMethod = NonNullable<
  NonNullable<CharacterFields["gptSoVitsConfig"]>["text_split_method"]
>;
/** OpenAI-compatible TTS response format option. */
/** OpenAI 호환 TTS 응답 형식 옵션입니다. */
type OaiTtsFormat = NonNullable<
  NonNullable<CharacterFields["oaiTTSConfig"]>["format"]
>;
/** View screen values shared by characters and groups. */
/** 캐릭터와 그룹이 공유하는 화면 표시 값입니다. */
export type CharacterConfigViewScreen =
  | CharacterFields["viewScreen"]
  | GroupChatFields["viewScreen"];

/** Required concrete character configuration fields consumed by the editor. */
/** 편집기가 사용하는 필수 구체 캐릭터 설정 필드입니다. */
export type CharacterConfigOverrides = {
  image: string;
  viewScreen: CharacterConfigViewScreen;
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

/** Editable character/group configuration state used by the sidebar editor. */
/** 사이드바 편집기가 사용하는 편집 가능한 캐릭터/그룹 설정 상태입니다. */
export type CharacterConfigData = Omit<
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

/** Raw persisted character/group config before defaults are applied. */
/** 기본값을 적용하기 전의 원시 영속 캐릭터/그룹 설정입니다. */
export type RawCharacterConfig = Omit<
  CharacterFields,
  "type" | "viewScreen"
> & {
  type: "character" | "group";
  viewScreen: CharacterConfigViewScreen;
  characters?: string[];
  characterTalks?: number[];
  characterActive?: boolean[];
  orderByOrder?: boolean;
};

/** Fish Speech model metadata returned by its list endpoint. */
/** Fish Speech 목록 엔드포인트가 반환하는 모델 메타데이터입니다. */
export interface FishSpeechModel {
  _id: string;
  title: string;
  description: string;
}

const [FIRST_CHARACTER_KEY, ...REST_CHARACTER_KEYS] = CHARACTER_KEYS;
const [FIRST_GROUP_KEY, ...REST_GROUP_KEYS] = GROUP_CHAT_KEYS;

const fishSpeechResponseSchema = z.object({
  items: z
    .array(
      z.object({
        _id: z.string().nullable().optional(),
        title: z.string().nullable().optional(),
        description: z.string().nullable().optional(),
      }),
    )
    .optional(),
});

/**
 * Updates fields on the active character.
 * 활성 캐릭터의 필드를 갱신합니다.
 *
 * @param patch - Character update patch. 캐릭터 갱신 패치입니다.
 */
export async function updateActiveCharacter(
  patch: CharacterUpdate,
): Promise<void> {
  const chaId = activeSelection.chaId;
  if (!chaId) return;
  const sql = await getSqlStorage();
  await sql.character.update(chaId, patch);
}

/**
 * Updates fields on the active group chat.
 * 활성 그룹 채팅의 필드를 갱신합니다.
 *
 * @param patch - Group chat update patch. 그룹 채팅 갱신 패치입니다.
 */
export async function updateActiveGroup(
  patch: GroupChatUpdate,
): Promise<void> {
  const chaId = activeSelection.chaId;
  if (!chaId) return;
  const sql = await getSqlStorage();
  await sql.group.update(chaId, patch);
}

/**
 * Updates fields on the active chat.
 * 활성 채팅의 필드를 갱신합니다.
 *
 * @param patch - Chat update patch. 채팅 갱신 패치입니다.
 */
export async function updateActiveChat<T extends ExactChatUpdate<T>>(
  patch: T,
): Promise<void> {
  const chatId = activeSelection.chatId;
  if (!chatId) return;
  const sql = await getSqlStorage();
  await sql.chat.update(chatId, patch);
}

/**
 * Returns a string value or its fallback.
 * 문자열 값 또는 대체값을 반환합니다.
 *
 * @param value - Optional value. 선택적 값입니다.
 * @param fallback - Fallback string. 대체 문자열입니다.
 * @returns Resolved string. 결정된 문자열입니다.
 */
function textOr(value: string | null | undefined, fallback: string): string {
  return value ?? fallback;
}

/**
 * Returns a numeric value or its fallback.
 * 숫자 값 또는 대체값을 반환합니다.
 *
 * @param value - Optional value. 선택적 값입니다.
 * @param fallback - Fallback number. 대체 숫자입니다.
 * @returns Resolved number. 결정된 숫자입니다.
 */
function numberOr(value: number | null | undefined, fallback: number): number {
  return value ?? fallback;
}

/**
 * Normalizes optional new-generation fields with defaults.
 * 선택적 이미지 생성 필드를 기본값으로 정규화합니다.
 *
 * @param raw - Raw character config. 원시 캐릭터 설정입니다.
 * @returns Normalized new-generation data. 정규화된 이미지 생성 데이터입니다.
 */
function normalizeNewGenData(raw: RawCharacterConfig) {
  const data = raw.newGenData;
  return {
    prompt: textOr(data?.prompt, ""),
    negative: textOr(data?.negative, ""),
    instructions: textOr(data?.instructions, ""),
    emotionInstructions: textOr(data?.emotionInstructions, ""),
  };
}

/**
 * Normalizes additional metadata fields with defaults.
 * 추가 메타데이터 필드를 기본값으로 정규화합니다.
 *
 * @param raw - Raw character config. 원시 캐릭터 설정입니다.
 * @returns Normalized additional data. 정규화된 추가 데이터입니다.
 */
function normalizeAdditionalData(raw: RawCharacterConfig) {
  const data = raw.additionalData;
  return {
    ...(data ?? {}),
    creator: textOr(data?.creator, ""),
    character_version: textOr(data?.character_version, ""),
  };
}

/**
 * Normalizes VOICEVOX settings with defaults.
 * VOICEVOX 설정을 기본값으로 정규화합니다.
 *
 * @param raw - Raw character config. 원시 캐릭터 설정입니다.
 * @returns Normalized VOICEVOX config. 정규화된 VOICEVOX 설정입니다.
 */
function normalizeVoicevoxConfig(raw: RawCharacterConfig) {
  const voicevox = raw.voicevoxConfig;
  return {
    speaker: textOr(voicevox?.speaker, ""),
    SPEED_SCALE: numberOr(voicevox?.SPEED_SCALE, 1),
    PITCH_SCALE: numberOr(voicevox?.PITCH_SCALE, 0),
    INTONATION_SCALE: numberOr(voicevox?.INTONATION_SCALE, 0),
    VOLUME_SCALE: numberOr(voicevox?.VOLUME_SCALE, 1),
  };
}

/**
 * Normalizes NovelAI TTS settings when present.
 * NovelAI TTS 설정이 있으면 정규화합니다.
 *
 * @param raw - Raw character config. 원시 캐릭터 설정입니다.
 * @returns Normalized NovelAI config or undefined. 정규화된 설정 또는 undefined입니다.
 */
function normalizeNaittsConfig(raw: RawCharacterConfig) {
  const naitts = raw.naittsConfig;
  if (!naitts) return undefined;
  return {
    customvoice: naitts.customvoice ?? false,
    voice: textOr(naitts.voice, "Aini"),
    version: textOr(naitts.version, "v2"),
  };
}

/**
 * Normalizes GPT-SoVITS settings when present.
 * GPT-SoVITS 설정이 있으면 정규화합니다.
 *
 * @param raw - Raw character config. 원시 캐릭터 설정입니다.
 * @returns Normalized GPT-SoVITS config or undefined. 정규화된 설정 또는 undefined입니다.
 */
function normalizeGptSoVitsConfig(raw: RawCharacterConfig) {
  const gptSoVits = raw.gptSoVitsConfig;
  if (!gptSoVits) return undefined;
  const audio = gptSoVits.ref_audio_data;
  return {
    url: textOr(gptSoVits.url, ""),
    use_auto_path: gptSoVits.use_auto_path ?? false,
    ref_audio_path: textOr(gptSoVits.ref_audio_path, ""),
    use_long_audio: gptSoVits.use_long_audio ?? false,
    ref_audio_data: {
      fileName: textOr(audio?.fileName, ""),
      assetId: textOr(audio?.assetId, ""),
    },
    volume: numberOr(gptSoVits.volume, 1.0),
    text_lang: gptSoVits.text_lang ?? "auto",
    text: textOr(gptSoVits.text, "en"),
    use_prompt: gptSoVits.use_prompt ?? false,
    prompt: textOr(gptSoVits.prompt, ""),
    prompt_lang: gptSoVits.prompt_lang ?? "en",
    top_p: numberOr(gptSoVits.top_p, 1),
    temperature: numberOr(gptSoVits.temperature, 0.7),
    speed: numberOr(gptSoVits.speed, 1),
    top_k: numberOr(gptSoVits.top_k, 5),
    text_split_method: gptSoVits.text_split_method ?? "cut0",
  };
}

/**
 * Normalizes Fish Speech settings when present.
 * Fish Speech 설정이 있으면 정규화합니다.
 *
 * @param raw - Raw character config. 원시 캐릭터 설정입니다.
 * @returns Normalized Fish Speech config or undefined. 정규화된 설정 또는 undefined입니다.
 */
function normalizeFishSpeechConfig(raw: RawCharacterConfig) {
  const fishSpeech = raw.fishSpeechConfig;
  if (!fishSpeech) return undefined;
  const model = fishSpeech.model;
  return {
    model: {
      _id: textOr(model?._id, ""),
      title: textOr(model?.title, ""),
      description: textOr(model?.description, ""),
    },
    chunk_length: fishSpeech.chunk_length,
    normalize: fishSpeech.normalize,
  };
}

/**
 * Normalizes OpenAI-compatible TTS settings when present.
 * OpenAI 호환 TTS 설정이 있으면 정규화합니다.
 *
 * @param raw - Raw character config. 원시 캐릭터 설정입니다.
 * @returns Normalized OpenAI TTS config or undefined. 정규화된 설정 또는 undefined입니다.
 */
function normalizeOaiTTSConfig(raw: RawCharacterConfig) {
  const oaiTTS = raw.oaiTTSConfig;
  if (!oaiTTS) return undefined;
  return {
    enabled: oaiTTS.enabled ?? false,
    baseURL: textOr(oaiTTS.baseURL, ""),
    apiKey: textOr(oaiTTS.apiKey, ""),
    model: textOr(oaiTTS.model, ""),
    voice: textOr(oaiTTS.voice, ""),
    format: oaiTTS.format ?? "mp3",
  };
}

/**
 * Normalizes prompt depth settings with defaults.
 * 프롬프트 깊이 설정을 기본값으로 정규화합니다.
 *
 * @param raw - Raw character config. 원시 캐릭터 설정입니다.
 * @returns Normalized depth prompt config. 정규화된 깊이 프롬프트 설정입니다.
 */
function normalizeDepthPrompt(raw: RawCharacterConfig) {
  return {
    depth: numberOr(raw.depth_prompt?.depth, 0),
    prompt: textOr(raw.depth_prompt?.prompt, ""),
  };
}

/**
 * Normalizes Hugging Face TTS settings with defaults.
 * Hugging Face TTS 설정을 기본값으로 정규화합니다.
 *
 * @param raw - Raw character config. 원시 캐릭터 설정입니다.
 * @returns Normalized Hugging Face TTS config. 정규화된 Hugging Face TTS 설정입니다.
 */
function normalizeHfTts(raw: RawCharacterConfig) {
  return {
    model: textOr(raw.hfTTS?.model, ""),
    language: textOr(raw.hfTTS?.language, "en"),
  };
}

/**
 * Applies editor defaults to raw persisted character/group config.
 * 편집기 기본값을 원시 영속 캐릭터/그룹 설정에 적용합니다.
 *
 * @param raw - Raw persisted config. 원시 영속 설정입니다.
 * @returns Complete editable config. 완전한 편집 가능 설정입니다.
 */
export function normalizeCharacterConfig(
  raw: RawCharacterConfig,
): CharacterConfigData {
  return {
    ...raw,
    image: textOr(raw.image, ""),
    newGenData: normalizeNewGenData(raw),
    additionalData: normalizeAdditionalData(raw),
    ttsMode: textOr(raw.ttsMode, ""),
    ttsSpeech: textOr(raw.ttsSpeech, ""),
    voicevoxConfig: normalizeVoicevoxConfig(raw),
    naittsConfig: normalizeNaittsConfig(raw),
    gptSoVitsConfig: normalizeGptSoVitsConfig(raw),
    fishSpeechConfig: normalizeFishSpeechConfig(raw),
    oaiVoice: textOr(raw.oaiVoice, ""),
    oaiTTSConfig: normalizeOaiTTSConfig(raw),
    backgroundHTML: textOr(raw.backgroundHTML, ""),
    virtualscript: textOr(raw.virtualscript, ""),
    depth_prompt: normalizeDepthPrompt(raw),
    hfTTS: normalizeHfTts(raw),
    defaultVariables: textOr(raw.defaultVariables, ""),
    translatorNote: textOr(raw.translatorNote, ""),
    customModuleToggle: textOr(raw.customModuleToggle, ""),
    nickname: textOr(raw.nickname, ""),
  };
}

/**
 * Converts a typed character row into raw editor config.
 * 타입이 지정된 캐릭터 행을 원시 편집기 설정으로 변환합니다.
 *
 * @param characterFields - Character storage fields. 캐릭터 저장소 필드입니다.
 * @returns Raw character config. 원시 캐릭터 설정입니다.
 */
function toRawCharacterConfig(
  characterFields: CharacterFields,
): RawCharacterConfig {
  return { ...characterFields, type: "character" };
}

/**
 * Converts group storage fields into the raw character/group config shape.
 * 그룹 저장소 필드를 원시 캐릭터/그룹 설정 형태로 변환합니다.
 *
 * @param group - Group storage fields. 그룹 저장소 필드입니다.
 * @returns Raw config containing group values and character defaults. 그룹 값과 캐릭터 기본값을 담은 원시 설정입니다.
 */
function toRawGroupConfig(group: GroupChatFields): RawCharacterConfig {
  return {
    type: "group",
    chaId: group.chaId,
    name: group.name,
    image: group.image ?? "",
    firstMessage: group.firstMessage,
    desc: "",
    notes: "",
    viewScreen: group.viewScreen,
    bias: [],
    emotionImages: group.emotionImages,
    globalLore: group.globalLore,
    sdData: [],
    customscript: group.customscript,
    triggerscript: [],
    utilityBot: false,
    exampleMessage: "",
    removedQuotes: group.removedQuotes,
    creatorNotes: group.creatorNotes ?? "",
    systemPrompt: "",
    postHistoryInstructions: "",
    alternateGreetings: group.alternateGreetings ?? [],
    tags: [],
    creator: "",
    characterVersion: "",
    personality: "",
    scenario: "",
    firstMsgIndex: group.firstMsgIndex ?? -1,
    loreSettings: group.loreSettings,
    replaceGlobalNote: "",
    additionalText: "",
    supaMemory: group.supaMemory,
    ttsMode: group.ttsMode,
    backgroundHTML: group.backgroundHTML,
    virtualscript: group.virtualscript,
    lorePlus: group.lorePlus,
    trashTime: group.trashTime,
    nickname: group.nickname,
    defaultVariables: group.defaultVariables,
    lowLevelAccess: group.lowLevelAccess,
    hideChatIcon: group.hideChatIcon,
    lastInteraction: group.lastInteraction,
    characters: group.characters,
    characterTalks: group.characterTalks,
    characterActive: group.characterActive,
    orderByOrder: group.orderByOrder,
  };
}

/**
 * Reads and normalizes the active character or group configuration.
 * 활성 캐릭터 또는 그룹 설정을 읽고 정규화합니다.
 *
 * @param sql - SQL storage instance. SQL 저장소 인스턴스입니다.
 * @param chaId - Character or group id. 캐릭터 또는 그룹 ID입니다.
 * @returns Normalized config, or null when unreadable. 정규화된 설정 또는 읽을 수 없으면 null입니다.
 */
export async function readCharacterConfigData(
  sql: ISqlStorage,
  chaId: string,
): Promise<CharacterConfigData | null> {
  try {
    const fields = await sql.character.read(
      chaId,
      FIRST_CHARACTER_KEY,
      ...REST_CHARACTER_KEYS,
    );
    return normalizeCharacterConfig(toRawCharacterConfig(fields));
  } catch {
    // Non-character rows are stored and projected through the group domain.
    try {
      const group = await sql.group.read(
        chaId,
        FIRST_GROUP_KEY,
        ...REST_GROUP_KEYS,
      );
      return normalizeCharacterConfig(toRawGroupConfig(group));
    } catch {
      return null;
    }
  }
}

/**
 * Checks deep JSON equality for config field values.
 * 설정 필드 값의 깊은 JSON 동등성을 비교합니다.
 *
 * @param previous - Previous field value. 이전 필드 값입니다.
 * @param current - Current field value. 현재 필드 값입니다.
 * @returns True when serialized values differ. 직렬화 값이 다르면 true입니다.
 */
function different(previous: unknown, current: unknown): boolean {
  return JSON.stringify(previous) !== JSON.stringify(current);
}

/**
 * Narrows an editor view value to the character-compatible union.
 * 편집기 화면 표시 값을 캐릭터 호환 유니온으로 좁힙니다.
 *
 * @param value - Editor view screen value. 편집기 화면 표시 값입니다.
 * @returns Character-compatible view screen. 캐릭터 호환 화면 표시 값입니다.
 */
function toCharacterViewScreen(
  value: CharacterConfigViewScreen,
): CharacterFields["viewScreen"] {
  if (value === "emotion" || value === "imggen") return value;
  return "none";
}

/**
 * Narrows an editor view value to the group-compatible union.
 * 편집기 화면 표시 값을 그룹 호환 유니온으로 좁힙니다.
 *
 * @param value - Editor view screen value. 편집기 화면 표시 값입니다.
 * @returns Group-compatible view screen. 그룹 호환 화면 표시 값입니다.
 */
function toGroupViewScreen(
  value: CharacterConfigViewScreen,
): GroupChatFields["viewScreen"] {
  if (
    value === "single" ||
    value === "multiple" ||
    value === "emp" ||
    value === "none"
  ) {
    return value;
  }
  return "none";
}

/**
 * Diffs core character text and identity fields into a patch.
 * 핵심 캐릭터 텍스트와 식별 필드 차이를 패치에 기록합니다.
 *
 * @param patch - Patch accumulator. 패치 누적 객체입니다.
 * @param previous - Previous config. 이전 설정입니다.
 * @param current - Current config. 현재 설정입니다.
 */
function diffCharacterCore(
  patch: CharacterUpdate,
  previous: CharacterConfigData,
  current: CharacterConfigData,
): void {
  if (different(previous.name, current.name)) patch.name = current.name;
  if (different(previous.image, current.image)) patch.image = current.image;
  if (different(previous.firstMessage, current.firstMessage)) {
    patch.firstMessage = current.firstMessage;
  }
  if (different(previous.desc, current.desc)) patch.desc = current.desc;
  if (different(previous.notes, current.notes)) patch.notes = current.notes;
  if (different(previous.viewScreen, current.viewScreen)) {
    patch.viewScreen = toCharacterViewScreen(current.viewScreen);
  }
  if (different(previous.newGenData, current.newGenData)) {
    patch.newGenData = current.newGenData;
  }
  if (different(previous.license, current.license)) {
    patch.license = current.license;
  }
}

/**
 * Diffs general character metadata and toggle fields into a patch.
 * 일반 캐릭터 메타데이터와 토글 필드 차이를 패치에 기록합니다.
 *
 * @param patch - Patch accumulator. 패치 누적 객체입니다.
 * @param previous - Previous config. 이전 설정입니다.
 * @param current - Current config. 현재 설정입니다.
 */
function diffCharacterMeta(
  patch: CharacterUpdate,
  previous: CharacterConfigData,
  current: CharacterConfigData,
): void {
  if (different(previous.realmId, current.realmId)) {
    patch.realmId = current.realmId;
  }
  if (different(previous.largePortrait, current.largePortrait)) {
    patch.largePortrait = current.largePortrait;
  }
  if (different(previous.inlayViewScreen, current.inlayViewScreen)) {
    patch.inlayViewScreen = current.inlayViewScreen;
  }
  if (different(previous.removedQuotes, current.removedQuotes)) {
    patch.removedQuotes = current.removedQuotes;
  }
  if (different(previous.supaMemory, current.supaMemory)) {
    patch.supaMemory = current.supaMemory;
  }
  if (different(previous.exampleMessage, current.exampleMessage)) {
    patch.exampleMessage = current.exampleMessage;
  }
  if (different(previous.creatorNotes, current.creatorNotes)) {
    patch.creatorNotes = current.creatorNotes;
  }
  if (different(previous.systemPrompt, current.systemPrompt)) {
    patch.systemPrompt = current.systemPrompt;
  }
}

/**
 * Diffs advanced text fields into a patch.
 * 고급 텍스트 필드 차이를 패치에 기록합니다.
 *
 * @param patch - Patch accumulator. 패치 누적 객체입니다.
 * @param previous - Previous config. 이전 설정입니다.
 * @param current - Current config. 현재 설정입니다.
 */
function diffCharacterText(
  patch: CharacterUpdate,
  previous: CharacterConfigData,
  current: CharacterConfigData,
): void {
  if (different(previous.replaceGlobalNote, current.replaceGlobalNote)) {
    patch.replaceGlobalNote = current.replaceGlobalNote;
  }
  if (different(previous.additionalText, current.additionalText)) {
    patch.additionalText = current.additionalText;
  }
  if (different(previous.personality, current.personality)) {
    patch.personality = current.personality;
  }
  if (different(previous.scenario, current.scenario)) {
    patch.scenario = current.scenario;
  }
  if (different(previous.defaultVariables, current.defaultVariables)) {
    patch.defaultVariables = current.defaultVariables;
  }
  if (different(previous.translatorNote, current.translatorNote)) {
    patch.translatorNote = current.translatorNote;
  }
  if (different(previous.customModuleToggle, current.customModuleToggle)) {
    patch.customModuleToggle = current.customModuleToggle;
  }
  if (different(previous.nickname, current.nickname)) {
    patch.nickname = current.nickname;
  }
}

/**
 * Diffs script, array, and structured character fields into a patch.
 * 스크립트, 배열, 구조화 캐릭터 필드 차이를 패치에 기록합니다.
 *
 * @param patch - Patch accumulator. 패치 누적 객체입니다.
 * @param previous - Previous config. 이전 설정입니다.
 * @param current - Current config. 현재 설정입니다.
 */
function diffCharacterStructured(
  patch: CharacterUpdate,
  previous: CharacterConfigData,
  current: CharacterConfigData,
): void {
  if (different(previous.backgroundHTML, current.backgroundHTML)) {
    patch.backgroundHTML = current.backgroundHTML;
  }
  if (different(previous.virtualscript, current.virtualscript)) {
    patch.virtualscript = current.virtualscript;
  }
  if (different(previous.alternateGreetings, current.alternateGreetings)) {
    patch.alternateGreetings = current.alternateGreetings;
  }
  if (different(previous.customscript, current.customscript)) {
    patch.customscript = current.customscript;
  }
  if (different(previous.triggerscript, current.triggerscript)) {
    patch.triggerscript = current.triggerscript;
  }
  if (different(previous.bias, current.bias)) patch.bias = current.bias;
  if (different(previous.emotionImages, current.emotionImages)) {
    patch.emotionImages = current.emotionImages;
  }
  if (different(previous.ccAssets, current.ccAssets)) {
    patch.ccAssets = current.ccAssets;
  }
}

/**
 * Diffs character assets and TTS mode fields into a patch.
 * 캐릭터 자산과 TTS 모드 필드 차이를 패치에 기록합니다.
 *
 * @param patch - Patch accumulator. 패치 누적 객체입니다.
 * @param previous - Previous config. 이전 설정입니다.
 * @param current - Current config. 현재 설정입니다.
 */
function diffCharacterAssets(
  patch: CharacterUpdate,
  previous: CharacterConfigData,
  current: CharacterConfigData,
): void {
  if (different(previous.additionalAssets, current.additionalAssets)) {
    patch.additionalAssets = current.additionalAssets;
  }
  if (different(previous.lowLevelAccess, current.lowLevelAccess)) {
    patch.lowLevelAccess = current.lowLevelAccess;
  }
  if (different(previous.hideChatIcon, current.hideChatIcon)) {
    patch.hideChatIcon = current.hideChatIcon;
  }
  if (different(previous.utilityBot, current.utilityBot)) {
    patch.utilityBot = current.utilityBot;
  }
  if (different(previous.escapeOutput, current.escapeOutput)) {
    patch.escapeOutput = current.escapeOutput;
  }
  if (different(previous.ttsMode, current.ttsMode)) {
    patch.ttsMode = current.ttsMode;
  }
  if (different(previous.ttsSpeech, current.ttsSpeech)) {
    patch.ttsSpeech = current.ttsSpeech;
  }
  if (different(previous.voicevoxConfig, current.voicevoxConfig)) {
    patch.voicevoxConfig = current.voicevoxConfig;
  }
}

/**
 * Diffs TTS provider-specific fields into a patch.
 * TTS 제공자별 필드 차이를 패치에 기록합니다.
 *
 * @param patch - Patch accumulator. 패치 누적 객체입니다.
 * @param previous - Previous config. 이전 설정입니다.
 * @param current - Current config. 현재 설정입니다.
 */
function diffCharacterTts(
  patch: CharacterUpdate,
  previous: CharacterConfigData,
  current: CharacterConfigData,
): void {
  if (different(previous.naittsConfig, current.naittsConfig)) {
    patch.naittsConfig = current.naittsConfig;
  }
  if (different(previous.gptSoVitsConfig, current.gptSoVitsConfig)) {
    patch.gptSoVitsConfig = current.gptSoVitsConfig;
  }
  if (different(previous.fishSpeechConfig, current.fishSpeechConfig)) {
    patch.fishSpeechConfig = current.fishSpeechConfig;
  }
  if (different(previous.oaiVoice, current.oaiVoice)) {
    patch.oaiVoice = current.oaiVoice;
  }
  if (different(previous.oaiTTSConfig, current.oaiTTSConfig)) {
    patch.oaiTTSConfig = current.oaiTTSConfig;
  }
  if (different(previous.hfTTS, current.hfTTS)) {
    patch.hfTTS = current.hfTTS;
  }
  if (different(previous.vits, current.vits)) patch.vits = current.vits;
  if (different(previous.ttsReadOnlyQuoted, current.ttsReadOnlyQuoted)) {
    patch.ttsReadOnlyQuoted = current.ttsReadOnlyQuoted;
  }
}

/**
 * Diffs nested metadata fields into a patch.
 * 중첩 메타데이터 필드 차이를 패치에 기록합니다.
 *
 * @param patch - Patch accumulator. 패치 누적 객체입니다.
 * @param previous - Previous config. 이전 설정입니다.
 * @param current - Current config. 현재 설정입니다.
 */
function diffCharacterDetails(
  patch: CharacterUpdate,
  previous: CharacterConfigData,
  current: CharacterConfigData,
): void {
  if (different(previous.additionalData, current.additionalData)) {
    patch.additionalData = current.additionalData;
  }
  if (different(previous.depth_prompt, current.depth_prompt)) {
    patch.depth_prompt = current.depth_prompt;
  }
  if (different(previous.tags, current.tags)) patch.tags = current.tags;
  if (different(previous.creator, current.creator)) {
    patch.creator = current.creator;
  }
  if (different(previous.characterVersion, current.characterVersion)) {
    patch.characterVersion = current.characterVersion;
  }
  if (
    different(previous.postHistoryInstructions, current.postHistoryInstructions)
  ) {
    patch.postHistoryInstructions = current.postHistoryInstructions;
  }
  if (different(previous.globalLore, current.globalLore)) {
    patch.globalLore = current.globalLore;
  }
  if (different(previous.loreSettings, current.loreSettings)) {
    patch.loreSettings = current.loreSettings;
  }
}

/**
 * Builds a character update patch from two config snapshots.
 * 두 설정 스냅샷에서 캐릭터 갱신 패치를 만듭니다.
 *
 * @param previous - Previous config snapshot. 이전 설정 스냅샷입니다.
 * @param current - Current config snapshot. 현재 설정 스냅샷입니다.
 * @returns Character update patch. 캐릭터 갱신 패치입니다.
 */
export function buildCharacterConfigPatch(
  previous: CharacterConfigData,
  current: CharacterConfigData,
): CharacterUpdate {
  const patch: CharacterUpdate = {};
  diffCharacterCore(patch, previous, current);
  diffCharacterMeta(patch, previous, current);
  diffCharacterText(patch, previous, current);
  diffCharacterStructured(patch, previous, current);
  diffCharacterAssets(patch, previous, current);
  diffCharacterTts(patch, previous, current);
  diffCharacterDetails(patch, previous, current);
  return patch;
}

/**
 * Diffs primary group identity fields into a patch.
 * 주요 그룹 식별 필드 차이를 패치에 기록합니다.
 *
 * @param patch - Patch accumulator. 패치 누적 객체입니다.
 * @param previous - Previous config. 이전 설정입니다.
 * @param current - Current config. 현재 설정입니다.
 */
function diffGroupCore(
  patch: GroupChatUpdate,
  previous: CharacterConfigData,
  current: CharacterConfigData,
): void {
  if (different(previous.name, current.name)) patch.name = current.name;
  if (different(previous.image, current.image)) patch.image = current.image;
  if (different(previous.firstMessage, current.firstMessage)) {
    patch.firstMessage = current.firstMessage;
  }
  if (different(previous.viewScreen, current.viewScreen)) {
    patch.viewScreen = toGroupViewScreen(current.viewScreen);
  }
  if (different(previous.emotionImages, current.emotionImages)) {
    patch.emotionImages = current.emotionImages;
  }
  if (different(previous.customscript, current.customscript)) {
    patch.customscript = current.customscript;
  }
  if (different(previous.globalLore, current.globalLore)) {
    patch.globalLore = current.globalLore;
  }
  if (different(previous.creatorNotes, current.creatorNotes)) {
    patch.creatorNotes = current.creatorNotes;
  }
}

/**
 * Diffs group member ordering and talkness fields into a patch.
 * 그룹 구성원 순서와 발화량 필드 차이를 패치에 기록합니다.
 *
 * @param patch - Patch accumulator. 패치 누적 객체입니다.
 * @param previous - Previous config. 이전 설정입니다.
 * @param current - Current config. 현재 설정입니다.
 */
function diffGroupMembers(
  patch: GroupChatUpdate,
  previous: CharacterConfigData,
  current: CharacterConfigData,
): void {
  if (different(previous.characters, current.characters)) {
    patch.characters = current.characters;
  }
  if (different(previous.characterTalks, current.characterTalks)) {
    patch.characterTalks = current.characterTalks;
  }
  if (different(previous.characterActive, current.characterActive)) {
    patch.characterActive = current.characterActive;
  }
  if (different(previous.orderByOrder, current.orderByOrder)) {
    patch.orderByOrder = current.orderByOrder;
  }
  if (different(previous.alternateGreetings, current.alternateGreetings)) {
    patch.alternateGreetings = current.alternateGreetings;
  }
  if (different(previous.removedQuotes, current.removedQuotes)) {
    patch.removedQuotes = current.removedQuotes;
  }
  if (different(previous.firstMsgIndex, current.firstMsgIndex)) {
    patch.firstMsgIndex = current.firstMsgIndex;
  }
  if (different(previous.loreSettings, current.loreSettings)) {
    patch.loreSettings = current.loreSettings;
  }
}

/**
 * Diffs miscellaneous group settings into a patch.
 * 기타 그룹 설정 차이를 패치에 기록합니다.
 *
 * @param patch - Patch accumulator. 패치 누적 객체입니다.
 * @param previous - Previous config. 이전 설정입니다.
 * @param current - Current config. 현재 설정입니다.
 */
function diffGroupMisc(
  patch: GroupChatUpdate,
  previous: CharacterConfigData,
  current: CharacterConfigData,
): void {
  if (different(previous.supaMemory, current.supaMemory)) {
    patch.supaMemory = current.supaMemory;
  }
  if (different(previous.ttsMode, current.ttsMode)) {
    patch.ttsMode = current.ttsMode;
  }
  if (different(previous.backgroundHTML, current.backgroundHTML)) {
    patch.backgroundHTML = current.backgroundHTML;
  }
  if (different(previous.virtualscript, current.virtualscript)) {
    patch.virtualscript = current.virtualscript;
  }
  if (different(previous.lowLevelAccess, current.lowLevelAccess)) {
    patch.lowLevelAccess = current.lowLevelAccess;
  }
  if (different(previous.hideChatIcon, current.hideChatIcon)) {
    patch.hideChatIcon = current.hideChatIcon;
  }
  if (different(previous.nickname, current.nickname)) {
    patch.nickname = current.nickname;
  }
  if (different(previous.defaultVariables, current.defaultVariables)) {
    patch.defaultVariables = current.defaultVariables;
  }
}

/**
 * Builds a group chat update patch from two config snapshots.
 * 두 설정 스냅샷에서 그룹 채팅 갱신 패치를 만듭니다.
 *
 * @param previous - Previous config snapshot. 이전 설정 스냅샷입니다.
 * @param current - Current config snapshot. 현재 설정 스냅샷입니다.
 * @returns Group chat update patch. 그룹 채팅 갱신 패치입니다.
 */
export function buildGroupConfigPatch(
  previous: CharacterConfigData,
  current: CharacterConfigData,
): GroupChatUpdate {
  const patch: GroupChatUpdate = {};
  diffGroupCore(patch, previous, current);
  diffGroupMembers(patch, previous, current);
  diffGroupMisc(patch, previous, current);
  return patch;
}

/**
 * Converts editor config into the legacy character shape used by helpers.
 * 편집기 설정을 헬퍼가 사용하는 레거시 캐릭터 형태로 변환합니다.
 *
 * @param config - Editable character config. 편집 가능한 캐릭터 설정입니다.
 * @returns Legacy character object. 레거시 캐릭터 객체입니다.
 */
export function toLegacyCharacter(config: CharacterConfigData): character {
  return {
    ...config,
    type: "character",
    viewScreen: toCharacterViewScreen(config.viewScreen),
    realmId: config.realmId ?? "",
    chats: [],
    chatFolders: [],
    chatPage: 0,
  };
}

/**
 * Recomputes inlay-screen generation defaults for a character config.
 * 캐릭터 설정의 인레이 화면 생성 기본값을 다시 계산합니다.
 *
 * @param config - Editable character config. 편집 가능한 캐릭터 설정입니다.
 * @returns Updated config. 갱신된 설정입니다.
 */
export function updateConfigInlayScreen(
  config: CharacterConfigData,
): CharacterConfigData {
  if (config.type !== "character") return config;
  const updated = updateInlayScreen(toLegacyCharacter(config));
  if (updated.newGenData) {
    config.newGenData = updated.newGenData;
  }
  return config;
}

/**
 * Loads Fish Speech models for the configured API key.
 * 설정된 API 키로 Fish Speech 모델을 불러옵니다.
 *
 * @param apiKey - Fish Speech API key. Fish Speech API 키입니다.
 * @returns Normalized model list, or empty on failure. 정규화된 모델 목록 또는 실패 시 빈 목록입니다.
 */
export async function loadFishSpeechModels(
  apiKey: string,
): Promise<FishSpeechModel[]> {
  try {
    const response = await fetch("https://api.fish.audio/model?self=true", {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const raw: unknown = await response.json();
    const data = fishSpeechResponseSchema.parse(raw);
    if (!data.items) return [];
    return data.items.map((item) => ({
      _id: item._id ?? "",
      title: item.title ?? "",
      description: item.description ?? "",
    }));
  } catch (error) {
    console.error("Error fetching fish speech models:", error);
    return [];
  }
}

/** Persistence operation kind for an edited character/group config. */
/** 편집된 캐릭터/그룹 설정의 영속 작업 종류입니다. */
export type ConfigPersistencePlan =
  | { kind: "character"; patch: CharacterUpdate }
  | { kind: "group"; patch: GroupChatUpdate };

/**
 * Builds the persistence operation for an edited character or group config.
 * 편집된 캐릭터 또는 그룹 설정의 영속 작업을 만듭니다.
 *
 * @param previous - Previous config snapshot. 이전 설정 스냅샷입니다.
 * @param current - Current config snapshot. 현재 설정 스냅샷입니다.
 * @returns Persistence plan, or null when nothing changed. 영속 계획 또는 변경이 없으면 null입니다.
 */
export function buildConfigPersistencePlan(
  previous: CharacterConfigData,
  current: CharacterConfigData,
): ConfigPersistencePlan | null {
  if (current.type === "character") {
    const patch = buildCharacterConfigPatch(previous, current);
    return hasPatchKeys(patch) ? { kind: "character", patch } : null;
  }
  const patch = buildGroupConfigPatch(previous, current);
  return hasPatchKeys(patch) ? { kind: "group", patch } : null;
}

/**
 * Checks whether a character update patch contains any keys.
 * 캐릭터 갱신 패치에 키가 있는지 확인합니다.
 *
 * @param patch - Character update patch. 캐릭터 갱신 패치입니다.
 * @returns True when at least one field changed. 하나 이상의 필드가 바뀌면 true입니다.
 */
export function hasPatchKeys(
  patch: CharacterUpdate | GroupChatUpdate,
): boolean {
  return Object.keys(patch).length > 0;
}
