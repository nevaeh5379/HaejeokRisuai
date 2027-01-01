import { z } from "zod";
import { defaultOoba } from "@risuai/protocol/domain/providerDefaults.ts";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { OobaChatCompletionRequestParams } from "@risuai/protocol/domain/ooba.ts";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import * as m from "src/paraglide/messages";
import { globalFetch } from "../../core/globalApi.svelte";
import { risuChatParser } from "../../parser/parser.svelte";

import type { OobaParamKey } from "../chat/prompt";
import { getStopStrings, unstringlizeChat } from "../chat/stringlize";
import { applyChatTemplate } from "../templates/chatTemplate";
import {
  resolveRequestCharacter,
  resolveRequestParserContext,
} from "./requestContext";
import type {
  RequestDataArgumentExtended,
  requestDataResponse,
  StreamResponseChunk,
} from "./requestContracts";
import {
  applyAdditionalParameters,
  applyParameters,
  getAdditionalParameters,
} from "./shared";
import { readPresetFields } from "./openAI/shared";

type OobaLegacyRequestBody = {
  max_new_tokens: number;
  do_sample: boolean;
  temperature: number;
  top_p: number;
  typical_p: number;
  repetition_penalty: number;
  encoder_repetition_penalty: number;
  top_k: number;
  min_length: number;
  no_repeat_ngram_size: number;
  num_beams: number;
  penalty_alpha: number;
  length_penalty: number;
  early_stopping: boolean;
  truncation_length: number;
  ban_eos_token: boolean;
  stopping_strings: string[];
  seed: number;
  add_bos_token: boolean;
  topP: number;
  prompt: string;
};

type OobaParamOverrides = Partial<
  Pick<OobaChatCompletionRequestParams, OobaParamKey>
>;

type OobaRequestBody = {
  prompt: string;
  presence_penalty: number;
  frequency_penalty: number;
  logit_bias: Record<string, number>;
  max_tokens: number;
  stop: string[];
  temperature: number;
  top_p: number;
} & OobaParamOverrides;

const oobaLegacyResponseSchema = z.strictObject({
  results: z
    .array(z.strictObject({ text: z.string().optional() }))
    .min(1),
});

const oobaResponseSchema = z.strictObject({
  choices: z
    .array(z.strictObject({ text: z.string().optional() }))
    .min(1),
});

const koboldResponseSchema = z.strictObject({
  results: z.array(z.strictObject({ text: z.string() })).min(1),
});

const oobaLegacyWsEventSchema = z.strictObject({
  event: z.string().optional(),
  text: z.string().optional(),
});

const DEFAULT_OBA_ARGS: OobaChatCompletionRequestParams = {
  mode: "instruct",
};

const abortReasonStringSchema = z.string();

function getAbortReasonString(signal?: AbortSignal): string | undefined {
  const parsed = abortReasonStringSchema.safeParse(signal?.reason);
  return parsed.success ? parsed.data : undefined;
}

function toTemplateCharacter(
  char: CharacterFields | character | undefined,
): character | undefined {
  if (!char) return undefined;
  return "chats" in char
    ? char
    : { ...char, chats: [], chatFolders: [], chatPage: 0 };
}

async function resolveLocalStopStrings(
  localStopStrings: string[] | undefined,
  arg: RequestDataArgumentExtended,
): Promise<string[]> {
  const stopStrings = await getStopStrings(false);
  if (!localStopStrings) return stopStrings;
  const parserContext = await resolveRequestParserContext(arg);
  return localStopStrings.map((value) =>
    risuChatParser(value.replace(/\\n/g, "\n"), parserContext),
  );
}

async function readOobaLegacyConfig() {
  const sql = await getSqlStorage();
  const [settings, preset] = await Promise.all([
    sql.setting.getMany(["mancerHeader"]),
    readPresetFields([
      "textgenWebUIStreamURL",
      "textgenWebUIBlockingURL",
      "localStopStrings",
      "maxResponse",
      "temperature",
      "ooba",
      "top_p",
    ]),
  ]);
  const mancerHeader = settings.mancerHeader ?? "";
  if (!preset) {
    return {
      mancerHeader,
      textgenWebUIStreamURL: "wss://localhost/api/",
      textgenWebUIBlockingURL: "https://localhost/api/",
      localStopStrings: undefined,
      maxResponse: 300,
      presetTemperature: 80,
      ooba: defaultOoba,
      topP: 1,
    };
  }
  return {
    mancerHeader,
    textgenWebUIStreamURL: preset.textgenWebUIStreamURL,
    textgenWebUIBlockingURL: preset.textgenWebUIBlockingURL,
    localStopStrings: preset.localStopStrings,
    maxResponse: preset.maxResponse,
    presetTemperature: preset.temperature,
    ooba: preset.ooba,
    topP: preset.top_p,
  };
}

async function prepareOobaLegacyRequest(
  arg: RequestDataArgumentExtended,
  config: Awaited<ReturnType<typeof readOobaLegacyConfig>>,
  currentChar: character | undefined,
) {
  const streamUrl = config.textgenWebUIStreamURL.replace(
    /\/api.*/,
    "/api/v1/stream",
  );
  const blockingUrl = config.textgenWebUIBlockingURL.replace(
    /\/api.*/,
    "/api/v1/generate",
  );
  const prompt = await applyChatTemplate(arg.formated, {
    currentChar,
    chatTarget: arg.triggerTarget,
  });
  const stopStrings = await resolveLocalStopStrings(
    config.localStopStrings,
    arg,
  );
  const headers: Record<string, string> =
    arg.aiModel === "textgen_webui"
      ? {}
      : { "X-API-KEY": config.mancerHeader };
  const baseBody: OobaLegacyRequestBody = {
    max_new_tokens: config.maxResponse,
    do_sample: config.ooba.do_sample,
    temperature: config.presetTemperature / 100,
    top_p: config.ooba.top_p,
    typical_p: config.ooba.typical_p,
    repetition_penalty: config.ooba.repetition_penalty,
    encoder_repetition_penalty: config.ooba.encoder_repetition_penalty,
    top_k: config.ooba.top_k,
    min_length: config.ooba.min_length,
    no_repeat_ngram_size: config.ooba.no_repeat_ngram_size,
    num_beams: config.ooba.num_beams,
    penalty_alpha: config.ooba.penalty_alpha,
    length_penalty: config.ooba.length_penalty,
    early_stopping: false,
    truncation_length: arg.maxTokens,
    ban_eos_token: config.ooba.ban_eos_token,
    stopping_strings: stopStrings,
    seed: -1,
    add_bos_token: config.ooba.add_bos_token,
    topP: config.topP,
    prompt,
  };
  const bodyTemplate = applyAdditionalParameters(
    baseBody,
    headers,
    await getAdditionalParameters(arg.aiModel),
  );
  return { streamUrl, blockingUrl, bodyTemplate, headers };
}

type OobaLegacyPrepared = Awaited<
  ReturnType<typeof prepareOobaLegacyRequest>
>;

function processOobaLegacySocketMessage(
  rawData: string,
  controller: ReadableStreamDefaultController<StreamResponseChunk>,
  state: { readed: string },
  close: () => void,
): void {
  const parsed = oobaLegacyWsEventSchema.safeParse(JSON.parse(rawData));
  if (!parsed.success) return;
  const message = parsed.data;
  if (message.event === "stream_end") {
    close();
    controller.close();
    return;
  }
  if (message.event !== "text_stream") return;
  state.readed += message.text ?? "";
  controller.enqueue({ "0": state.readed });
}

async function requestOobaLegacyStreaming(
  arg: RequestDataArgumentExtended,
  prepared: OobaLegacyPrepared,
): Promise<requestDataResponse> {
  const socket = new WebSocket(prepared.streamUrl);
  const statusCode = await new Promise<number>((resolve) => {
    socket.onopen = () => resolve(0);
    socket.onerror = () => resolve(1001);
    socket.onclose = ({ code }) => resolve(code);
  });
  if (arg.abortSignal?.aborted || statusCode !== 0) {
    socket.close();
    return {
      type: "fail",
      result:
        getAbortReasonString(arg.abortSignal) ??
        `WebSocket connection failed to '${prepared.streamUrl}' failed!`,
    };
  }

  const close = () => {
    socket.close();
  };
  const stream = new ReadableStream<StreamResponseChunk>({
    start(controller) {
      const state = { readed: "" };
      socket.onmessage = (event) => {
        const parsed = abortReasonStringSchema.safeParse(event.data);
        if (!parsed.success) return;
        processOobaLegacySocketMessage(parsed.data, controller, state, close);
      };
      socket.send(JSON.stringify(prepared.bodyTemplate));
    },
    cancel() {
      close();
    },
  });
  socket.onerror = close;
  socket.onclose = close;
  arg.abortSignal?.addEventListener("abort", close);

  return { type: "streaming", result: stream };
}

async function handleOobaLegacyHttpResponse(
  result: Awaited<ReturnType<typeof globalFetch>>,
  arg: RequestDataArgumentExtended,
  currentChar: character | undefined,
): Promise<requestDataResponse> {
  if (!result.ok) {
    return {
      type: "fail",
      result: m.errors_httpError() + `${JSON.stringify(result.data)}`,
    };
  }
  try {
    const parsed = oobaLegacyResponseSchema.parse(result.data);
    const resultText = parsed.results[0].text ?? "";
    return {
      type: "success",
      result: await unstringlizeChat(
        resultText,
        arg.formated,
        currentChar?.name ?? "",
        arg.triggerTarget,
      ),
    };
  } catch (error) {
    return {
      type: "fail",
      result: m.errors_httpError() + String(error),
    };
  }
}

export async function requestOobaLegacy(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const config = await readOobaLegacyConfig();
  const currentChar = toTemplateCharacter(await resolveRequestCharacter(arg));
  const prepared = await prepareOobaLegacyRequest(arg, config, currentChar);

  if (arg.previewBody) {
    return {
      type: "success",
      result: JSON.stringify({
        url: prepared.blockingUrl,
        body: prepared.bodyTemplate,
        headers: prepared.headers,
      }),
    };
  }

  if (arg.useStreaming) {
    return await requestOobaLegacyStreaming(arg, prepared);
  }

  const res = await globalFetch(prepared.blockingUrl, {
    body: prepared.bodyTemplate,
    headers: prepared.headers,
    abortSignal: arg.abortSignal,
    chatId: arg.chatId,
  });

  return await handleOobaLegacyHttpResponse(res, arg, currentChar);
}

async function readOobaConfig() {
  const preset = await readPresetFields([
    "localStopStrings",
    "PresensePenalty",
    "frequencyPenalty",
    "top_p",
    "textgenWebUIBlockingURL",
    "reverseProxyOobaArgs",
  ]);
  if (!preset) {
    return {
      localStopStrings: undefined,
      presencePenalty: 70,
      frequencyPenalty: 70,
      topP: 1,
      textgenWebUIBlockingURL: "https://localhost/api/",
      reverseProxyOobaArgs: DEFAULT_OBA_ARGS,
    };
  }
  return {
    localStopStrings: preset.localStopStrings,
    presencePenalty: preset.PresensePenalty,
    frequencyPenalty: preset.frequencyPenalty,
    topP: preset.top_p,
    textgenWebUIBlockingURL: preset.textgenWebUIBlockingURL,
    reverseProxyOobaArgs: preset.reverseProxyOobaArgs,
  };
}

function selectOobaParams(
  overrides: OobaChatCompletionRequestParams,
): OobaParamOverrides {
  return {
    tokenizer: overrides.tokenizer,
    min_p: overrides.min_p,
    top_k: overrides.top_k,
    repetition_penalty: overrides.repetition_penalty,
    repetition_penalty_range: overrides.repetition_penalty_range,
    typical_p: overrides.typical_p,
    tfs: overrides.tfs,
    top_a: overrides.top_a,
    epsilon_cutoff: overrides.epsilon_cutoff,
    eta_cutoff: overrides.eta_cutoff,
    guidance_scale: overrides.guidance_scale,
    negative_prompt: overrides.negative_prompt,
    penalty_alpha: overrides.penalty_alpha,
    mirostat_mode: overrides.mirostat_mode,
    mirostat_tau: overrides.mirostat_tau,
    mirostat_eta: overrides.mirostat_eta,
    temperature_last: overrides.temperature_last,
    do_sample: overrides.do_sample,
    seed: overrides.seed,
    encoder_repetition_penalty: overrides.encoder_repetition_penalty,
    no_repeat_ngram_size: overrides.no_repeat_ngram_size,
    min_length: overrides.min_length,
    num_beams: overrides.num_beams,
    length_penalty: overrides.length_penalty,
    early_stopping: overrides.early_stopping,
    truncation_length: overrides.truncation_length,
    max_tokens_second: overrides.max_tokens_second,
    custom_token_bans: overrides.custom_token_bans,
    auto_max_new_tokens: overrides.auto_max_new_tokens,
    ban_eos_token: overrides.ban_eos_token,
    add_bos_token: overrides.add_bos_token,
    skip_special_tokens: overrides.skip_special_tokens,
    grammar_string: overrides.grammar_string,
  };
}

function applyOobaBodyOverrides(
  body: OobaRequestBody,
  overrides: OobaChatCompletionRequestParams,
): OobaRequestBody {
  return { ...body, ...selectOobaParams(overrides) };
}

async function prepareOobaRequest(
  arg: RequestDataArgumentExtended,
  config: Awaited<ReturnType<typeof readOobaConfig>>,
) {
  const currentChar = toTemplateCharacter(await resolveRequestCharacter(arg));
  const prompt = await applyChatTemplate(arg.formated, {
    currentChar,
    chatTarget: arg.triggerTarget,
  });
  const stopStrings = await resolveLocalStopStrings(
    config.localStopStrings,
    arg,
  );
  const initialBody: OobaRequestBody = {
    prompt,
    presence_penalty: arg.PresensePenalty || config.presencePenalty / 100,
    frequency_penalty: arg.frequencyPenalty || config.frequencyPenalty / 100,
    logit_bias: {},
    max_tokens: arg.maxTokens,
    stop: stopStrings,
    temperature: arg.temperature ?? 0.8,
    top_p: config.topP,
  };
  const overriddenBody = applyOobaBodyOverrides(
    initialBody,
    config.reverseProxyOobaArgs,
  );
  const url = new URL(config.textgenWebUIBlockingURL);
  url.pathname = "/v1/completions";
  const headers: Record<string, string> = {};
  const bodyTemplate = applyAdditionalParameters(
    overriddenBody,
    headers,
    await getAdditionalParameters(arg.aiModel),
  );
  return { urlStr: url.toString(), bodyTemplate, headers };
}

export async function requestOoba(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const config = await readOobaConfig();
  const { urlStr, bodyTemplate, headers } = await prepareOobaRequest(
    arg,
    config,
  );

  if (arg.previewBody) {
    return {
      type: "success",
      result: JSON.stringify({
        url: urlStr,
        body: bodyTemplate,
        headers,
      }),
    };
  }

  const response = await globalFetch(urlStr, {
    body: bodyTemplate,
    headers,
    chatId: arg.chatId,
    abortSignal: arg.abortSignal,
  });

  if (!response.ok) {
    return {
      type: "fail",
      result: m.errors_httpError() + `${JSON.stringify(response.data)}`,
    };
  }

  const parsed = oobaResponseSchema.parse(response.data);
  const text = parsed.choices[0].text ?? "";
  return {
    type: "success",
    result: text.replace(/##\n/g, ""),
  };
}

async function readKoboldConfig() {
  const preset = await readPresetFields(["koboldURL", "maxContext"]);
  if (!preset) return { koboldURL: "", maxContext: 4000 };
  return { koboldURL: preset.koboldURL, maxContext: preset.maxContext };
}

async function prepareKoboldRequest(
  arg: RequestDataArgumentExtended,
  config: Awaited<ReturnType<typeof readKoboldConfig>>,
) {
  const currentChar = toTemplateCharacter(await resolveRequestCharacter(arg));
  const prompt = await applyChatTemplate(arg.formated, {
    currentChar,
    chatTarget: arg.triggerTarget,
  });
  const url = new URL(config.koboldURL);
  if (url.pathname.length < 3) url.pathname = "api/v1/generate";

  const initialBody: KoboldGenerationInputSchema = {
    prompt,
    max_length: arg.maxTokens,
    max_context_length: config.maxContext,
    n: 1,
  };
  const parameterized = await applyParameters(
    initialBody,
    ["temperature", "top_p", "repetition_penalty", "top_k", "top_a"],
    { repetition_penalty: "rep_pen" },
    arg.mode,
    { modelId: arg.aiModel },
  );
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  const body = applyAdditionalParameters(
    parameterized,
    headers,
    await getAdditionalParameters(arg.aiModel),
  );
  return { url: url.toString(), body, headers };
}

export async function requestKobold(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const config = await readKoboldConfig();
  const { url, body, headers } = await prepareKoboldRequest(arg, config);

  if (arg.previewBody) {
    return {
      type: "success",
      result: JSON.stringify({ url, body, headers }),
    };
  }

  const da = await globalFetch(url, {
    method: "POST",
    body,
    headers,
    abortSignal: arg.abortSignal,
    chatId: arg.chatId,
  });

  if (!da.ok) {
    return {
      type: "fail",
      result: typeof da.data === "string" ? da.data : JSON.stringify(da.data),
      noRetry: true,
    };
  }

  const data = koboldResponseSchema.parse(da.data);
  return {
    type: "success",
    result: data.results[0].text,
  };
}

export interface KoboldSamplerSettingsSchema {
  rep_pen?: number;
  rep_pen_range?: number;
  rep_pen_slope?: number;
  top_k?: number;
  top_a?: number;
  top_p?: number;
  tfs?: number;
  typical?: number;
  temperature?: number;
}

export interface KoboldGenerationInputSchema
  extends KoboldSamplerSettingsSchema {
  prompt: string;
  use_memory?: boolean;
  use_story?: boolean;
  use_authors_note?: boolean;
  use_world_info?: boolean;
  use_userscripts?: boolean;
  soft_prompt?: string;
  max_length?: number;
  max_context_length?: number;
  n: number;
  disable_output_formatting?: boolean;
  frmttriminc?: boolean;
  frmtrmblln?: boolean;
  frmtrmspch?: boolean;
  singleline?: boolean;
  disable_input_formatting?: boolean;
  frmtadsnsp?: boolean;
  quiet?: boolean;
  sampler_order?: number[];
  sampler_seed?: number;
  sampler_full_determinism?: boolean;
}
