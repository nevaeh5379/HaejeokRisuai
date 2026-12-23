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

export function generationOverride(
  overrides: ChatGenerationOverrides | undefined,
  key: "promptTemplate",
  fallback: PromptItem[] | null,
): PromptItem[] | null;
export function generationOverride(
  overrides: ChatGenerationOverrides | undefined,
  key: "promptSettings",
  fallback: PromptSettings,
): PromptSettings;
export function generationOverride(
  overrides: ChatGenerationOverrides | undefined,
  key: "mainPrompt" | "jailbreak" | "globalNote",
  fallback: string,
): string;
export function generationOverride(
  overrides: ChatGenerationOverrides | undefined,
  key: "formatingOrder",
  fallback: FormatingOrderItem[],
): FormatingOrderItem[];
export function generationOverride(
  overrides: ChatGenerationOverrides | undefined,
  key: "promptPreprocess" | "jailbreakToggle" | "suppressTriggers" | "skipMemory" | "pluginsEnabled",
  fallback: boolean,
): boolean;
export function generationOverride(
  overrides: ChatGenerationOverrides | undefined,
  key: "moduleIds",
  fallback: string[],
): string[];
export function generationOverride(
  overrides: ChatGenerationOverrides | undefined,
  key: "chatVariables",
  fallback: Record<string, string>,
): Record<string, string>;
export function generationOverride(
  overrides: ChatGenerationOverrides | undefined,
  key: keyof ChatGenerationOverrides,
  fallback: unknown,
): unknown {
  if (!overrides || !(key in overrides)) return fallback;
  const value = overrides[key];
  return value === undefined ? fallback : value;
}
