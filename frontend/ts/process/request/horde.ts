import { z } from "zod";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import {
  STABLE_HORDE_TEXT_ASYNC_URL,
  buildStableHordeStatusUrl,
} from "@risuai/chat-core/hordeProvider.ts";
import { LLMFormat } from "../../model/modellist";

import { sleep } from "../../util/util";
import { unstringlizeChat } from "../chat/stringlize";
import { applyChatTemplate } from "../templates/chatTemplate";
import { resolveRequestCharacter } from "./requestContext";
import type {
  RequestDataArgumentExtended,
  requestDataResponse,
} from "./requestContracts";
import { tryExecuteNodeProvider } from "./nodeProviderExecutor";
import { applyAdditionalParameters, getAdditionalParameters } from "./shared";
import { readPresetFields } from "./openAI/shared";

const hordeAsyncResponseSchema = z.strictObject({
  id: z.string().optional(),
  message: z.string().optional(),
});

const hordeStatusResponseSchema = z.strictObject({
  is_possible: z.boolean().optional(),
  done: z.boolean().optional(),
  generations: z
    .array(
      z.strictObject({
        text: z.string().optional(),
      }),
    )
    .optional(),
});

const DEFAULT_HORDE_PRESET_VALUES = {
  maxContext: 4000,
  maxResponse: 300,
  presetTemperature: 80,
  topK: 0,
  topP: 1,
};

async function readHordeConfig() {
  const sql = await getSqlStorage();
  const [settings, preset] = await Promise.all([
    sql.setting.getMany(["hordeConfig"]),
    readPresetFields([
      "maxContext",
      "maxResponse",
      "temperature",
      "top_k",
      "top_p",
    ]),
  ]);
  const apiKey = settings.hordeConfig?.apiKey ?? "";
  if (!preset) return { apiKey, ...DEFAULT_HORDE_PRESET_VALUES };
  return {
    apiKey,
    maxContext: preset.maxContext,
    maxResponse: preset.maxResponse,
    presetTemperature: preset.temperature,
    topK: preset.top_k,
    topP: preset.top_p,
  };
}

function resolveHordeRealModel(aiModel: string): string {
  const colonIndex = aiModel.indexOf(":::");
  return colonIndex === -1 ? aiModel : aiModel.slice(colonIndex + 3);
}

async function prepareHordeRequest(
  arg: RequestDataArgumentExtended,
  config: Awaited<ReturnType<typeof readHordeConfig>>,
) {
  const currentChar = await resolveRequestCharacter(arg);
  const templateChar =
    currentChar && "chats" in currentChar ? currentChar : undefined;
  const prompt = await applyChatTemplate(arg.formated, {
    currentChar: templateChar,
    chatTarget: arg.triggerTarget,
  });
  const realModel = resolveHordeRealModel(arg.aiModel);
  const argument = {
    prompt,
    params: {
      n: 1,
      max_context_length: config.maxContext + 100,
      max_length: config.maxResponse,
      singleline: false,
      temperature: config.presetTemperature / 100,
      top_k: config.topK,
      top_p: config.topP,
    },
    trusted_workers: false,
    workerslow_workers: true,
    _blacklist: false,
    dry_run: false,
    ...(realModel === "auto"
      ? {}
      : {
          models: [
            realModel,
            realModel.trim(),
            " " + realModel,
            realModel + " ",
          ],
        }),
  };
  const apiKey = config.apiKey.length > 2 ? config.apiKey : "0000000000";
  const headers: Record<string, string> = {
    "content-type": "application/json",
    apikey: apiKey,
  };
  const finalBody = applyAdditionalParameters(
    argument,
    headers,
    await getAdditionalParameters(arg.aiModel),
  );
  return { currentChar, finalBody, headers };
}

type HordePollOptions = {
  statusUrl: string;
  warnMessage: string;
  abortSignal?: AbortSignal;
  formated: RequestDataArgumentExtended["formated"];
  characterName: string;
  triggerTarget: RequestDataArgumentExtended["triggerTarget"];
};

async function pollHordeStatusOnce(
  options: HordePollOptions,
): Promise<requestDataResponse | null> {
  const statusRes = await fetch(options.statusUrl, {
    signal: options.abortSignal,
  });
  const raw: unknown = await statusRes.json();
  const data = hordeStatusResponseSchema.parse(raw);

  if (!data.is_possible) {
    void fetch(options.statusUrl, { method: "DELETE" }).catch(() => undefined);
    return {
      type: "fail",
      result: "Response not possible" + options.warnMessage,
      noRetry: true,
    };
  }

  const generations = data.generations;
  if (!data.done || !generations || generations.length === 0) return null;

  const first = generations.at(0);
  return {
    type: "success",
    result: await unstringlizeChat(
      first?.text ?? "",
      options.formated,
      options.characterName,
      options.triggerTarget,
    ),
  };
}

async function pollHordeTask(
  options: HordePollOptions,
): Promise<requestDataResponse> {
  try {
    for (;;) {
      await sleep(2000);
      options.abortSignal?.throwIfAborted();
      const response = await pollHordeStatusOnce(options);
      if (response) return response;
    }
  } catch (error) {
    if (options.abortSignal?.aborted) {
      try {
        await fetch(options.statusUrl, { method: "DELETE" });
      } catch (cleanupError) {
        void cleanupError;
      }
    }
    throw error;
  }
}

async function executeHordeBrowserRequest(
  arg: RequestDataArgumentExtended,
  finalBody: object,
  headers: Record<string, string>,
  characterName: string,
): Promise<requestDataResponse> {
  const da = await fetch(STABLE_HORDE_TEXT_ASYNC_URL, {
    body: JSON.stringify(finalBody),
    method: "POST",
    headers,
    signal: arg.abortSignal,
  });
  if (da.status !== 202) {
    return { type: "fail", result: await da.text() };
  }

  const rawJson: unknown = await da.json();
  const json = hordeAsyncResponseSchema.parse(rawJson);
  const warnMessage = json.message ? "with " + json.message : "";
  const statusUrl = buildStableHordeStatusUrl(json.id ?? "");
  if (!statusUrl) {
    return {
      type: "fail",
      result: "Invalid Horde generation id",
      noRetry: true,
    };
  }

  return await pollHordeTask({
    statusUrl,
    warnMessage,
    abortSignal: arg.abortSignal,
    formated: arg.formated,
    characterName,
    triggerTarget: arg.triggerTarget,
  });
}

/**
 * Builds a Horde text request and either previews it or executes/polls the generation task.
 *
 * 한국어: Horde 텍스트 요청을 구성하고 요청 미리보기 또는 생성 작업 실행·결과 조회를 처리하는 함수.
 *
 * @param arg - Provider arguments including chat template and preview selection. / 채팅 템플릿·미리보기 선택을 포함한 제공자 인자.
 * @remarks
 * Preview returns the final asynchronous endpoint, body and headers without submitting a task,
 * allowing the Node illustration executor to own submission and polling after client exit.
 * 한국어: 미리보기는 작업을 접수하지 않고 최종 비동기 요청 주소·본문·헤더를 반환.
 * Node 삽화 실행기가 클라이언트 종료 후에도 접수·결과 조회를 소유하도록 연결.
 */
export async function requestHorde(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const config = await readHordeConfig();
  const { currentChar, finalBody, headers } = await prepareHordeRequest(
    arg,
    config,
  );

  if (arg.previewBody) {
    return {
      type: "success",
      result: JSON.stringify({
        url: STABLE_HORDE_TEXT_ASYNC_URL,
        body: finalBody,
        headers,
      }),
    };
  }

  const remote = await tryExecuteNodeProvider(
    LLMFormat.Horde,
    { body: finalBody, headers },
    arg.abortSignal,
  );
  if (remote) {
    if (remote.type !== "success") return remote;
    return {
      ...remote,
      result: await unstringlizeChat(
        remote.result,
        arg.formated,
        currentChar?.name ?? "",
        arg.triggerTarget,
      ),
    };
  }

  return await executeHordeBrowserRequest(
    arg,
    finalBody,
    headers,
    currentChar?.name ?? "",
  );
}
