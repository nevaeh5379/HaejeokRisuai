import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { globalFetch } from "../../core/globalApi.svelte";
import { LLMFormat } from "../../model/modellist";

import {
  DEFAULT_COHERE_CHAT_URL,
  decodeCohereResponse,
  prepareCohereConversation,
} from "@risuai/chat-core/cohereProvider.ts";
import type {
  RequestDataArgumentExtended,
  requestDataResponse,
} from "./requestContracts";
import { tryExecuteNodeProviderTransport } from "./nodeProviderExecutor";
import {
  applyAdditionalParameters,
  applyParameters,
  getAdditionalParameters,
} from "./shared";

export async function requestCohere(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const formated = arg.formated;
  const sql = await getSqlStorage();
  const cohereAPIKey = (await sql.setting.get("cohereAPIKey")) ?? "";
  const aiModel = arg.aiModel;

  const conversation = prepareCohereConversation(
    formated,
    arg.modelInfo.internalID || aiModel,
  );
  if (conversation.ok === false) {
    return {
      type: "fail",
      result: conversation.error,
    };
  }

  let body = await applyParameters(
    conversation.body,
    ["temperature", "top_k", "top_p", "presence_penalty", "frequency_penalty"],
    {
      top_k: "k",
      top_p: "p",
    },
    arg.mode,
    {
      modelId: arg.aiModel,
    },
  );

  const headers: Record<string, string> = {
    Authorization: "Bearer " + (arg.key ?? cohereAPIKey),
    "Content-Type": "application/json",
  };

  body = applyAdditionalParameters(
    body,
    headers,
    await getAdditionalParameters(arg.aiModel),
  );
  console.log(body);

  if (arg.previewBody) {
    return {
      type: "success",
      result: JSON.stringify({
        url: arg.customURL ?? DEFAULT_COHERE_CHAT_URL,
        body: body,
        headers: headers,
      }),
    };
  }

  const remoteTransport =
    !arg.customURL && arg.modelInfo.format === LLMFormat.Cohere
      ? await tryExecuteNodeProviderTransport(
          LLMFormat.Cohere,
          { body, headers },
          arg.abortSignal,
        )
      : null;
  const res =
    remoteTransport ??
    (await globalFetch(arg.customURL ?? DEFAULT_COHERE_CHAT_URL, {
      method: "POST",
      headers: headers,
      body: body,
      abortSignal: arg.abortSignal,
    }));

  return decodeCohereResponse(res.ok, res.data);
}
