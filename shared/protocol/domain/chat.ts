import type {
  BtwSession,
  loreBook,
  StreamingDisplayOptimizationMode,
} from "./database.ts";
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
  scriptstate?: { [key: string]: string | number | boolean };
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

export type ChatUpdate = Partial<ChatFields>;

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
  update(patch: ChatUpdate): Promise<void> {
    if (Object.keys(patch).length === 0) return Promise.resolve();
    return this.#write(patch);
  }
}
