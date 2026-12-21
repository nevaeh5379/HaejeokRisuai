export interface HypaV2Data {
  lastMainChunkID: number; // can be removed, but exists to more readability of the code.
  mainChunks: {
    // summary itself
    id: number;
    text: string;
    chatMemos: Set<string | null>; // UUIDs of summarized chats
    lastChatMemo: string | null;
  }[];
  chunks: {
    // split mainChunks for retrieval or something. Although quite uncomfortable logic, so maybe I will delete it soon.
    mainChunkID: number;
    text: string;
  }[];
}

// Reuse HypaV2Data and override only chatMemos in mainChunks
export type SerializableHypaV2Data = Omit<HypaV2Data, "mainChunks"> & {
  mainChunks: {
    id: number;
    text: string;
    chatMemos: (string | null)[]; // Override Set<string> with string[]
    lastChatMemo: string | null;
  }[];
};

export interface OldHypaV2Data {
  chunks: {
    text: string;
    targetId: string;
  }[];
  mainChunks: {
    text: string;
    targetId: string;
  }[];
}

