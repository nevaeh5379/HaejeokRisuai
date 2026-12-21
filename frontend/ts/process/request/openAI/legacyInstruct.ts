import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { DEFAULT_OPENAI_COMPLETIONS_URL } from "@risuai/chat-core/openAIProvider.ts";
import * as m from "src/paraglide/messages";
import { globalFetch } from "src/ts/core/globalApi.svelte";
import { LLMFormat } from "src/ts/model/modellist";

import type {
  RequestDataArgumentExtended,
  requestDataResponse,
} from "../requestContracts";
import { tryExecuteNodeProviderTransport } from "../nodeProviderExecutor";
import { applyAdditionalParameters, getAdditionalParameters } from "../shared";
import { openAICompletionResponseSchema } from "./schemas";
import { readPresetFields } from "./shared";

function getLegacyAuthor(role: string): string {
  switch (role) {
    case "user":
      return "User";
    case "assistant":
      return "Assistant";
    case "system":
      return "Instruction";
    default:
      return role;
  }
}

export function buildOpenAILegacyInstructPrompt(
  formated: RequestDataArgumentExtended["formated"],
): string {
  return (
    formated
      .filter((message) => message.content.trim())
      .map((message) => {
        if (message.role === "system") message.content = message.content.trim();
        const author = getLegacyAuthor(message.role);
        console.log(message.role + ":" + message.content);
        return `\n## ${author}\n${message.content.trim()}`;
      })
      .join("") + `\n## Response\n`
  );
}

type LegacyInstructBody = {
  model: string;
  prompt: string;
  max_tokens: number;
  temperature?: number;
  top_p: number;
  stop: string[];
  presence_penalty: number;
  frequency_penalty: number;
};

async function readLegacyPreset(
  sql: Awaited<ReturnType<typeof getSqlStorage>>,
) {
  return await readPresetFields(
    ["PresensePenalty", "frequencyPenalty"],
    sql,
  );
}

function buildLegacyBody(
  arg: RequestDataArgumentExtended,
  prompt: string,
  preset: Awaited<ReturnType<typeof readLegacyPreset>>,
): LegacyInstructBody {
  return {
    model: "gpt-3.5-turbo-instruct",
    prompt,
    max_tokens: arg.maxTokens,
    temperature: arg.temperature,
    top_p: 1,
    stop: ["User:", " User:", "user:", " user:"],
    presence_penalty:
      arg.PresensePenalty || (preset?.PresensePenalty ?? 70) / 100,
    frequency_penalty:
      arg.frequencyPenalty || (preset?.frequencyPenalty ?? 70) / 100,
  };
}

/**
 * Prepares or executes a legacy OpenAI completions request from the formatted chat prompt.
 *
 * 한국어: 형식화한 채팅 프롬프트로 기존 OpenAI completions 요청을 준비하거나 실행하는 함수.
 *
 * @param arg - Provider arguments, including custom URL and preview selection. / 사용자 URL·미리보기 선택을 포함한 제공자 인자.
 * @remarks
 * Preview returns final URL/headers/body without executing so Node illustration jobs can run independently.
 * 한국어: 미리보기는 실행 없이 최종 URL·헤더·본문을 반환해 Node 삽화 작업의 독립 실행을 지원.
 */
export async function requestOpenAILegacyInstruct(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const sql = await getSqlStorage();
  const [preset, openAIKey] = await Promise.all([
    readLegacyPreset(sql),
    sql.setting.get("openAIKey"),
  ]);
  const prompt = buildOpenAILegacyInstructPrompt(arg.formated);
  const initialBody = buildLegacyBody(arg, prompt, preset);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: "Bearer " + (arg.key ?? openAIKey ?? ""),
  };
  const body = applyAdditionalParameters(
    initialBody,
    headers,
    await getAdditionalParameters(arg.aiModel),
  );

  const requestURL = arg.customURL ?? DEFAULT_OPENAI_COMPLETIONS_URL;
  if (arg.previewBody) {
    return {
      type: "success",
      result: JSON.stringify({ url: requestURL, body, headers }),
    };
  }

  return await executeLegacyRequest(requestURL, body, headers, arg);
}

async function executeLegacyRequest(
  requestURL: string,
  body: LegacyInstructBody,
  headers: Record<string, string>,
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const remoteTransport =
    requestURL === DEFAULT_OPENAI_COMPLETIONS_URL &&
    arg.modelInfo.format === LLMFormat.OpenAILegacyInstruct
      ? await tryExecuteNodeProviderTransport(
          LLMFormat.OpenAILegacyInstruct,
          { body, headers },
          arg.abortSignal,
        )
      : null;
  const response =
    remoteTransport ??
    (await globalFetch(requestURL, {
      body,
      headers,
      chatId: arg.chatId,
      abortSignal: arg.abortSignal,
    }));

  if (!response.ok) {
    return {
      type: "fail",
      result: m.errors_httpError() + `${JSON.stringify(response.data)}`,
    };
  }

  const parsed = openAICompletionResponseSchema.safeParse(response.data);
  if (!parsed.success) {
    return {
      type: "fail",
      result: m.errors_httpError() + `${JSON.stringify(response.data)}`,
    };
  }
  const text = parsed.data.choices[0].text;
  return { type: "success", result: text.replace(/##\n/g, "") };
}
