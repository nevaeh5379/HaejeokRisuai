import type {
  charBookExtensions,
  customscript,
  triggerscript,
} from "@risuai/protocol/domain/database.ts";

export type CharacterCardV2Risu = {
  spec: "chara_card_v2";
  spec_version: "2.0"; // May 8th addition
  data: {
    name: string;
    description: string;
    personality: string;
    scenario: string;
    first_mes: string;
    mes_example: string;
    creator_notes: string;
    system_prompt: string;
    post_history_instructions: string;
    alternate_greetings: string[];
    character_book?: CharacterBook;
    tags: string[];
    creator: string;
    character_version: string;
    extensions: {
      risuai?: {
        emotions?: [string, string][];
        bias?: [string, number][];
        viewScreen?: "emotion" | "none" | "imggen";
        customScripts?: customscript[];
        utilityBot?: boolean;
        sdData?: [string, string][];
        additionalAssets?: [string, string, string][];
        backgroundHTML?: string;
        license?: string;
        triggerscript?: triggerscript[];
        private?: boolean;
        additionalText?: string;
        virtualscript?: string;
        largePortrait?: boolean;
        lorePlus?: boolean;
        inlayViewScreen?: boolean;
        newGenData?: {
          prompt: string;
          negative: string;
          instructions: string;
          emotionInstructions: string;
        };
        vits?: { [key: string]: string };
      };
      depth_prompt?: { depth: number; prompt: string };
    };
  };
};

export interface OldTavernChar {
  avatar: "none";
  chat: string;
  create_date: string;
  description: string;
  first_mes: string;
  mes_example: string;
  name: string;
  personality: string;
  scenario: string;
  talkativeness: "0.5";
  spec_version?: "1.0";
}

export type CharacterBook = {
  name?: string;
  description?: string;
  scan_depth?: number; // agnai: "Memory: Chat History Depth"
  token_budget?: number; // agnai: "Memory: Context Limit"
  recursive_scanning?: boolean; // no agnai equivalent. whether entry content can trigger other entries
  extensions: charBookExtensions;
  entries: Array<charBookEntry>;
};

export interface charBookEntry {
  keys: Array<string>;
  content: string;
  extensions: charBookExtensions;
  enabled: boolean;
  insertion_order: number; // if two entries inserted, lower "insertion order" = inserted higher

  // FIELDS WITH NO CURRENT EQUIVALENT IN SILLY
  name?: string; // not used in prompt engineering
  priority?: number; // if token budget reached, lower priority value = discarded first

  // FIELDS WITH NO CURRENT EQUIVALENT IN AGNAI
  id?: number; // not used in prompt engineering
  comment?: string; // not used in prompt engineering
  selective?: boolean; // if `true`, require a key from both `keys` and `secondary_keys` to trigger the entry
  secondary_keys?: Array<string>; // see field `selective`. ignored if selective == false
  constant?: boolean; // if true, always inserted in the prompt (within budget limit)
  position?: "before_char" | "after_char"; // whether the entry is placed before or after the character defs
  case_sensitive?: boolean;
  use_regex?: boolean;
  mode?: string; // Risuai mode field
  folder?: string; // Risuai folder field
}

export interface RccCardMetaData {
  usePassword?: boolean;
}
