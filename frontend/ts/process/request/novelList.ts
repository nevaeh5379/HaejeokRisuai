import { z } from "zod";
import { defaultAIN } from "@risuai/protocol/domain/providerDefaults.ts";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { globalFetch } from "../../core/globalApi.svelte";
import { LLMFormat } from "../../model/modellist";

import {
  DEFAULT_NOVELLIST_API_URL,
  buildNovelListRequestBody,
  type NovelListRequestBody,
} from "@risuai/chat-core/novelListProvider.ts";
import type { JsonObject } from "@risuai/protocol/json.ts";
import { stringlizeAINChat, unstringlizeAIN } from "../chat/stringlize";
import { resolveRequestCharacter } from "./requestContext";
import type {
  RequestDataArgumentExtended,
  requestDataResponse,
} from "./requestContracts";
import { tryExecuteNodeProviderTransport } from "./nodeProviderExecutor";
import { applyAdditionalParameters, getAdditionalParameters } from "./shared";
import { readPresetFields } from "./openAI/shared";

const novelListResponseSchema = z.object({
  error: z.json().optional(),
  data: z.json().optional(),
});

function stringifyUnknown(value: unknown): string | undefined {
  const serialized: unknown = JSON.stringify(value);
  return typeof serialized === "string" ? serialized : undefined;
}

async function readNovelListConfig() {
  const sql = await getSqlStorage();
  const [settings, preset] = await Promise.all([
    sql.setting.getMany(["novellistAPI"]),
    readPresetFields(["temperature", "ainconfig"]),
  ]);
  return {
    authKey: settings.novellistAPI ?? "",
    presetTemperature: preset?.temperature ?? 80,
    sampler: preset?.ainconfig ?? defaultAIN,
  };
}

async function prepareNovelListRequest(
  arg: RequestDataArgumentExtended,
  config: Awaited<ReturnType<typeof readNovelListConfig>>,
) {
  const currentChar = await resolveRequestCharacter(arg);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${config.authKey}`,
    "Content-Type": "application/json",
  };
  const requestBody: NovelListRequestBody & JsonObject = {
    ...buildNovelListRequestBody({
      text: await stringlizeAINChat(
        arg.formated,
        currentChar?.name ?? "",
        arg.continue ?? false,
        arg.triggerTarget,
      ),
      maxTokens: arg.maxTokens,
      temperature: arg.temperature ?? config.presetTemperature / 100,
      sampler: config.sampler,
      modelId: arg.aiModel,
      biasString: arg.biasString,
    }),
  };
  const sendBody = applyAdditionalParameters(
    requestBody,
    headers,
    await getAdditionalParameters(arg.aiModel),
  );
  return { currentChar, headers, sendBody };
}

async function executeNovelListRequest(
  arg: RequestDataArgumentExtended,
  headers: Record<string, string>,
  sendBody: NovelListRequestBody & JsonObject,
) {
  const url = arg.customURL ?? DEFAULT_NOVELLIST_API_URL;
  const remoteTransport =
    !arg.customURL && arg.modelInfo.format === LLMFormat.NovelList
      ? await tryExecuteNodeProviderTransport(
          LLMFormat.NovelList,
          { body: sendBody, headers },
          arg.abortSignal,
        )
      : null;
  return (
    remoteTransport ??
    (await globalFetch(url, {
      method: "POST",
      headers,
      body: sendBody,
      chatId: arg.chatId,
      abortSignal: arg.abortSignal,
    }))
  );
}

function parseNovelListError(responseData: unknown): string | null {
  const parsed = novelListResponseSchema.safeParse(responseData);
  const error = parsed.success ? parsed.data.error : undefined;
  if (typeof error === "string" && error) {
    return error.replace("token", "api key");
  }
  return null;
}

function extractNovelListText(responseData: unknown): string | undefined {
  const parsed = novelListResponseSchema.safeParse(responseData);
  const payload = parsed.success ? parsed.data.data : undefined;
  const result = Array.isArray(payload) ? payload.at(0) : undefined;
  return typeof result === "string" ? result : undefined;
}

function parseNovelListResult(
  response: Awaited<ReturnType<typeof executeNovelListRequest>>,
): { ok: true; result: string } | { ok: false; result: string } {
  const responseData: unknown = response.data;
  if (!response.ok) {
    const errorMessage =
      typeof responseData === "string"
        ? responseData
        : (stringifyUnknown(responseData) ?? "Unknown error");
    return { ok: false, result: errorMessage };
  }

  const error = parseNovelListError(responseData);
  if (error !== null) return { ok: false, result: error };

  const result = extractNovelListText(responseData);
  if (result === undefined) {
    return {
      ok: false,
      result:
        stringifyUnknown(responseData) ?? "Invalid NovelList response",
    };
  }
  return { ok: true, result };
}

export async function requestNovelList(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const config = await readNovelListConfig();
  const { currentChar, headers, sendBody } = await prepareNovelListRequest(
    arg,
    config,
  );

  if (arg.previewBody) {
    return {
      type: "success",
      result: JSON.stringify({
        url: arg.customURL ?? DEFAULT_NOVELLIST_API_URL,
        body: sendBody,
        headers,
      }),
    };
  }

  const response = await executeNovelListRequest(arg, headers, sendBody);
  const parsed = parseNovelListResult(response);
  if (!parsed.ok) {
    return { type: "fail", result: parsed.result };
  }
  const unstr = await unstringlizeAIN(
    parsed.result,
    arg.formated,
    currentChar?.name ?? "",
    arg.triggerTarget,
  );
  return {
    type: "multiline",
    result: unstr,
  };
}
