import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { alertError } from "src/ts/gui/alert";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import { HypaProcesser } from "./hypamemory";
import * as m from "src/paraglide/messages";
import type { ChatTokenizer } from "src/ts/tokenizer/tokenizer";

const maxRecentChatQuery = 4;
const DOCUMENT_PREFIX = "search_document: ";
const SEARCH_QUERY_PREFIX = "search_query: ";

interface HanuraiSettings {
  split: boolean;
  tokens: number;
}

async function loadHanuraiSettings(): Promise<HanuraiSettings> {
  const sql = await getSqlStorage();
  const {
    hanuraiSplit: hanuraiSplitSetting,
    hanuraiTokens: hanuraiTokensSetting,
  } = await sql.setting.getMany(["hanuraiSplit", "hanuraiTokens"]);

  return {
    split: hanuraiSplitSetting ?? false,
    tokens: hanuraiTokensSetting ?? 1000,
  };
}

/**
 * Splits document content into trimmed pieces, honoring the split setting.
 * split 설정에 따라 문서 내용을 트림된 조각들로 나눕니다.
 */
function splitDocumentTexts(content: string, hanuraiSplit: boolean): string[] {
  if (!hanuraiSplit) return [content];
  return content
    .split("\n\n")
    .map((piece) => piece.trim())
    .filter((piece) => piece.length > 0);
}

function collectHanuraiTexts(
  chats: OpenAIChat[],
  hanuraiSplit: boolean,
): string[] {
  const queryStartIndex = chats.length - maxRecentChatQuery;
  const addTexts: string[] = [];
  for (let index = 0; index < chats.length; index++) {
    if (queryStartIndex < index) continue;

    const content = chats[index].content.trim();
    if (!content) continue;

    for (const piece of splitDocumentTexts(content, hanuraiSplit)) {
      addTexts.push(DOCUMENT_PREFIX + piece);
    }
  }
  return addTexts;
}

async function scoreRecentChats(
  processer: HypaProcesser,
  chats: OpenAIChat[],
): Promise<[string, number][]> {
  const scoredResults: { [key: string]: number } = {};
  for (let i = 1; i < maxRecentChatQuery; i++) {
    const chatIndex = chats.length - i;
    if (chatIndex < 0) continue;
    const chat = chats[chatIndex];
    if (!chat.content) continue;

    const scoredArray = await processer.similaritySearchScored(
      SEARCH_QUERY_PREFIX + chat.content,
    );
    const weight = 1 / i;
    for (const result of scoredArray) {
      const key = result[0];
      const weightedScore = result[1] * weight;
      scoredResults[key] = (scoredResults[key] || 0) + weightedScore;
    }
  }

  return Object.entries(scoredResults).sort((a, b) => b[1] - a[1]);
}

interface TokenBudget {
  tokens: number;
  maxContextTokens: number;
}

/**
 * Removes leading chats until the token budget fits, reporting the adjusted
 * token count and whether the chat history can be used at all.
 * 토큰 예산에 맞을 때까지 앞쪽 채팅을 제거하고, 조정된 토큰 수와 채팅
 * 기록을 사용할 수 있는지 여부를 반환합니다.
 */
async function fitChatsToContext(
  chats: OpenAIChat[],
  tokenizer: ChatTokenizer,
  currentTokens: number,
  limits: { maxContextTokens: number; hanuraiTokens: number },
): Promise<{ fits: boolean; tokens: number }> {
  let tokens = currentTokens + limits.hanuraiTokens;

  if (tokens > limits.maxContextTokens) {
    const chatTokenCounts = await tokenizer.tokenizeChatsDetailed(chats);
    let removeCount = 0;
    while (tokens > limits.maxContextTokens && removeCount < chats.length) {
      tokens -= chatTokenCounts[removeCount];
      removeCount += 1;
    }
    if (tokens > limits.maxContextTokens) {
      void alertError(
        m.errors_toomuchtoken() + "\n\nRequired Tokens: " + tokens,
      );
      return { fits: false, tokens };
    }
    if (removeCount > 0) chats.splice(0, removeCount);
  }

  return { fits: true, tokens: tokens - limits.hanuraiTokens };
}

/**
 * Builds memory candidates from scored results, skipping texts already
 * present in the chat history.
 * 점수된 결과에서 메모리 후보를 만들며 채팅 기록에 이미 있는 텍스트는
 * 건너뜁니다.
 */
function buildCandidateChats(
  vectorResult: [string, number][],
  existingContents: Set<string>,
): { texts: string[]; chats: OpenAIChat[] } {
  const candidateTexts: string[] = [];
  const candidateChats: OpenAIChat[] = [];
  for (const [rawKey] of vectorResult) {
    // the index stores "search_document: <text>"; compare the bare text.
    const content = rawKey.startsWith(DOCUMENT_PREFIX)
      ? rawKey.slice(DOCUMENT_PREFIX.length)
      : rawKey;
    if (content && !existingContents.has(content)) {
      candidateTexts.push(content);
      candidateChats.push({
        role: "system" as const,
        memo: "supaMemory",
        content,
      });
    }
  }

  return { texts: candidateTexts, chats: candidateChats };
}

/**
 * Picks candidate texts that fit into the remaining token budget.
 * 남은 토큰 예산에 맞는 후보 텍스트를 선택합니다.
 */
async function selectCandidateTexts(
  candidateTexts: string[],
  candidateChats: OpenAIChat[],
  tokenizer: ChatTokenizer,
  budget: TokenBudget,
): Promise<{ texts: string[]; tokens: number }> {
  const candidateTokenCounts =
    await tokenizer.tokenizeChatsDetailed(candidateChats);
  const resultTexts: string[] = [];
  let tokens = budget.tokens;
  for (let i = 0; i < candidateTexts.length; i++) {
    const tokenized = candidateTokenCounts[i] + 2;
    tokens += tokenized;
    if (tokens >= budget.maxContextTokens) {
      tokens -= tokenized;
      break;
    }
    resultTexts.push(candidateTexts[i]);
  }

  return { texts: resultTexts, tokens };
}

export async function hanuraiMemory(
  chats: OpenAIChat[],
  arg: {
    currentTokens: number;
    maxContextTokens: number;
    tokenizer: ChatTokenizer;
    serverIndexId?: string;
  },
) {
  const settings = await loadHanuraiSettings();
  const processer = new HypaProcesser(
    "auto",
    undefined,
    arg.serverIndexId ? `hanurai:${arg.serverIndexId}` : undefined,
  );
  const addTexts = collectHanuraiTexts(chats, settings.split);
  if (!(await processer.prepareServerTextIndex(addTexts))) {
    await processer.addText(addTexts);
  }

  const vectorResult = await scoreRecentChats(processer, chats);

  const fit = await fitChatsToContext(chats, arg.tokenizer, arg.currentTokens, {
    maxContextTokens: arg.maxContextTokens,
    hanuraiTokens: settings.tokens,
  });
  if (!fit.fits) return false;

  const existingContents = new Set<string>();
  for (const chat of chats) {
    const content = chat.content.trim();
    if (content) existingContents.add(content);
  }

  const candidates = buildCandidateChats(vectorResult, existingContents);
  const selected = await selectCandidateTexts(
    candidates.texts,
    candidates.chats,
    arg.tokenizer,
    { tokens: fit.tokens, maxContextTokens: arg.maxContextTokens },
  );

  chats.unshift({
    role: "system",
    memo: "supaMemory",
    content: selected.texts.join("\n\n"),
  });
  return {
    tokens: selected.tokens,
    chats,
  };
}