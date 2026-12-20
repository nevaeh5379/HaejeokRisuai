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

export async function requestNovelList(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const formated = arg.formated;
  const sql = await getSqlStorage();
  const [settings, preset] = await Promise.all([
    sql.setting.getMany(["novellistAPI"]),
    (async () => {
      const active = await sql.preset.active.get();
      const targetId = active?.id ?? (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ?? null;
      if (!targetId) return null;
      const fields = await sql.preset.read(targetId, "temperature", "ainconfig");
      return { ...fields, id: targetId };
    })(),
  ]);
  const maxTokens = arg.maxTokens;
  const temperature = arg.temperature;
  const biasString = arg.biasString;
  const currentChar = await resolveRequestCharacter(arg);
  const aiModel = arg.aiModel;
  const auth_key = settings.novellistAPI ?? "";
  const presetTemperature = preset?.temperature ?? 80;
  const sampler = preset?.ainconfig ?? defaultAIN;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${auth_key}`,
    "Content-Type": "application/json",
  };

  let send_body: NovelListRequestBody & JsonObject = {
    ...buildNovelListRequestBody({
      text: await stringlizeAINChat(
        formated,
        currentChar?.name ?? "",
        arg.continue ?? false,
        arg.triggerTarget,
      ),
      maxTokens,
      temperature: temperature ?? presetTemperature / 100,
      sampler: sampler,
      modelId: aiModel,
      biasString,
    }),
  };

  send_body = applyAdditionalParameters(
    send_body,
    headers,
    await getAdditionalParameters(arg.aiModel),
  );

  if (arg.previewBody) {
    return {
      type: "success",
      result: JSON.stringify({
        url: arg.customURL ?? DEFAULT_NOVELLIST_API_URL,
        body: send_body,
        headers: headers,
      }),
    };
  }

  const remoteTransport =
    !arg.customURL && arg.modelInfo.format === LLMFormat.NovelList
      ? await tryExecuteNodeProviderTransport(
          LLMFormat.NovelList,
          { body: send_body, headers },
          arg.abortSignal,
        )
      : null;
  const response =
    remoteTransport ??
    (await globalFetch(arg.customURL ?? DEFAULT_NOVELLIST_API_URL, {
      method: "POST",
      headers: headers,
      body: send_body,
      chatId: arg.chatId,
      abortSignal: arg.abortSignal,
    }));

  const responseData: unknown = response.data;

  if (!response.ok) {
    return {
      type: "fail",
      result:
        typeof responseData === "string"
          ? responseData
          : (JSON.stringify(responseData) ?? "Unknown error"),
    };
  }

  if (
    typeof responseData === "object" &&
    responseData !== null &&
    "error" in responseData &&
    typeof responseData.error === "string" &&
    responseData.error
  ) {
    return {
      type: "fail",
      result: responseData.error.replace("token", "api key"),
    };
  }

  const result =
    typeof responseData === "object" &&
    responseData !== null &&
    "data" in responseData &&
    Array.isArray(responseData.data)
      ? responseData.data[0]
      : undefined;
  if (typeof result !== "string") {
    return {
      type: "fail",
      result: JSON.stringify(responseData) ?? "Invalid NovelList response",
    };
  }
  const unstr = await unstringlizeAIN(
    result,
    formated,
    currentChar?.name ?? "",
    arg.triggerTarget,
  );
  return {
    type: "multiline",
    result: unstr,
  };
}
