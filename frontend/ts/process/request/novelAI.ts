import { z } from "zod";
import { defaultNAI } from "@risuai/protocol/domain/providerDefaults.ts";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import * as m from "src/paraglide/messages";
import { globalFetch } from "../../core/globalApi.svelte";
import { LLMFormat } from "../../model/modellist";

import { tokenizeNum } from "../../tokenizer/tokenizer";
import {
  buildNovelAIRequest,
  resolveNovelAIGenerateUrl,
} from "@risuai/chat-core/novelAIProvider.ts";
import { stringlizeNAIChat } from "../models/nai";
import { unstringlizeChat } from "../chat/stringlize";
import { resolveRequestCharacter } from "./requestContext";
import type {
  RequestDataArgumentExtended,
  requestDataResponse,
} from "./requestContracts";
import { tryExecuteNodeProviderTransport } from "./nodeProviderExecutor";
import { applyAdditionalParameters, getAdditionalParameters } from "./shared";
import { readPresetFields } from "./openAI/shared";

const novelAIResponseSchema = z.strictObject({
  output: z.string().optional(),
});

type NovelAILogitBiasEntry = {
  sequence: number[];
  bias: number;
  ensure_sequence_finish: false;
  generate_once: true;
};

async function buildNovelAILogitBias(
  biasString: [string, number][],
): Promise<NovelAILogitBiasEntry[]> {
  const entries: NovelAILogitBiasEntry[] = [];
  for (const [tokenText, bias] of biasString) {
    const tokens = await tokenizeNum(tokenText);
    entries.push({
      sequence: [...tokens],
      bias,
      ensure_sequence_finish: false,
      generate_once: true,
    });
  }
  return entries;
}

type NovelAIExecutionOptions = {
  novelAIUrl: string;
  variant: ReturnType<typeof buildNovelAIRequest>["variant"];
  body: ReturnType<typeof buildNovelAIRequest>["body"];
  headers: Record<string, string>;
  arg: RequestDataArgumentExtended;
  formated: RequestDataArgumentExtended["formated"];
  characterName: string;
};

async function executeNovelAIRequest(
  options: NovelAIExecutionOptions,
): Promise<requestDataResponse> {
  const { novelAIUrl, variant, body, headers, arg, formated, characterName } =
    options;
  const remoteTransport = await tryExecuteNodeProviderTransport(
    LLMFormat.NovelAI,
    { body, headers, variant },
    arg.abortSignal,
  );
  const da =
    remoteTransport ??
    (await globalFetch(novelAIUrl, {
      body,
      headers,
      abortSignal: arg.abortSignal,
      chatId: arg.chatId,
    }));

  const parsed = novelAIResponseSchema.safeParse(da.data);
  const output = parsed.success ? parsed.data.output : undefined;
  if (!da.ok || !output) {
    return {
      type: "fail",
      result: m.errors_httpError() + `${JSON.stringify(da.data)}`,
    };
  }

  return {
    type: "success",
    result: await unstringlizeChat(
      output,
      formated,
      characterName,
      arg.triggerTarget,
    ),
  };
}

async function readNovelAIConfig() {
  const sql = await getSqlStorage();
  const [settings, preset] = await Promise.all([
    sql.setting.getMany(["novelai"]),
    readPresetFields(["NAIadventure", "NAISettings"]),
  ]);
  return {
    token: settings.novelai?.token ?? "",
    adventure: preset?.NAIadventure ?? false,
    naiSettings: preset?.NAISettings ?? defaultNAI,
  };
}

async function prepareNovelAIRequest(
  arg: RequestDataArgumentExtended,
  config: Awaited<ReturnType<typeof readNovelAIConfig>>,
) {
  const currentChar = await resolveRequestCharacter(arg);
  const prompt = await stringlizeNAIChat(
    arg.formated,
    currentChar?.name ?? "",
    arg.continue ?? false,
  );
  const logit_bias_exp = await buildNovelAILogitBias(arg.biasString ?? []);
  const { variant, body: requestBody } = buildNovelAIRequest({
    prompt,
    modelId: arg.aiModel,
    adventureMode: config.adventure,
    temperature: arg.temperature,
    maxTokens: arg.maxTokens,
    settings: config.naiSettings,
    logitBiasExp: logit_bias_exp,
  });
  const headers = {
    Authorization: "Bearer " + (arg.key ?? config.token),
  };
  const body = applyAdditionalParameters(
    requestBody,
    headers,
    await getAdditionalParameters(arg.aiModel),
  );
  return {
    currentChar,
    variant,
    body,
    headers,
  };
}

/**
 * Builds a NovelAI text request with template/bias settings and previews or executes its transport.
 *
 * 한국어: 템플릿·바이어스 설정으로 NovelAI 텍스트 요청을 구성해 미리보기 또는 전송을 처리하는 함수.
 *
 * @param arg - Provider arguments including optional request-preview mode. / 선택적 요청 미리보기 모드를 포함한 제공자 인자.
 * @remarks
 * Preview returns the resolved URL, final body and headers for detached Node illustration work.
 * The preview may contain credentials and must not be persisted in chat metadata.
 * 한국어: 미리보기는 독립 Node 삽화 작업에 사용할 실제 URL·최종 본문·헤더를 반환.
 * 인증 정보가 포함될 수 있으므로 채팅 메타데이터에 저장 금지.
 */
export async function requestNovelAI(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const config = await readNovelAIConfig();
  const { currentChar, variant, body, headers } = await prepareNovelAIRequest(
    arg,
    config,
  );

  const novelAIUrl = resolveNovelAIGenerateUrl(variant);
  if (!novelAIUrl) {
    return {
      type: "fail",
      result: "Unsupported NovelAI transport variant",
    };
  }

  if (arg.previewBody) {
    return {
      type: "success",
      result: JSON.stringify({ url: novelAIUrl, body, headers }),
    };
  }

  return await executeNovelAIRequest({
    novelAIUrl,
    variant,
    body,
    headers,
    arg,
    formated: arg.formated,
    characterName: currentChar?.name ?? "",
  });
}
