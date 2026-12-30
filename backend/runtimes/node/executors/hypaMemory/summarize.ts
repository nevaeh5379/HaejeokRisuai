import { z } from "zod";
import type { HypaAction, HypaConfig } from "./types.ts";
import { buildSummaryMessages, sanitizeSummaryText } from "./summaryText.ts";
import { fetchJson } from "./embeddings.ts";

const clientResponseSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), text: z.string() }),
  z.strictObject({ ok: z.literal(false), error: z.string() }),
]);

/** Client summarization response contract. 클라이언트 요약 응답 계약. */
type ClientResponse = z.infer<typeof clientResponseSchema>;

const completionResponseSchema = z.strictObject({
  choices: z.array(z.strictObject({ text: z.string() })),
});

type CompletionResponse = z.infer<typeof completionResponseSchema>;

const DEFAULT_SUPA_PROMPT =
  "[Summarize the ongoing role story, It must also remove redundancy and unnecessary text and content from the output.]\n";
const DEFAULT_LEGACY_PROMPT =
  "[Summarize the ongoing role story, It must also remove redundancy and unnecessary text and content from the output to reduce tokens for gpt3 and other sublanguage models]\n";
const SUPA_COMPLETION_MODELS: Record<string, string> = {
  curie: "text-curie-001",
  instruct35: "gpt-3.5-turbo-instruct",
};

/** Parses a client action response with its boundary schema. 경계 스키마로 클라이언트 동작 응답을 파싱하는 함수. */
function parseClientResponse(value: unknown): ClientResponse {
  return clientResponseSchema.parse(value);
}

/** Strips thought blocks from a summary and trims it. 요약에서 사고 블록을 제거하고 정리하는 함수. */
function stripThoughtBlocks(text: string): string {
  return text
    .replace(/<Thoughts>[\s\S]*?<\/Thoughts>/g, "")
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .trim();
}

/** Summarizes text through the client summarize action. 클라이언트 요약 동작을 통해 텍스트를 요약하는 제너레이터. */
export async function* summarizeTextWithClient(
  text: string,
  prompt: string,
): AsyncGenerator<HypaAction, string, unknown> {
  await Promise.resolve();
  const built = buildSummaryMessages(prompt, text);
  const result = yield {
    type: "summarize",
    messages: built.messages,
    parseContents: built.parseContents,
  };
  const response = parseClientResponse(result);
  if (!response.ok) {
    throw new Error(response.error || "Empty summary returned");
  }
  if (!response.text.trim()) {
    throw new Error("Empty summary returned");
  }
  const output = stripThoughtBlocks(response.text.trim());
  if (!output) {
    throw new Error("Empty summary after removing thoughts content");
  }
  return output;
}

/** Reads the first completion text from an OpenAI-style response. OpenAI 스타일 응답에서 첫 완료 텍스트를 읽는 함수. */
function readCompletionText(data: CompletionResponse): string {
  return data.choices.at(0)?.text.trim() ?? "";
}

/** Requests a direct OpenAI completion summary. OpenAI 완료 요청으로 직접 요약을 생성하는 함수. */
async function directV2Summary(
  text: string,
  config: HypaConfig,
): Promise<string> {
  const prompt = config.supaMemoryPrompt || DEFAULT_SUPA_PROMPT;
  const promptbody = `${text}\n\n${prompt}\n\nOutput:`;
  const model =
    SUPA_COMPLETION_MODELS[config.supaModelType] ?? "text-davinci-003";
  const data = await fetchJson(
    "https://api.openai.com/v1/completions",
    completionResponseSchema,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.supaMemoryKey || ""}`,
      },
      body: JSON.stringify({
        model,
        prompt: promptbody,
        max_tokens: 600,
        temperature: 0,
      }),
    },
  );
  const result = readCompletionText(data);
  if (!result) throw new Error("SupaMemory: HTTP: empty completion");
  return result;
}

/** Runs the client distilbart summarization action. 클라이언트 distilbart 요약 동작을 실행하는 제너레이터. */
async function* runDistilBart(
  text: string,
): AsyncGenerator<HypaAction, string, unknown> {
  await Promise.resolve();
  const result = yield { type: "distilbart", text };
  const response = parseClientResponse(result);
  if (!response.ok) {
    throw new Error(response.error || "DistilBART summarization failed");
  }
  return response.text;
}

/** Summarizes text with the v2 model strategy. v2 모델 전략으로 텍스트를 요약하는 제너레이터. */
export async function* summarizeV2(
  text: string,
  config: HypaConfig,
): AsyncGenerator<HypaAction, string, unknown> {
  if (config.supaModelType === "distilbart") {
    return yield* runDistilBart(text);
  }
  if (config.supaModelType === "subModel") {
    const prompt = config.supaMemoryPrompt || DEFAULT_SUPA_PROMPT;
    return yield* summarizeTextWithClient(text, prompt);
  }
  return await directV2Summary(text, config);
}

/** Summarizes text with the legacy model strategy. 레거시 모델 전략으로 텍스트를 요약하는 제너레이터. */
export async function* summarizeLegacy(
  text: string,
  config: HypaConfig,
): AsyncGenerator<HypaAction, string, unknown> {
  if (config.supaModelType === "distilbart") {
    return yield* runDistilBart(text);
  }
  const prompt = config.supaMemoryPrompt || DEFAULT_LEGACY_PROMPT;
  if (config.supaModelType === "subModel") {
    return yield* summarizeTextWithClient(text, prompt);
  }
  return await directV2Summary(text, {
    ...config,
    supaMemoryPrompt: prompt,
  });
}

/** Summarizes v3 chats with the configured prompt. 설정된 프롬프트로 v3 채팅을 요약하는 제너레이터. */
export async function* summarizeV3(
  chats: { role: string; content: string }[],
  settings: {
    reSummarizationPrompt: string;
    summarizationPrompt: string;
  },
  isResummarize = false,
): AsyncGenerator<HypaAction, string, unknown> {
  const configured = isResummarize
    ? settings.reSummarizationPrompt
    : settings.summarizationPrompt;
  const fallback = isResummarize
    ? "Re-summarize this summaries."
    : "[Summarize the ongoing role story, It must also remove redundancy and unnecessary text and content from the output.]";
  const prompt = configured.trim() || fallback;
  const text = chats
    .map((chat) => `${chat.role}: ${sanitizeSummaryText(chat.content)}`)
    .join("\n");
  return yield* summarizeTextWithClient(text, prompt);
}