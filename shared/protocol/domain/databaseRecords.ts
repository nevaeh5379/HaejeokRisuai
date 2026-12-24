import type { Illustration } from "../src/illustration.ts";
import type { OpenAIChat } from "../../chat/types.ts";

export const FormatingOrderItemKeys = [
  "main",
  "jailbreak",
  "chats",
  "lorebook",
  "globalNote",
  "authorNote",
  "lastChat",
  "description",
  "postEverything",
  "personaPrompt",
] as const;

export type FormatingOrderItem = (typeof FormatingOrderItemKeys)[number];
export type ChatBranchReason = "manual" | "reroll";

/** @deprecated Legacy session-level branch metadata kept for compatibility. */
export interface ChatBranchInfo {
  parentChatId: string;
  branchMessageId?: string;
  branchMessageIndex: number;
  reason: ChatBranchReason;
  createdAt: number;
}

/** @deprecated Legacy Haejeok branchState timeline retained only for import migration. */
export interface ChatBranchTimeline {
  id: string;
  parentBranchId?: string;
  branchMessageId?: string;
  branchMessageIndex: number;
  reason: "root" | ChatBranchReason;
  createdAt: number;
  /** Messages after ChatBranchState.baseMessageIndex for this timeline. */
  messages: Message[];
  /** Chat-scoped script variables captured with this branch. Null means intentionally empty. */
  scriptstate?: { [key: string]: string | number | boolean | null } | null;
  /** Locally overridden global variables captured with this branch. Null means intentionally empty. */
  GLGlobalVariables?: { [key: string]: string } | null;
  useLocallySetGlobalVariables?: boolean | null;
}

/** @deprecated Legacy Haejeok in-memory branch format retained only for import migration. */
export interface ChatBranchState {
  baseMessageIndex: number;
  activeBranchId: string;
  branches: ChatBranchTimeline[];
}

export type BtwSessionConfig = {
  /** Prompt preset used only as a prompt source. Model/provider parameters stay on the main session. */
  promptPresetId?: string;
  /** Exact module set for this side session. */
  moduleIds: string[];
  /** Session-local values for prompt/module toggle variables (toggle_* keys). */
  toggleValues: Record<string, string>;
  jailbreakToggle: boolean;
  /** Whether non-essential plugin chat hooks may observe the BTW response. */
  pluginsEnabled: boolean;
}

export type BtwSession = {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  /** Number of main-chat messages visible when this BTW thread was created. */
  baseMessageCount: number;
  messages: Message[];
  config: BtwSessionConfig;
}

/** Materialized application state during migration to stateless Chat handles.
 * This includes fork-specific and UI fields and is not an upstream compatibility contract. */
// export interface ChatState extends Omit<
//   ChatFields,
//   "id" | "characterId" | "position"
// > {
//   id?: string;
//   message: Message[];
//   /** @deprecated Session-level branching, retained for migration only. */
//   branch?: ChatBranchInfo;
//   /** @deprecated Runtime branches live in persistent SQL graph tables. */
//   branchState?: ChatBranchState;
//   messagesLoaded?: boolean;
//   /** Absolute position of the first hydrated message. */
//   messageOffset?: number;
//   messageTotal?: number;
//   messagesFullyLoaded?: boolean;
//   preventMessageCompaction?: boolean;
//   detailsLoaded?: boolean;
// }

export type ChatFolder = {
  id: string;
  name?: string;
  color?: string;
  folded: boolean;
}

export type Message = {
  illustrations?: Illustration[];
  role: "user" | "char";
  data: string;
  saying?: string;
  chatId?: string;
  time?: number;
  generationInfo?: MessageGenerationInfo;
  promptInfo?: MessagePresetInfo;
  name?: string;
  otherUser?: boolean;
  disabled?: false | true | "allBefore";
  isComment?: boolean;
}

export type ContextTokenBreakdown = {
  prompt: number;
  persona: number;
  description: number;
  lorebook: number;
  memory: number;
  chat: number;
};

export type MessageGenerationInfo = {
  model?: string;
  generationId?: string;
  inputTokens?: number;
  outputTokens?: number;
  maxContext?: number;
  contextBreakdown?: ContextTokenBreakdown;
  stageTiming?: {
    stage1?: number;
    stage2?: number;
    stage3?: number;
    stage4?: number;
  };
}

export type MessagePresetInfo = {
  promptName?: string;
  promptToggles?: { key: string; value: string }[];
  promptText?: OpenAIChat[];
}

export interface PromptDiffPrefs {
  diffStyle: "line" | "intraline";
  formatStyle: "raw" | "card";
  viewStyle: "unified" | "split";
  isGrouped: boolean;
  showOnlyChanges: boolean;
  contextRadius: number;
}

export interface AINsettings {
  top_p: number;
  rep_pen: number;
  top_a: number;
  rep_pen_slope: number;
  rep_pen_range: number;
  typical_p: number;
  badwords: string;
  stoptokens: string;
  top_k: number;
}

export interface OobaSettings {
  max_new_tokens: number;
  do_sample: boolean;
  temperature: number;
  top_p: number;
  typical_p: number;
  repetition_penalty: number;
  encoder_repetition_penalty: number;
  top_k: number;
  min_length: number;
  no_repeat_ngram_size: number;
  num_beams: number;
  penalty_alpha: number;
  length_penalty: number;
  early_stopping: boolean;
  seed: number;
  add_bos_token: boolean;
  truncation_length: number;
  ban_eos_token: boolean;
  skip_special_tokens: boolean;
  top_a: number;
  tfs: number;
  epsilon_cutoff: number;
  eta_cutoff: number;
  formating: {
    header: string;
    systemPrefix: string;
    userPrefix: string;
    assistantPrefix: string;
    seperator: string;
    useName: boolean;
  };
}

export interface OnboardingOption {
  label: string;
  value: string;
}

export interface OnboardingQuestion {
  id: string;
  title: string;
  description?: string;
  type: "single" | "multiple" | "text";
  varName: string;
  required?: boolean;
  options: OnboardingOption[];
  placeholder?: string;
}

/** A creator-defined set of choices shown before a chat starts. Each answer is written to a chat variable. */
export interface CharacterOnboarding {
  enabled: boolean;
  mode: "form" | "html";
  title?: string;
  description?: string;
  questions: OnboardingQuestion[];
  html?: string;
  /** Also shows a floating button on the chat screen that opens the onboarding. */
  floatingButton?: boolean;
}

export type BlockedRealmCreator = { id: string; name: string };
