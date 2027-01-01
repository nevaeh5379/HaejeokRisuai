import type {
  customscript,
  triggerscript,
} from "@risuai/protocol/domain/database.ts";
import type {
  charBookEntry,
  CharacterBook,
  RccCardMetaData,
} from "./importTypes";

export type { charBookEntry, CharacterBook, RccCardMetaData };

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
