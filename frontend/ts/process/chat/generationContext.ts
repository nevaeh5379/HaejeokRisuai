import type { FormatingOrderItem } from "@risuai/protocol/domain/database.ts";
import type {
  PromptItem,
  PromptSettings,
} from "@risuai/protocol/domain/promptTypes.ts";


/**
 * Request-local prompt/session overrides. These values must never be copied
 * into settingsStore; BTW generations can run concurrently with the main chat.
 */
export interface ChatGenerationOverrides {
  promptTemplate?: PromptItem[] | null;
  promptSettings?: PromptSettings;
  mainPrompt?: string;
  jailbreak?: string;
  globalNote?: string;
  formatingOrder?: FormatingOrderItem[];
  promptPreprocess?: boolean;
  jailbreakToggle?: boolean;
  moduleIds?: string[];
  chatVariables?: Record<string, string>;
  suppressTriggers?: boolean;
  skipMemory?: boolean;
  pluginsEnabled?: boolean;
}

type DefinedOverrides = {
  [K in keyof ChatGenerationOverrides]-?: Exclude<
    ChatGenerationOverrides[K],
    undefined
  >;
};

export function generationOverride<K extends keyof ChatGenerationOverrides>(
  overrides: ChatGenerationOverrides | undefined,
  key: K,
  fallback: DefinedOverrides[K],
): DefinedOverrides[K] {
  if (!overrides) return fallback;
  const record: { [P in keyof DefinedOverrides]?: DefinedOverrides[P] | undefined } =
    overrides;
  const value = record[key];
  return value === undefined ? fallback : value;
}
