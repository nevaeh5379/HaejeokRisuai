import { z } from "zod";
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

async function prepareCohereRequest(
  arg: RequestDataArgumentExtended,
  cohereAPIKey: string,
): Promise<
  | { ok: true; body: Awaited<ReturnType<typeof applyParameters>>; headers: Record<string, string> }
  | { ok: false; response: requestDataResponse }
> {
  const conversation = prepareCohereConversation(
    arg.formated,
    arg.modelInfo.internalID || arg.aiModel,
  );
  if (conversation.ok === false) {
    return {
      ok: false,
      response: { type: "fail", result: conversation.error },
    };
  }

  const parameterized = await applyParameters(
    conversation.body,
    ["temperature", "top_k", "top_p", "presence_penalty", "frequency_penalty"],
    {
      top_k: "k",
      top_p: "p",
    },
    arg.mode,
    { modelId: arg.aiModel },
  );
  const headers: Record<string, string> = {
    Authorization: "Bearer " + (arg.key ?? cohereAPIKey),
    "Content-Type": "application/json",
  };
  const body = applyAdditionalParameters(
    parameterized,
    headers,
    await getAdditionalParameters(arg.aiModel),
  );
  return { ok: true, body, headers };
}

export async function requestCohere(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const sql = await getSqlStorage();
  const cohereAPIKey = (await sql.setting.get("cohereAPIKey")) ?? "";
  const prepared = await prepareCohereRequest(arg, cohereAPIKey);
  if (!prepared.ok) return prepared.response;
  const { body, headers } = prepared;
  console.log(body);

  const url = arg.customURL ?? DEFAULT_COHERE_CHAT_URL;
  if (arg.previewBody) {
    return {
      type: "success",
      result: JSON.stringify({ url, body, headers }),
    };
  }

  const remoteTransport =
    !arg.customURL && arg.modelInfo.format === LLMFormat.Cohere
      ? await tryExecuteNodeProviderTransport(
          LLMFormat.Cohere,
          { body: z.json().parse(body), headers },
          arg.abortSignal,
        )
      : null;
  const res =
    remoteTransport ??
    (await globalFetch(url, {
      method: "POST",
      headers,
      body,
      abortSignal: arg.abortSignal,
    }));

  return decodeCohereResponse(res.ok, res.data);
}
