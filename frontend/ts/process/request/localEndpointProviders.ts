import { defaultOoba } from "@risuai/protocol/domain/providerDefaults.ts";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { language } from "../../../lang";
import { globalFetch } from "../../core/globalApi.svelte";
import { risuChatParser } from "../../parser/parser.svelte";

import { OobaParams } from "../chat/prompt";
import { getStopStrings, unstringlizeChat } from "../chat/stringlize";
import { applyChatTemplate } from "../templates/chatTemplate";
import {
  resolveRequestCharacter,
  resolveRequestParserContext,
} from "./requestContext";
import type {
  RequestDataArgumentExtended,
  requestDataResponse,
} from "./requestContracts";
import {
  applyAdditionalParameters,
  applyParameters,
  getAdditionalParameters,
} from "./shared";

function toTemplateCharacter(
  char: CharacterFields | character | undefined,
): character | undefined {
  if (!char) return undefined;
  return "chats" in char
    ? char
    : { ...char, chats: [], chatFolders: [], chatPage: 0 };
}

export async function requestOobaLegacy(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const formated = arg.formated;
  const sql = await getSqlStorage();
  const activePreset = await sql.preset.active.get();
  const presetId =
    activePreset?.id ??
    (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ??
    null;
  const presetKeys = [
    "textgenWebUIStreamURL",
    "textgenWebUIBlockingURL",
    "localStopStrings",
    "maxResponse",
    "temperature",
    "ooba",
    "top_p",
  ] as const;
  const [settings, preset] = await Promise.all([
    sql.setting.getMany(["mancerHeader"]),
    presetId
      ? sql.preset.read(presetId, ...presetKeys)
      : Promise.resolve(null),
  ]);
  const mancerHeader = settings.mancerHeader ?? "";
  const textgenWebUIStreamURL =
    preset?.textgenWebUIStreamURL ?? "wss://localhost/api/";
  const textgenWebUIBlockingURL =
    preset?.textgenWebUIBlockingURL ?? "https://localhost/api/";
  const localStopStrings = preset?.localStopStrings;
  const maxResponse = preset?.maxResponse ?? 300;
  const presetTemperature = preset?.temperature ?? 80;
  const ooba = preset?.ooba ?? defaultOoba;
  const topP = preset?.top_p ?? 1;
  const aiModel = arg.aiModel;
  const maxTokens = arg.maxTokens;
  const currentChar = toTemplateCharacter(await resolveRequestCharacter(arg));
  const useStreaming = arg.useStreaming;
  const abortSignal = arg.abortSignal;
  const streamUrl = textgenWebUIStreamURL.replace(
    /\/api.*/,
    "/api/v1/stream",
  );
  const blockingUrl = textgenWebUIBlockingURL.replace(
    /\/api.*/,
    "/api/v1/generate",
  );
  let bodyTemplate: { [key: string]: any } = {};
  const prompt = await applyChatTemplate(formated, {
    currentChar,
    chatTarget: arg.triggerTarget,
  });
  let stopStrings = await getStopStrings(false);
  if (localStopStrings) {
    const parserContext = await resolveRequestParserContext(arg);
    stopStrings = localStopStrings.map((v) => {
      return risuChatParser(v.replace(/\\n/g, "\n"), parserContext);
    });
  }

  bodyTemplate = {
    max_new_tokens: maxResponse,
    do_sample: ooba.do_sample,
    temperature: presetTemperature / 100,
    top_p: ooba.top_p,
    typical_p: ooba.typical_p,
    repetition_penalty: ooba.repetition_penalty,
    encoder_repetition_penalty: ooba.encoder_repetition_penalty,
    top_k: ooba.top_k,
    min_length: ooba.min_length,
    no_repeat_ngram_size: ooba.no_repeat_ngram_size,
    num_beams: ooba.num_beams,
    penalty_alpha: ooba.penalty_alpha,
    length_penalty: ooba.length_penalty,
    early_stopping: false,
    truncation_length: maxTokens,
    ban_eos_token: ooba.ban_eos_token,
    stopping_strings: stopStrings,
    seed: -1,
    add_bos_token: ooba.add_bos_token,
    topP: topP,
    prompt: prompt,
  };

  const headers: Record<string, string> =
    aiModel === "textgen_webui"
      ? {}
      : {
          "X-API-KEY": mancerHeader,
        };

  bodyTemplate = applyAdditionalParameters(
    bodyTemplate,
    headers,
    await getAdditionalParameters(aiModel),
  );

  if (arg.previewBody) {
    return {
      type: "success",
      result: JSON.stringify({
        url: blockingUrl,
        body: bodyTemplate,
        headers: headers,
      }),
    };
  }

  if (useStreaming) {
    const oobaboogaSocket = new WebSocket(streamUrl);
    const statusCode = await new Promise((resolve) => {
      oobaboogaSocket.onopen = () => resolve(0);
      oobaboogaSocket.onerror = () => resolve(1001);
      oobaboogaSocket.onclose = ({ code }) => resolve(code);
    });
    if (abortSignal?.aborted || statusCode !== 0) {
      oobaboogaSocket.close();
      return {
        type: "fail",
        result:
          abortSignal?.reason ||
          `WebSocket connection failed to '${streamUrl}' failed!`,
      };
    }

    const close = () => {
      oobaboogaSocket.close();
    };
    const stream = new ReadableStream({
      start(controller) {
        let readed = "";
        oobaboogaSocket.onmessage = (event) => {
          const json = JSON.parse(event.data);
          if (json.event === "stream_end") {
            close();
            controller.close();
            return;
          }
          if (json.event !== "text_stream") return;
          readed += json.text;
          controller.enqueue(readed);
        };
        oobaboogaSocket.send(JSON.stringify(bodyTemplate));
      },
      cancel() {
        close();
      },
    });
    oobaboogaSocket.onerror = close;
    oobaboogaSocket.onclose = close;
    abortSignal?.addEventListener("abort", close);

    return {
      type: "streaming",
      result: stream,
    };
  }

  const res = await globalFetch(blockingUrl, {
    body: bodyTemplate,
    headers: headers,
    abortSignal,
    chatId: arg.chatId,
  });

  const dat = res.data as any;
  if (res.ok) {
    try {
      const result: string = dat.results[0].text ?? "";

      return {
        type: "success",
        result: await unstringlizeChat(
          result,
          formated,
          currentChar?.name ?? "",
          arg.triggerTarget,
        ),
      };
    } catch (error) {
      return {
        type: "fail",
        result: language.errors.httpError + `${error}`,
      };
    }
  } else {
    return {
      type: "fail",
      result: language.errors.httpError + `${JSON.stringify(res.data)}`,
    };
  }
}

export async function requestOoba(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const formated = arg.formated;
  const sql = await getSqlStorage();
  const activePreset = await sql.preset.active.get();
  const presetId =
    activePreset?.id ??
    (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ??
    null;
  const preset = presetId
    ? await sql.preset.read(
        presetId,
        "localStopStrings",
        "PresensePenalty",
        "frequencyPenalty",
        "top_p",
        "textgenWebUIBlockingURL",
        "reverseProxyOobaArgs",
      )
    : null;
  const localStopStrings = preset?.localStopStrings;
  const presencePenalty = preset?.PresensePenalty ?? 70;
  const frequencyPenalty = preset?.frequencyPenalty ?? 70;
  const topP = preset?.top_p ?? 1;
  const textgenWebUIBlockingURL =
    preset?.textgenWebUIBlockingURL ?? "https://localhost/api/";
  const reverseProxyOobaArgs = preset?.reverseProxyOobaArgs ?? {
    mode: "instruct",
  };
  const aiModel = arg.aiModel;
  const maxTokens = arg.maxTokens;
  const temperature = arg.temperature;
  const currentChar = toTemplateCharacter(await resolveRequestCharacter(arg));
  const prompt = await applyChatTemplate(formated, {
    currentChar,
    chatTarget: arg.triggerTarget,
  });
  let stopStrings = await getStopStrings(false);
  if (localStopStrings) {
    const parserContext = await resolveRequestParserContext(arg);
    stopStrings = localStopStrings.map((v) => {
      return risuChatParser(v.replace(/\\n/g, "\n"), parserContext);
    });
  }

  let bodyTemplate: Record<string, any> = {
    prompt: prompt,
    presence_penalty: arg.PresensePenalty || presencePenalty / 100,
    frequency_penalty: arg.frequencyPenalty || frequencyPenalty / 100,
    logit_bias: {},
    max_tokens: maxTokens,
    stop: stopStrings,
    temperature: temperature,
    top_p: topP,
  };

  const url = new URL(textgenWebUIBlockingURL);
  url.pathname = "/v1/completions";
  const urlStr = url.toString();

  const OobaBodyTemplate = reverseProxyOobaArgs;
  for (const [key, value] of Object.entries(OobaBodyTemplate)) {
    if (value !== undefined && value !== null && OobaParams.includes(key)) {
      bodyTemplate[key] = value;
    } else if (bodyTemplate[key]) delete bodyTemplate[key];
  }

  const headers: Record<string, string> = {};
  bodyTemplate = applyAdditionalParameters(
    bodyTemplate,
    headers,
    await getAdditionalParameters(aiModel),
  );

  if (arg.previewBody) {
    return {
      type: "success",
      result: JSON.stringify({
        url: urlStr,
        body: bodyTemplate,
        headers: headers,
      }),
    };
  }

  const response = await globalFetch(urlStr, {
    body: bodyTemplate,
    headers: headers,
    chatId: arg.chatId,
    abortSignal: arg.abortSignal,
  });

  if (!response.ok) {
    return {
      type: "fail",
      result: language.errors.httpError + `${JSON.stringify(response.data)}`,
    };
  }

  const text: string = response.data.choices[0].text ?? "";
  return {
    type: "success",
    result: text.replace(/##\n/g, ""),
  };
}

export async function requestKobold(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const formated = arg.formated;
  const sql = await getSqlStorage();
  const activePreset = await sql.preset.active.get();
  const presetId =
    activePreset?.id ??
    (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ??
    null;
  const preset = presetId
    ? await sql.preset.read(presetId, "koboldURL", "maxContext")
    : null;
  const koboldURL = preset?.koboldURL ?? "";
  const maxContext = preset?.maxContext ?? 4000;
  const maxTokens = arg.maxTokens;
  const abortSignal = arg.abortSignal;
  const currentChar = toTemplateCharacter(await resolveRequestCharacter(arg));

  const prompt = await applyChatTemplate(formated, {
    currentChar,
    chatTarget: arg.triggerTarget,
  });
  const url = new URL(koboldURL);
  if (url.pathname.length < 3) url.pathname = "api/v1/generate";

  let body = (await applyParameters(
    {
      prompt: prompt,
      max_length: maxTokens,
      max_context_length: maxContext,
      n: 1,
    },
    ["temperature", "top_p", "repetition_penalty", "top_k", "top_a"],
    {
      repetition_penalty: "rep_pen",
    },
    arg.mode,
    {
      modelId: arg.aiModel,
    },
  )) as KoboldGenerationInputSchema;

  const headers: Record<string, string> = {
    "content-type": "application/json",
  };

  body = applyAdditionalParameters(
    body,
    headers,
    await getAdditionalParameters(arg.aiModel),
  ) as KoboldGenerationInputSchema;

  if (arg.previewBody) {
    return {
      type: "success",
      result: JSON.stringify({
        url: url.toString(),
        body: body,
        headers: headers,
      }),
    };
  }

  const da = await globalFetch(url.toString(), {
    method: "POST",
    body: body,
    headers: headers,
    abortSignal,
    chatId: arg.chatId,
  });

  if (!da.ok) {
    return {
      type: "fail",
      result: typeof da.data === "string" ? da.data : JSON.stringify(da.data),
      noRetry: true,
    };
  }

  const data = da.data;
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

export interface KoboldGenerationInputSchema extends KoboldSamplerSettingsSchema {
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
