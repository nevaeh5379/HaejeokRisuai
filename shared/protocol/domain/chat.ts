import type {
  BtwSession,
  ChatFolder,
  loreBook,
  StreamingDisplayOptimizationMode,
} from "./database.ts";

export type { ChatFolder };
import type { SerializableHypaV2Data } from "./hypaV2Data.ts";
import type { SerializableHypaV3Data } from "./hypaV3Data.ts";

/** Bookmark of one message. `name` is the display label; absent means unnamed. */
export type ChatBookmark = {
  messageId: string;
  name?: string;
};

/** Persisted chat fields. Messages, branch mutations and UI loading state have separate owners. */
export interface ChatFields {
  id: string;
  characterId: string;
  position: number;
  /** Derived from message ordering; changed through message APIs. */
  lastDate?: number;
  /** Changed only through branch.activate(). */
  activeBranchId?: string;
  note: string;
  globalAuthorNoteId?: string;
  name: string;
  localLore: loreBook[];
  sdData?: string;
  supaMemoryData?: string;
  hypaV2Data?: SerializableHypaV2Data;
  lastMemory?: string;
  suggestMessages?: string[];
  isStreaming?: boolean;
  activeStreamingDisplayOptimizationMode?: StreamingDisplayOptimizationMode;
  scriptstate?: { [key: string]: string | number | boolean | null };
  modules?: string[];
  bindedPersona?: string;
  fmIndex?: number;
  hypaV3Data?: SerializableHypaV3Data;
  folderId?: string;
  bookmarks?: ChatBookmark[];
  useLocallySetGlobalVariables?: boolean;
  GLGlobalVariables?: { [key: string]: string };
  onboardingDone?: boolean;
  btwSessions?: BtwSession[];
  activeBtwSessionId?: string;
}

/**
 * Partial update payload for a chat. Pass `folderId: null` to clear a chat's
 * folder assignment across both local SQLite and remote JSON RPC / PostgreSQL.
 *
 * 채팅 부분 수정 페이로드입니다. 로컬 SQLite와 원격 JSON RPC / PostgreSQL
 * 모두에서 폴더 지정을 해제하려면 `folderId: null`을 전달합니다.
 */
export type ChatUpdate = Omit<Partial<ChatFields>, "folderId"> & {
  folderId?: string | null;
};

/**
 * Partial update payload for a chat folder.
 * 채팅 폴더 부분 수정 페이로드입니다.
 */
export type ChatFolderUpdate = Partial<ChatFolder>;

/**
 * Constrains a chat patch type so that keys outside {@link ChatFields} are
 * rejected at compile time even when passed through a variable.
 *
 * 변수로 전달될 때도 {@link ChatFields}에 없는 초과 키가 컴파일 타임에
 * 거부되도록 채팅 패치 타입을 제약합니다.
 */
export type ExactChatUpdate<T> = ChatUpdate & {
  [K in Exclude<keyof T, keyof ChatFields>]?: never;
};

type ChatRead = <K extends keyof ChatFields>(
  ...keys: [K, ...K[]]
) => Promise<Pick<ChatFields, K>>;
type ChatWrite = (patch: ChatUpdate) => Promise<void>;

/** A stateless handle; field values and caches belong to the storage layer. */
export class Chat {
  readonly id: string;
  readonly #read: ChatRead;
  readonly #write: ChatWrite;
  constructor(id: string, read: ChatRead, write: ChatWrite) {
    this.id = id;
    this.#read = read;
    this.#write = write;
  }
  get<K extends keyof ChatFields>(
    ...keys: [K, ...K[]]
  ): Promise<Pick<ChatFields, K>> {
    return this.#read(...keys);
  }
  update<T extends ExactChatUpdate<T>>(patch: T): Promise<void> {
    if (Object.keys(patch).length === 0) return Promise.resolve();
    return this.#write(patch);
  }
}
