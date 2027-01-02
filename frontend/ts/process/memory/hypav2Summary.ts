import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { parseChatML } from "src/ts/parser/chatML";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import { requestChatData } from "../request/chatRequestOrchestrator";
import { globalFetch } from "src/ts/core/globalApi.svelte";
import { parseChoiceText } from "./apiResponse";
import { runSummarizer } from "../models/transformers";
import type { HypaGenerationContext } from "./nodeHypaMemory";

export interface SummaryOutcome {
  success: boolean;
  data: string;
}

export interface V2SummaryDb {
  supaModelType: string;
  supaMemoryPrompt: string;
  supaMemoryKey: string;
}

const DEFAULT_SUMMARY_PROMPT =
  "[Summarize the ongoing role story, It must also remove redundancy and unnecessary text and content from the output.]\n";

export async function readPresetFields<K extends keyof PresetFields>(
  keys: readonly [K, ...K[]],
  sql: ISqlStorage,
): Promise<(Pick<PresetFields, K> & { id: string }) | null> {
  const active = await sql.preset.active.get();
  if (active) {
    const fields = await active.get(...keys);
    return { ...fields, id: active.id };
  }
  const first = await sql.preset.list({ offset: 0, limit: 1 });
  if (first.length === 0) return null;
  const fields = await sql.preset.read(first[0].id, ...keys);
  return { ...fields, id: first[0].id };
}

async function loadSummaryDb(): Promise<V2SummaryDb> {
  const sql = await getSqlStorage();
  const { supaModelType, supaMemoryPrompt, supaMemoryKey } =
    await sql.setting.getMany([
      "supaModelType",
      "supaMemoryPrompt",
      "supaMemoryKey",
    ]);

  return {
    supaModelType: supaModelType ?? "none",
    supaMemoryPrompt: supaMemoryPrompt ?? "",
    supaMemoryKey: supaMemoryKey ?? "",
  };
}

function resolveCompletionModel(supaModelType: string): string {
  if (supaModelType === "curie") return "text-curie-001";
  if (supaModelType === "instruct35") return "gpt-3.5-turbo-instruct";
  return "text-davinci-003";
}

async function runDistilbartSummary(
  stringlizedChat: string,
): Promise<SummaryOutcome> {
  try {
    const sum = await runSummarizer(stringlizedChat);
    return { success: true, data: sum };
  } catch (error) {
    return {
      success: false,
      data: "SupaMemory: Summarizer: " + String(error),
    };
  }
}

async function runOpenAICompletionSummary(
  stringlizedChat: string,
  db: V2SummaryDb,
): Promise<SummaryOutcome> {
  const supaPrompt =
    db.supaMemoryPrompt === "" ? DEFAULT_SUMMARY_PROMPT : db.supaMemoryPrompt;
  const promptbody = stringlizedChat + "\n\n" + supaPrompt + "\n\nOutput:";

  const da = await globalFetch("https://api.openai.com/v1/completions", {
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + db.supaMemoryKey,
    },
    method: "POST",
    body: {
      model: resolveCompletionModel(db.supaModelType),
      prompt: promptbody,
      max_tokens: 600,
      temperature: 0,
    },
  });
  console.log("Using openAI instruct 3.5 for SupaMemory");

  try {
    if (!da.ok) {
      return {
        success: false,
        data: "SupaMemory: HTTP: " + JSON.stringify(da),
      };
    }

    const result = parseChoiceText(da.data);

    if (!result) {
      return {
        success: false,
        data: "SupaMemory: HTTP: " + JSON.stringify(da),
      };
    }

    return { success: true, data: result };
  } catch (error) {
    return {
      success: false,
      data: "SupaMemory: HTTP: " + error,
    };
  }
}

async function runSubModelSummary(
  stringlizedChat: string,
  db: V2SummaryDb,
  context: HypaGenerationContext,
): Promise<SummaryOutcome> {
  const sql = await getSqlStorage();
  const supaPrompt =
    db.supaMemoryPrompt === "" ? DEFAULT_SUMMARY_PROMPT : db.supaMemoryPrompt;
  const parsedPrompt = parseChatML(
    supaPrompt.replaceAll("{{slot}}", stringlizedChat),
  );
  const fallback: OpenAIChat[] = [
    {
      role: "user",
      content: stringlizedChat,
    },
    {
      role: "system",
      content: supaPrompt,
    },
  ];
  const promptbody: OpenAIChat[] = (parsedPrompt ?? fallback).map(
    (message) => ({
      ...message,
      memo: "supaPrompt",
    }),
  );
  const preset = await readPresetFields(["subModel"], sql);
  console.log(
    "Using submodel: ",
    preset?.subModel ?? "",
    "for supaMemory model",
  );
  const da = await requestChatData(
    {
      formated: promptbody,
      bias: {},
      useStreaming: false,
      noMultiGen: true,
      currentChar: context.currentChar,
      triggerTarget: context.chatTarget,
    },
    "memory",
  );
  if (
    da.type === "fail" ||
    da.type === "streaming" ||
    da.type === "multiline"
  ) {
    return {
      success: false,
      data:
        "SupaMemory: HTTP: " + (da.type === "fail" ? da.result : da.type),
    };
  }

  return { success: true, data: da.result };
}

/**
 * Summarizes the serialized chat with the configured SupaMemory model.
 * 설정된 SupaMemory 모델로 직렬화된 채팅을 요약함.
 */
export async function summary(
  stringlizedChat: string,
  context: HypaGenerationContext,
): Promise<SummaryOutcome> {
  const db = await loadSummaryDb();
  console.log("Summarizing");

  if (db.supaModelType === "distilbart") {
    return await runDistilbartSummary(stringlizedChat);
  }

  if (db.supaModelType === "subModel") {
    return await runSubModelSummary(stringlizedChat, db, context);
  }

  return await runOpenAICompletionSummary(stringlizedChat, db);
} // No, I am not going to touch any http API calls.