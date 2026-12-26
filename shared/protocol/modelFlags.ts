export type LLMFlagValue = (typeof LLM_FLAGS)[keyof typeof LLM_FLAGS];
const LLM_FLAGS: Readonly<{
  hasImageInput: 0;
  hasImageOutput: 1;
  hasAudioInput: 2;
  hasAudioOutput: 3;
  hasPrefill: 4;
  hasCache: 5;
  hasFullSystemPrompt: 6;
  hasFirstSystemPrompt: 7;
  hasStreaming: 8;
  requiresAlternateRole: 9;
  mustStartWithUserInput: 10;
  poolSupported: 11;
  hasVideoInput: 12;
  OAICompletionTokens: 13;
  DeveloperRole: 14;
  geminiThinking: 15;
  geminiBlockOff: 16;
  deepSeekPrefix: 17;
  deepSeekThinkingInput: 18;
  deepSeekThinkingOutput: 19;
  noCivilIntegrity: 20;
  claudeThinking: 21;
  claudeAdaptiveThinking: 22;
  claudeXHighEffort: 23;
  deepSeekThinkingToggle: 24;
  noStructuredOutput: 25;
  geminiThinkingNoMinimal: 26;
  claudeThinkingOnByDefault: 27;
  geminiThinkingLevel: 28;
  kimiK3PreservedThinking: 29;
}> = Object.freeze({
  hasImageInput: 0,
  hasImageOutput: 1,
  hasAudioInput: 2,
  hasAudioOutput: 3,
  hasPrefill: 4,
  hasCache: 5,
  hasFullSystemPrompt: 6,
  hasFirstSystemPrompt: 7,
  hasStreaming: 8,
  requiresAlternateRole: 9,
  mustStartWithUserInput: 10,
  poolSupported: 11,
  hasVideoInput: 12,
  OAICompletionTokens: 13,
  DeveloperRole: 14,
  geminiThinking: 15,
  geminiBlockOff: 16,
  deepSeekPrefix: 17,
  deepSeekThinkingInput: 18,
  deepSeekThinkingOutput: 19,
  noCivilIntegrity: 20,
  claudeThinking: 21,
  claudeAdaptiveThinking: 22,
  claudeXHighEffort: 23,
  deepSeekThinkingToggle: 24,
  noStructuredOutput: 25,
  geminiThinkingNoMinimal: 26,
  claudeThinkingOnByDefault: 27,
  geminiThinkingLevel: 28,
  kimiK3PreservedThinking: 29,
});

export { LLM_FLAGS };
