import { z } from "zod";
import type {
  customscript,
  loreBook,
  loreSettings,
} from "./database.ts";

/**
 * Persisted field map for a group chat entry in SQL storage.
 * SQL 저장소의 그룹 채팅 항목 영속 필드 맵.
 */
export interface GroupChatFields {
  type: "group";
  chaId: string;
  name: string;
  image?: string;
  firstMessage: string;
  viewScreen: "single" | "multiple" | "none" | "emp";
  characters: string[];
  characterTalks: number[];
  characterActive: boolean[];
  globalLore: loreBook[];
  autoMode: boolean;
  useCharacterLore: boolean;
  emotionImages: [string, string][];
  customscript: customscript[];
  alternateGreetings?: string[];
  creatorNotes?: string;
  removedQuotes?: boolean;
  firstMsgIndex?: number;
  loreSettings?: loreSettings;
  supaMemory?: boolean;
  ttsMode?: string;
  suggestMessages?: string[];
  orderByOrder?: boolean;
  backgroundHTML?: string;
  reloadKeys?: number;
  backgroundCSS?: string;
  oneAtTime?: boolean;
  virtualscript?: string;
  lorePlus?: boolean;
  trashTime?: number;
  nickname?: string;
  defaultVariables?: string;
  lowLevelAccess?: boolean;
  hideChatIcon?: boolean;
  lastInteraction?: number;
}

/**
 * Partial patch object accepted by `ISqlStorage["group"].update`.
 * `ISqlStorage["group"].update`가 허용하는 부분 수정 패치 객체.
 */
export type GroupChatUpdate = Partial<GroupChatFields>;

const FIELD_NAMES = {
  type: true,
  chaId: true,
  name: true,
  image: true,
  firstMessage: true,
  viewScreen: true,
  characters: true,
  characterTalks: true,
  characterActive: true,
  globalLore: true,
  autoMode: true,
  useCharacterLore: true,
  emotionImages: true,
  customscript: true,
  alternateGreetings: true,
  creatorNotes: true,
  removedQuotes: true,
  firstMsgIndex: true,
  loreSettings: true,
  supaMemory: true,
  ttsMode: true,
  suggestMessages: true,
  orderByOrder: true,
  backgroundHTML: true,
  reloadKeys: true,
  backgroundCSS: true,
  oneAtTime: true,
  virtualscript: true,
  lorePlus: true,
  trashTime: true,
  nickname: true,
  defaultVariables: true,
  lowLevelAccess: true,
  hideChatIcon: true,
  lastInteraction: true,
} satisfies Record<keyof GroupChatFields, true>;

/**
 * Frozen list of all valid `GroupChatFields` keys.
 * 유효한 모든 `GroupChatFields` 키 목록.
 */
const GROUP_CHAT_KEY_VALUES = [
  "type",
  "chaId",
  "name",
  "image",
  "firstMessage",
  "viewScreen",
  "characters",
  "characterTalks",
  "characterActive",
  "globalLore",
  "autoMode",
  "useCharacterLore",
  "emotionImages",
  "customscript",
  "alternateGreetings",
  "creatorNotes",
  "removedQuotes",
  "firstMsgIndex",
  "loreSettings",
  "supaMemory",
  "ttsMode",
  "suggestMessages",
  "orderByOrder",
  "backgroundHTML",
  "reloadKeys",
  "backgroundCSS",
  "oneAtTime",
  "virtualscript",
  "lorePlus",
  "trashTime",
  "nickname",
  "defaultVariables",
  "lowLevelAccess",
  "hideChatIcon",
  "lastInteraction",
] as const;
const KEY_SET = new Set<string>(Object.keys(FIELD_NAMES));
const groupChatKeySchema = z.enum(GROUP_CHAT_KEY_VALUES);
const GROUP_CHAT_KEY_SCHEMA = z.array(groupChatKeySchema);
export const GROUP_CHAT_KEYS = Object.freeze(
  GROUP_CHAT_KEY_SCHEMA.parse(Object.keys(FIELD_NAMES)),
);


const GROUP_CHAT_DEFAULTS: Partial<GroupChatFields> = {
  type: "group",
  name: "",
  firstMessage: "",
  viewScreen: "none",
  characters: [],
  characterTalks: [],
  characterActive: [],
  globalLore: [],
  autoMode: false,
  useCharacterLore: false,
  emotionImages: [],
  customscript: [],
};

/**
 * Returns a cloned default value for a group chat field, or `undefined` when absent.
 * 그룹 채팅 필드의 복제된 기본값을 반환하며 기본값이 없으면 `undefined`를 반환한다.
 */
export function groupChatDefault<K extends keyof GroupChatFields>(
  key: K,
): GroupChatFields[K] | undefined {
  const value = GROUP_CHAT_DEFAULTS[key];
  return value === undefined ? undefined : structuredClone(value);
}

/**
 * Validates and deduplicates requested group chat field keys.
 * 요청된 그룹 채팅 필드 키 목록을 검증하고 중복을 제거한다.
 */
export function validateGroupChatKeys(
  keys: readonly string[],
): (keyof GroupChatFields)[] {
  if (keys.length === 0) {
    throw new TypeError("At least one group chat field is required");
  }
  for (const key of keys) {
    if (!KEY_SET.has(key)) {
      throw new TypeError(`Unknown group chat field: ${key}`);
    }
  }
  return GROUP_CHAT_KEY_SCHEMA.parse([...new Set(keys)]);
}

/**
 * Validates a partial group chat update against allowed keys, required defaults, and immutable identity fields (`type`, `chaId`).
 * 부분 그룹 채팅 수정 패치가 허용 키, 필수 기본값 필드, 불변 식별 필드(`type`, `chaId`) 규칙을 준수하는지 검증한다.
 */
export function validateGroupChatUpdate(
  id: string,
  patch: GroupChatUpdate,
): void {
  for (const key of Object.keys(patch)) {
    if (!KEY_SET.has(key)) {
      throw new TypeError(`Unknown group chat field: ${key}`);
    }
    const field = groupChatKeySchema.parse(key);
    const value = patch[field];
    if (
      value === undefined &&
      (field === "chaId" || Object.hasOwn(GROUP_CHAT_DEFAULTS, field))
    ) {
      throw new TypeError(`Group chat field cannot be undefined: ${field}`);
    }
    if (
      (field === "type" && value !== "group") ||
      (field === "chaId" && value !== id)
    ) {
      throw new TypeError(`Group chat field is immutable: ${field}`);
    }
  }
}

type GroupChatRead = <K extends keyof GroupChatFields>(
  ...keys: readonly K[]
) => Promise<Pick<GroupChatFields, K>>;
type GroupChatWrite = (patch: GroupChatUpdate) => Promise<void>;

/**
 * Lazy handle for reading and updating a single group chat.
 * 단일 그룹 채팅을 지연 조회하고 수정하는 핸들.
 */
export class GroupChat {
  readonly id: string;
  readonly #read: GroupChatRead;
  readonly #write: GroupChatWrite;

  /**
   * Creates a group chat handle bound to storage read and write callbacks.
   * 저장소 읽기/쓰기 콜백에 바인딩된 그룹 채팅 핸들을 생성한다.
   */
  constructor(id: string, read: GroupChatRead, write: GroupChatWrite) {
    this.id = id;
    this.#read = read;
    this.#write = write;
  }

  /**
   * Reads one or more fields of this group chat.
   * 이 그룹 채팅의 하나 이상의 필드를 읽는다.
   */
  read<K extends keyof GroupChatFields>(
    ...keys: [K, ...K[]]
  ): Promise<Pick<GroupChatFields, K>> {
    return this.#read(...keys);
  }

  /**
   * Applies a partial update to this group chat.
   * 이 그룹 채팅에 부분 수정을 적용한다.
   */
  update(patch: GroupChatUpdate): Promise<void> {
    return this.#write(patch);
  }
}
