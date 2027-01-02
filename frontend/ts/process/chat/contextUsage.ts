import type { ContextTokenBreakdown } from "@risuai/protocol/domain/database.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import type { loreBook } from "@risuai/protocol/domain/legacy/lorebook.ts";
import {
  PRESET_SETTING_KEYS,
  presetSchema,
  type PresetSettings,
} from "@risuai/protocol/domain/presetSchema.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { loadActivePersona } from "src/lib/SideBars/sideChatListHelpers";

export type ContextCategoryKey =
  | "prompt"
  | "persona"
  | "description"
  | "lorebook"
  | "memory"
  | "chat";

export const CONTEXT_CATEGORY_ORDER: readonly ContextCategoryKey[] = [
  "prompt",
  "persona",
  "description",
  "lorebook",
  "memory",
  "chat",
];

export const CONTEXT_CATEGORY_COLORS: Record<ContextCategoryKey, string> = {
  prompt: "#7c8cff",
  persona: "#b06cff",
  description: "#ff4d5e",
  lorebook: "#ffa000",
  memory: "#4ce07a",
  chat: "#8ac4b8",
};

export type ContextPromptBuckets = Record<ContextCategoryKey, OpenAIChat[]>;

export interface ContextUsageSegment {
  key: ContextCategoryKey;
  tokens: number;
  percent: number;
  color: string;
}

export interface LiveContextUsageResult {
  breakdown: ContextTokenBreakdown;
  maxContext: number;
  reservedOutputTokens?: number;
  source: "exact" | "estimated";
}

interface ChatTokenCounter {
  tokenizeChats(chats: OpenAIChat[]): Promise<number>;
}

/**
 * Creates empty prompt buckets grouped by context usage category.
 * 컨텍스트 사용량 카테고리별 빈 프롬프트 버킷을 생성함.
 */
export function createContextPromptBuckets(): ContextPromptBuckets {
  return {
    prompt: [],
    persona: [],
    description: [],
    lorebook: [],
    memory: [],
    chat: [],
  };
}

/**
 * Classifies a prompt message from chat/history sections into memory, lorebook, or chat.
 * 채팅/이력 구간의 메시지를 장기 기억·로어북·챗 카테고리로 분류함.
 */
export function classifyChatHistoryPrompt(
  prompt: OpenAIChat,
  allowDepthLorebook = true,
): "memory" | "lorebook" | "chat" {
  if (prompt.memo === "supaMemory" || prompt.memo === "hypaMemory") {
    return "memory";
  }
  if (allowDepthLorebook && prompt.removable !== true) {
    return "lorebook";
  }
  return "chat";
}

/**
 * Tokenizes each category bucket in parallel to produce a ContextTokenBreakdown.
 * 각 카테고리 버킷을 병렬 토큰화해 ContextTokenBreakdown을 계산함.
 */
export async function tokenizeContextBuckets(
  buckets: ContextPromptBuckets,
  tokenizer: ChatTokenCounter,
): Promise<ContextTokenBreakdown> {
  const counts = await Promise.all(
    CONTEXT_CATEGORY_ORDER.map(async (key) => {
      const items = buckets[key];
      if (items.length === 0) return 0;
      const tokens = await tokenizer.tokenizeChats(items);
      return Number.isFinite(tokens) && tokens > 0 ? Math.round(tokens) : 0;
    }),
  );

  return {
    prompt: counts[0],
    persona: counts[1],
    description: counts[2],
    lorebook: counts[3],
    memory: counts[4],
    chat: counts[5],
  };
}

/**
 * Adjusts a recorded context breakdown when final generation planning trims
 * removable chat messages to fit within the context budget.
 * 최종 생성 계획 단계에서 컨텍스트 예산에 맞추기 위해 제거 가능한 채팅 메시지를
 * 잘라낸 경우 기록된 컨텍스트 분류의 채팅 토큰을 보정함.
 *
 * @param options - Pre-plan breakdown, formatted prompts, kept indexes, and tokenizer. 계획 전 분류·포맷 프롬프트·유지 인덱스·토크나이저.
 * @returns Adjusted breakdown with trimmed removable chat tokens subtracted. 잘려 나간 채팅 토큰이 차감된 분류.
 */
export async function adjustBreakdownForTrimmedPlan(options: {
  breakdown: ContextTokenBreakdown;
  formated: readonly OpenAIChat[];
  keptIndexes: readonly number[];
  tokenizer: ChatTokenCounter;
}): Promise<ContextTokenBreakdown> {
  if (options.keptIndexes.length >= options.formated.length) {
    return options.breakdown;
  }
  const keptSet = new Set(options.keptIndexes);
  const trimmedChats: OpenAIChat[] = [];
  for (let index = 0; index < options.formated.length; index++) {
    if (keptSet.has(index)) continue;
    const chat = options.formated[index];
    if (chat.removable === true) {
      trimmedChats.push(chat);
    }
  }
  if (trimmedChats.length === 0) return options.breakdown;
  const trimmedTokens = await options.tokenizer.tokenizeChats(trimmedChats);
  if (!Number.isFinite(trimmedTokens) || trimmedTokens <= 0) {
    return options.breakdown;
  }
  return {
    ...options.breakdown,
    chat: Math.max(0, options.breakdown.chat - Math.round(trimmedTokens)),
  };
}

/**
 * Returns the total token count across all categories in a breakdown.
 * 컨텍스트 분류 내역의 전체 토큰 합계를 반환함.
 */
export function getContextBreakdownTotal(
  breakdown: ContextTokenBreakdown,
): number {
  return (
    Math.max(0, breakdown.prompt) +
    Math.max(0, breakdown.persona) +
    Math.max(0, breakdown.description) +
    Math.max(0, breakdown.lorebook) +
    Math.max(0, breakdown.memory) +
    Math.max(0, breakdown.chat)
  );
}

/**
 * Formats a token count compactly (e.g. 36929 -> "36.9k", 842 -> "842").
 * 토큰 수를 축약 형식으로 포맷함 (예: 36929 -> "36.9k", 842 -> "842").
 */
export function formatCompactTokenCount(tokens: number): string {
  const safe = Math.max(0, Math.round(tokens));
  if (safe >= 1000) {
    return `${(safe / 1000).toFixed(1)}k`;
  }
  return safe.toLocaleString();
}

/**
 * Computes normalized bar segments (0..100%) for rendering the stacked usage bar.
 * 누적 진행 막대 렌더링용 정규화 세그먼트(0..100%)를 계산함.
 */
export function buildContextUsageSegments(
  breakdown: ContextTokenBreakdown,
  maxContext: number,
): ContextUsageSegment[] {
  const total = getContextBreakdownTotal(breakdown);
  const denominator = Math.max(maxContext, total, 1);

  return CONTEXT_CATEGORY_ORDER.map((key) => {
    const tokens = Math.max(0, Math.round(breakdown[key] ?? 0));
    return {
      key,
      tokens,
      percent: tokens > 0 ? (tokens / denominator) * 100 : 0,
      color: CONTEXT_CATEGORY_COLORS[key],
    };
  });
}

async function loadActivePreset(sql: ISqlStorage): Promise<PresetSettings> {
  const active = await sql.preset.active.get();
  let targetId: string | null = active?.id ?? null;
  if (!targetId) {
    const first = await sql.preset.list({ offset: 0, limit: 1 });
    targetId = first.at(0)?.id ?? null;
  }
  if (!targetId) return presetSchema.parse({});
  return await sql.preset.read(targetId, ...PRESET_SETTING_KEYS);
}

function collectStaticPromptTexts(
  preset: PresetSettings,
  settings: {
    jailbreakToggle: boolean;
    chainOfThought: boolean;
    additionalPrompt: string;
  },
  charFields: {
    systemPrompt?: string;
    replaceGlobalNote?: string;
    depth_prompt?: { depth: number; prompt: string };
  },
  chatNote: string,
): string[] {
  const texts: string[] = [];
  if (preset.promptTemplate && preset.promptTemplate.length > 0) {
    for (const card of preset.promptTemplate) {
      if (card.type === "jailbreak" && !settings.jailbreakToggle) continue;
      if (card.type === "cot" && !settings.chainOfThought) continue;
      if (card.type === "plain" || card.type === "jailbreak" || card.type === "cot") {
        let text = card.text ?? "";
        if (card.type === "plain" && card.type2 === "globalNote" && charFields.replaceGlobalNote) {
          text = charFields.replaceGlobalNote.replaceAll("{{original}}", text);
        }
        if (text.trim()) texts.push(text);
      } else if (card.type === "chatML" && card.text?.trim()) {
        texts.push(card.text);
      } else if (card.type === "authornote") {
        const noteText = chatNote.trim() || card.defaultText?.trim() || "";
        if (noteText) texts.push(noteText);
      }
    }
  } else {
    const mainPrompt =
      charFields.systemPrompt?.replaceAll("{{original}}", preset.mainPrompt) ||
      preset.mainPrompt;
    if (mainPrompt?.trim()) texts.push(mainPrompt);
    if (settings.additionalPrompt?.trim() && preset.promptPreprocess) {
      texts.push(settings.additionalPrompt);
    }
    if (settings.jailbreakToggle && preset.jailbreak?.trim()) {
      texts.push(preset.jailbreak);
    }
    const globalNote =
      charFields.replaceGlobalNote?.replaceAll("{{original}}", preset.globalNote) ||
      preset.globalNote;
    if (globalNote?.trim()) texts.push(globalNote);
    if (chatNote.trim()) texts.push(chatNote);
  }

  if (charFields.depth_prompt?.prompt?.trim()) {
    texts.push(charFields.depth_prompt.prompt);
  }
  return texts;
}

function collectMemoryTexts(
  chatData: Partial<Pick<ChatFields, "supaMemoryData" | "hypaV2Data" | "hypaV3Data">>,
): string[] {
  const texts: string[] = [];
  if (chatData.hypaV3Data?.summaries?.length) {
    for (const summary of chatData.hypaV3Data.summaries) {
      if (summary.text?.trim()) {
        texts.push(summary.text);
      }
    }
    return texts;
  }
  if (chatData.hypaV2Data?.mainChunks?.length) {
    for (const chunk of chatData.hypaV2Data.mainChunks) {
      if (chunk.text?.trim()) {
        texts.push(chunk.text);
      }
    }
    return texts;
  }
  if (chatData.supaMemoryData?.trim()) {
    texts.push(chatData.supaMemoryData);
  }
  return texts;
}

function matchLorebookEntries(
  entries: readonly loreBook[],
  recentTextLower: string,
): string[] {
  const matched: string[] = [];
  for (const entry of entries) {
    if (!entry || entry.mode === "folder" || !entry.content?.trim()) continue;
    if (entry.alwaysActive) {
      matched.push(entry.content);
      continue;
    }
    if (!entry.key?.trim() || !recentTextLower) continue;
    const keys = entry.key
      .split(",")
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean);
    if (keys.some((k) => recentTextLower.includes(k))) {
      matched.push(entry.content);
    }
  }
  return matched;
}

interface AnchorMessageLike {
  role: string;
  data?: string;
  disabled?: boolean | "allBefore";
  generationInfo?: {
    contextBreakdown?: ContextTokenBreakdown;
    maxContext?: number;
  };
}

/**
 * Finds the most recent assistant message with an exact context breakdown matching `maxContext`.
 * `maxContext`가 일치하는 실측 컨텍스트 분류를 가진 가장 최근 어시스턴트 메시지를 찾음.
 *
 * @param messages - Ordered chat messages page. 정렬된 채팅 메시지 페이지.
 * @param maxContext - Active maximum context token limit. 현재 최대 컨텍스트 토큰 한도.
 * @returns Anchor index and breakdown, or `null` if none found. 기준 인덱스와 분류 또는 없으면 `null`.
 */
function findLatestBreakdownAnchor(
  messages: ReadonlyArray<AnchorMessageLike>,
  maxContext: number,
): { index: number; breakdown: ContextTokenBreakdown } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.disabled === "allBefore") return null;
    const info = msg.generationInfo;
    if (
      msg.role === "char" &&
      info?.contextBreakdown &&
      info.maxContext === maxContext
    ) {
      return { index: i, breakdown: info.contextBreakdown };
    }
  }
  return null;
}

/**
 * Sums tokenized lengths of enabled non-empty messages from `startIndex` to the end.
 * `startIndex`부터 끝까지 활성화된 비어 있지 않은 메시지의 토큰 수를 합산함.
 *
 * @param messages - Ordered chat messages page. 정렬된 채팅 메시지 페이지.
 * @param startIndex - First index to tokenize. 토크나이징 시작 인덱스.
 * @param tokenizeText - Async text tokenizer. 비동기 텍스트 토크나이저.
 * @param signal - Optional abort signal. 선택적 중단 시그널.
 * @returns Total added tokens, or `null` if aborted. 추가 토큰 합계 또는 중단 시 `null`.
 */
async function sumMessageTokensFrom(
  messages: ReadonlyArray<AnchorMessageLike>,
  startIndex: number,
  tokenizeText: (text: string) => Promise<number>,
  signal?: AbortSignal,
): Promise<number | null> {
  let addedTokens = 0;
  for (let i = startIndex; i < messages.length; i++) {
    if (signal?.aborted) return null;
    const msg = messages[i];
    if (msg.disabled === true || !msg.data?.trim()) continue;
    const count = await tokenizeText(msg.data);
    if (Number.isFinite(count) && count > 0) {
      addedTokens += Math.round(count) + 4;
    }
  }
  return addedTokens;
}

/**
 * Extends the most recent assistant message's exact context breakdown with
 * subsequent messages (e.g. newly appended user turns) so live usage stays
 * consistent instead of falling back to unparsed CBS heuristics.
 * 가장 최근 어시스턴트 메시지의 실측 컨텍스트 분류에 이후 추가된 메시지(예: 새 유저 턴)의
 * 토큰을 반영해, 미파싱 CBS 추정으로 급변하지 않고 일관된 실시간 사용량을 유지함.
 *
 * @param options - Messages page, context limits, and tokenizer. 메시지 페이지·컨텍스트 한도·토크나이저.
 * @returns Updated breakdown result, or `null` when no matching anchor breakdown exists. 갱신된 분류 결과 또는 기준 분류가 없으면 `null`.
 */
export async function estimateFromLatestBreakdownAnchor(options: {
  messages: ReadonlyArray<AnchorMessageLike>;
  maxContext: number;
  maxResponse: number;
  tokenizeText: (text: string) => Promise<number>;
  signal?: AbortSignal;
}): Promise<LiveContextUsageResult | null> {
  const { messages, maxContext, maxResponse, tokenizeText, signal } = options;
  const anchor = findLatestBreakdownAnchor(messages, maxContext);
  if (!anchor) return null;
  const reservedOutputTokens = Math.max(0, Math.round(maxResponse));
  if (anchor.index === messages.length - 1) {
    return {
      breakdown: anchor.breakdown,
      maxContext,
      reservedOutputTokens,
      source: "exact",
    };
  }

  const addedTokens = await sumMessageTokensFrom(
    messages,
    anchor.index,
    tokenizeText,
    signal,
  );
  if (addedTokens === null) return null;

  const { breakdown } = anchor;
  const nonChatTokens =
    Math.max(0, breakdown.prompt) +
    Math.max(0, breakdown.persona) +
    Math.max(0, breakdown.description) +
    Math.max(0, breakdown.lorebook) +
    Math.max(0, breakdown.memory);
  const chatBudget = Math.max(0, maxContext - nonChatTokens - maxResponse);
  const nextChat = Math.min(
    Math.max(breakdown.chat, chatBudget),
    breakdown.chat + addedTokens,
  );

  return {
    breakdown: { ...breakdown, chat: Math.round(nextChat) },
    maxContext,
    reservedOutputTokens,
    source: "estimated",
  };
}

/**
 * Estimates live context usage for the active character and chat with bounded memory usage.
 * Uses exact recorded breakdown from the latest assistant message when still up to date,
 * otherwise computes a side-effect-free estimate by paginating recent messages backwards.
 *
 * 한국어: 활성 캐릭터와 채팅의 실시간 컨텍스트 사용량을 제한된 메모리로 계산함.
 * 최신 어시스턴트 메시지에 유효한 실측 분류가 있으면 재사용하고, 없으면 최근 메시지를 역순 페이징해 추정함.
 */
export async function estimateLiveContextUsage(
  chaId: string,
  chatId: string,
  signal?: AbortSignal,
): Promise<LiveContextUsageResult | null> {
  if (!chaId || !chatId || chaId === "§playground") return null;

  const sql = await getSqlStorage();
  if (signal?.aborted) return null;

  const [preset, firstPage] = await Promise.all([
    loadActivePreset(sql),
    sql.message.page(chatId, undefined, 25),
  ]);
  if (signal?.aborted) return null;

  const maxContext = Math.max(0, preset.maxContext || 0);
  if (maxContext <= 0) return null;

  const maxResponse = Math.max(0, preset.maxResponse || 0);
  const latestMessage = firstPage.messages.at(-1);
  if (
    latestMessage?.role === "char" &&
    latestMessage.generationInfo?.contextBreakdown &&
    latestMessage.generationInfo.maxContext === maxContext
  ) {
    return {
      breakdown: latestMessage.generationInfo.contextBreakdown,
      maxContext,
      reservedOutputTokens: Math.round(maxResponse),
      source: "exact",
    };
  }

  const { tokenize } = await import("src/ts/tokenizer/tokenizer");
  if (signal?.aborted) return null;

  const anchored = await estimateFromLatestBreakdownAnchor({
    messages: firstPage.messages,
    maxContext,
    maxResponse,
    tokenizeText: tokenize,
    signal,
  });
  if (anchored) return anchored;

  const [settings, charFields, chatFields, activePersona] = await Promise.all([
    sql.setting.getMany([
      "jailbreakToggle",
      "chainOfThought",
      "additionalPrompt",
      "hypaV3Presets",
      "hypaV3PresetId",
    ]),
    sql.character.read(
      chaId,
      "type",
      "desc",
      "personality",
      "scenario",
      "exampleMessage",
      "firstMessage",
      "alternateGreetings",
      "globalLore",
      "systemPrompt",
      "replaceGlobalNote",
      "depth_prompt",
    ),
    sql.chat.read(
      chatId,
      "id",
      "note",
      "localLore",
      "bindedPersona",
      "fmIndex",
      "supaMemoryData",
      "hypaV2Data",
      "hypaV3Data",
    ),
    loadActivePersona(sql),
  ]);
  if (signal?.aborted) return null;

  const countTexts = async (texts: string[]): Promise<number> => {
    const joined = texts.filter((t) => t.trim().length > 0).join("\n\n");
    if (!joined) return 0;
    const tokens = await tokenize(joined);
    return Number.isFinite(tokens) && tokens > 0 ? Math.round(tokens) : 0;
  };

  let personaPrompt = activePersona?.personaPrompt ?? "";
  if (chatFields.bindedPersona) {
    try {
      const bound = await sql.persona.read(chatFields.bindedPersona);
      if (bound?.personaPrompt !== undefined) {
        personaPrompt = bound.personaPrompt;
      }
    } catch {
      // Fall back to active persona if bound persona no longer exists.
    }
  }

  const promptTexts = collectStaticPromptTexts(
    preset,
    {
      jailbreakToggle: settings.jailbreakToggle ?? false,
      chainOfThought: settings.chainOfThought ?? false,
      additionalPrompt: settings.additionalPrompt ?? "",
    },
    charFields,
    chatFields.note ?? "",
  );

  const descriptionTexts = [
    charFields.desc ?? "",
    charFields.personality ?? "",
    charFields.scenario ?? "",
    charFields.exampleMessage ?? "",
  ];

  const recentScanText = firstPage.messages
    .slice(-10)
    .map((msg) => msg.data ?? "")
    .join("\n")
    .toLowerCase();

  const loreTexts = matchLorebookEntries(
    [...(charFields.globalLore ?? []), ...(chatFields.localLore ?? [])],
    recentScanText,
  );
  const memoryTexts = collectMemoryTexts(chatFields);

  const [promptTokens, personaTokens, descriptionTokens, lorebookTokens, rawMemoryTokens] =
    await Promise.all([
      countTexts(promptTexts),
      countTexts([personaPrompt]),
      countTexts(descriptionTexts),
      countTexts(loreTexts),
      countTexts(memoryTexts),
    ]);
  if (signal?.aborted) return null;

  let memoryTokens = rawMemoryTokens;
  if (chatFields.hypaV3Data?.summaries.length) {
    const hypaPreset = settings.hypaV3Presets?.[settings.hypaV3PresetId ?? 0];
    const ratio = hypaPreset?.settings.memoryTokensRatio;
    if (typeof ratio === "number" && Number.isFinite(ratio) && ratio > 0) {
      memoryTokens = Math.min(memoryTokens, Math.floor(maxContext * ratio));
    }
  }

  const nonChatTokens =
    promptTokens +
    personaTokens +
    descriptionTokens +
    lorebookTokens +
    memoryTokens;
  const chatBudget = Math.max(0, maxContext - nonChatTokens - maxResponse);

  let chatTokens = 0;
  let currentPage = firstPage;
  let pageCount = 0;
  const MAX_PAGES = 10;
  let stopWalking = false;

  if (currentPage.messages.length === 0) {
    const fmIndex = chatFields.fmIndex ?? -1;
    const greeting =
      fmIndex >= 0
        ? (charFields.alternateGreetings?.[fmIndex] ?? charFields.firstMessage ?? "")
        : (charFields.firstMessage ?? "");
    if (greeting.trim()) {
      chatTokens = await countTexts([greeting]);
    }
  } else if (chatBudget > 0) {
    while (!stopWalking && pageCount < MAX_PAGES) {
      for (let i = currentPage.messages.length - 1; i >= 0; i--) {
        if (signal?.aborted) return null;
        const msg = currentPage.messages[i];
        if (msg.disabled === "allBefore") {
          stopWalking = true;
          break;
        }
        if (msg.disabled === true || !msg.data?.trim()) continue;
        const msgTokens = (await tokenize(msg.data)) + 4;
        if (chatTokens + msgTokens > chatBudget) {
          stopWalking = true;
          break;
        }
        chatTokens += msgTokens;
      }
      if (stopWalking || !currentPage.hasMore || currentPage.offset <= 0) {
        break;
      }
      pageCount++;
      currentPage = await sql.message.page(chatId, currentPage.offset, 40);
    }
  }

  if (signal?.aborted) return null;

  return {
    breakdown: {
      prompt: promptTokens,
      persona: personaTokens,
      description: descriptionTokens,
      lorebook: lorebookTokens,
      memory: memoryTokens,
      chat: Math.round(chatTokens),
    },
    maxContext,
    reservedOutputTokens: Math.max(0, Math.round(maxResponse)),
    source: "estimated",
  };
}
