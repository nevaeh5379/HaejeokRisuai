import {
  CHARACTER_KEYS,
  type CharacterFields,
} from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";

/**
 * Exhaustive list of {@link ChatFields} keys for `ISqlStorage.chat.read`.
 */
export const CHAT_READ_KEYS: [keyof ChatFields, ...(keyof ChatFields)[]] = [
  "id",
  "characterId",
  "position",
  "lastDate",
  "activeBranchId",
  "note",
  "globalAuthorNoteId",
  "name",
  "localLore",
  "sdData",
  "supaMemoryData",
  "hypaV2Data",
  "lastMemory",
  "suggestMessages",
  "isStreaming",
  "activeStreamingDisplayOptimizationMode",
  "scriptstate",
  "modules",
  "bindedPersona",
  "fmIndex",
  "hypaV3Data",
  "folderId",
  "bookmarks",
  "useLocallySetGlobalVariables",
  "GLGlobalVariables",
  "onboardingDone",
  "btwSessions",
  "activeBtwSessionId",
];

/**
 * Exhaustive list of {@link CharacterFields} keys for `ISqlStorage.character.read`.
 */
export const CHARACTER_READ_KEYS: [
  keyof CharacterFields,
  ...(keyof CharacterFields)[],
] = CHARACTER_KEYS as unknown as [
  keyof CharacterFields,
  ...(keyof CharacterFields)[],
];

/**
 * Named on-demand character slices deferred out of the initial chat-view load
 * to reduce payload size and 4GB-RAM footprint.
 * 초기 채팅 화면 로드에서 지연시켜 페이로드와 4GB RAM 사용량을 줄이는 캐릭터
 * 온디맨드 슬라이스 이름입니다.
 */
export type CharacterSliceName = "lore" | "profile";

/**
 * Named on-demand chat slices deferred out of the initial chat-view load.
 * 초기 채팅 화면 로드에서 지연시키는 채팅 온디맨드 슬라이스 이름입니다.
 */
export type ChatSliceName = "memory" | "lore";

const CHARACTER_KEY_SET = new Set<string>(CHARACTER_KEYS);

function pickKnownCharacterKeys(
  candidates: readonly string[],
): [keyof CharacterFields, ...(keyof CharacterFields)[]] {
  const valid = candidates.filter((k) =>
    CHARACTER_KEY_SET.has(k),
  ) as (keyof CharacterFields)[];
  if (valid.length === 0) {
    return ["chaId"];
  }
  return valid as [keyof CharacterFields, ...(keyof CharacterFields)[]];
}

/**
 * Heavy character field groups loaded only when the lorebook editor, character
 * profile editor, or LLM generation pipeline actually needs them.
 * 로어북 편집기, 캐릭터 프로필 설정, 또는 LLM 생성 파이프라인이 실제로 필요로 할
 * 때만 불러오는 대용량 캐릭터 필드 묶음입니다.
 */
export const CHARACTER_SLICE_KEYS: Record<
  CharacterSliceName,
  [keyof CharacterFields, ...(keyof CharacterFields)[]]
> = {
  lore: pickKnownCharacterKeys([
    "globalLore",
    "loreSettings",
    "lorePlus",
    "loreExt",
  ]),
  profile: pickKnownCharacterKeys([
    "desc",
    "notes",
    "exampleMessage",
    "creatorNotes",
    "systemPrompt",
    "postHistoryInstructions",
    "tags",
    "creator",
    "characterVersion",
    "personality",
    "scenario",
    "ccAssets",
    "sdData",
    "newGenData",
    "depth_prompt",
    "additionalData",
    "replaceGlobalNote",
  ]),
};

const DEFERRED_CHARACTER_KEY_SET = new Set<string>([
  ...CHARACTER_SLICE_KEYS.lore,
  ...CHARACTER_SLICE_KEYS.profile,
]);

/**
 * Lightweight character fields read immediately when opening a chat.
 * 채팅을 열 때 즉시 읽는 경량 캐릭터 필드 목록입니다.
 */
export const CHARACTER_CHAT_VIEW_KEYS: [
  keyof CharacterFields,
  ...(keyof CharacterFields)[],
] = CHARACTER_KEYS.filter((k) => !DEFERRED_CHARACTER_KEY_SET.has(k)) as [
  keyof CharacterFields,
  ...(keyof CharacterFields)[],
];

/**
 * Heavy chat field groups loaded only when memory/lore modals or LLM generation
 * actually need them.
 * 메모리·로어북 모달이나 LLM 생성이 실제로 필요로 할 때만 불러오는 대용량 채팅
 * 필드 묶음입니다.
 */
export const CHAT_SLICE_KEYS: Record<
  ChatSliceName,
  [keyof ChatFields, ...(keyof ChatFields)[]]
> = {
  memory: ["hypaV3Data", "hypaV2Data", "supaMemoryData", "lastMemory"],
  lore: ["localLore", "sdData", "btwSessions"],
};

const DEFERRED_CHAT_KEY_SET = new Set<string>([
  ...CHAT_SLICE_KEYS.memory,
  ...CHAT_SLICE_KEYS.lore,
]);

/**
 * Lightweight chat fields read immediately when opening a chat.
 * 채팅을 열 때 즉시 읽는 경량 채팅 필드 목록입니다.
 */
export const CHAT_VIEW_KEYS: [keyof ChatFields, ...(keyof ChatFields)[]] =
  CHAT_READ_KEYS.filter((k) => !DEFERRED_CHAT_KEY_SET.has(k)) as [
    keyof ChatFields,
    ...(keyof ChatFields)[],
  ];

/**
 * Safe empty defaults populated for deferred character fields until their slice
 * is hydrated, so synchronous UI reads never crash on `undefined`.
 * 지연 캐릭터 슬라이스가 로드되기 전까지 동기 UI 접근이 `undefined`로 깨지지
 * 않도록 채워 두는 안전한 빈 기본값입니다.
 */
export function createDeferredCharacterDefaults(): Partial<CharacterFields> {
  return {
    globalLore: [],
    desc: "",
    notes: "",
    exampleMessage: "",
    creatorNotes: "",
    systemPrompt: "",
    postHistoryInstructions: "",
    tags: [],
    creator: "",
    characterVersion: "",
    personality: "",
    scenario: "",
    sdData: [],
    replaceGlobalNote: "",
  };
}

/**
 * Safe empty defaults populated for deferred chat fields until their slice is
 * hydrated.
 * 지연 채팅 슬라이스가 로드되기 전까지 채워 두는 안전한 빈 기본값입니다.
 */
export function createDeferredChatDefaults(): Partial<ChatFields> {
  return {
    localLore: [],
    sdData: "",
    supaMemoryData: "",
    lastMemory: "",
  };
}
