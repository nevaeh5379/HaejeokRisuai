import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { alertError } from "src/ts/gui/alert";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import { HypaProcesser } from "./hypamemory";
import * as m from "src/paraglide/messages";
import type { ChatTokenizer } from "src/ts/tokenizer/tokenizer";

const maxRecentChatQuery = 4;
const DOCUMENT_PREFIX = "search_document: ";
export async function hanuraiMemory(
  chats: OpenAIChat[],
  arg: {
    currentTokens: number;
    maxContextTokens: number;
    tokenizer: ChatTokenizer;
    serverIndexId?: string;
  },
) {
  const sql = await getSqlStorage();
  const { hanuraiSplit: hanuraiSplitSetting, hanuraiTokens: hanuraiTokensSetting } =
    await sql.setting.getMany(["hanuraiSplit", "hanuraiTokens"]);
  const hanuraiSplit = hanuraiSplitSetting ?? false;
  const hanuraiTokens = hanuraiTokensSetting ?? 1000;
  const tokenizer = arg.tokenizer;
  const processer = new HypaProcesser(
    "auto",
    undefined,
    arg.serverIndexId ? `hanurai:${arg.serverIndexId}` : undefined,
  );
  const addTexts: string[] = [];
  const queryStartIndex = chats.length - maxRecentChatQuery;
  for (let index = 0; index < chats.length; index++) {
    if (queryStartIndex < index) continue;

    const chat = chats[index];
    const content = chat?.content?.trim();
    if (!content) continue;

    if (hanuraiSplit) {
      const splited = content.split("\n\n");
      for (let s = 0; s < splited.length; s++) {
        const trimmedSplit = splited[s].trim();
        if (!trimmedSplit) continue;

        addTexts.push(DOCUMENT_PREFIX + trimmedSplit);
      }
    } else addTexts.push(DOCUMENT_PREFIX + content);
  }
  if (!(await processer.prepareServerTextIndex(addTexts))) {
    await processer.addText(addTexts);
  }

  const scoredResults: { [key: string]: number } = {};
  for (let i = 1; i < maxRecentChatQuery; i++) {
    const chat = chats[chats.length - i];
    if (!chat?.content) continue;

    const scoredArray = await processer.similaritySearchScored(
      "search_query: " + chat.content,
    );
    const weight = 1 / i;
    for (let s = 0; s < scoredArray.length; s++) {
      const result = scoredArray[s];
      const key = result[0];
      const weightedScore = result[1] * weight;
      scoredResults[key] = (scoredResults[key] || 0) + weightedScore;
    }
  }
  const vectorResult = Object.entries(scoredResults).sort(
    (a, b) => b[1] - a[1],
  );

  let tokens = arg.currentTokens + hanuraiTokens;

  if (tokens > arg.maxContextTokens) {
    const chatTokenCounts = await tokenizer.tokenizeChatsDetailed(chats);
    let removeCount = 0;
    while (tokens > arg.maxContextTokens && removeCount < chats.length) {
      tokens -= chatTokenCounts[removeCount];
      removeCount += 1;
    }
    if (tokens > arg.maxContextTokens) {
      alertError(
        m.errors_toomuchtoken() + "\n\nRequired Tokens: " + tokens,
      );
      return false;
    }
    if (removeCount > 0) chats.splice(0, removeCount);
  }

  tokens -= hanuraiTokens;

  const existingContents = new Set<string>();
  for (let i = 0; i < chats.length; i++) {
    const content = chats[i]?.content?.trim();
    if (content) existingContents.add(content);
  }

  const candidateTexts: string[] = [];
  const candidateChats: OpenAIChat[] = [];
  for (let i = 0; i < vectorResult.length; i++) {
    const rawKey = vectorResult[i][0];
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
  const candidateTokenCounts =
    await tokenizer.tokenizeChatsDetailed(candidateChats);
  const resultTexts: string[] = [];
  for (let i = 0; i < candidateTexts.length; i++) {
    const tokenized = candidateTokenCounts[i] + 2;
    tokens += tokenized;
    if (tokens >= arg.maxContextTokens) {
      tokens -= tokenized;
      break;
    }
    resultTexts.push(candidateTexts[i]);
  }
  chats.unshift({
    role: "system",
    memo: "supaMemory",
    content: resultTexts.join("\n\n"),
  });
  return {
    tokens,
    chats,
  };
}
