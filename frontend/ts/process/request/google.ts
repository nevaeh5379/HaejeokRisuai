import { z } from "zod";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import {
  GOOGLE_GENERATION_PARAMETER_RENAMES,
  buildGoogleGenerateContentUrl,
  buildGoogleSafetySettings,
  finalizeGoogleGenerationConfig,
  mergeGoogleConsecutiveChats,
  prepareGoogleConversation,
  selectGoogleGenerationParameters,
  selectGoogleVertexRegion,
} from "@risuai/chat-core/googleProvider.ts";
import { LLMFlags, LLMFormat } from "src/ts/model/modellist";
import { simplifySchema } from "src/ts/util/util";
import { alertError } from "src/ts/gui/alert";
import type {
  RequestDataArgumentExtended,
  requestDataResponse,
} from "./requestContracts";
import { resolveRequestParserContext } from "./requestContext";
import {
  applyAdditionalParameters,
  applyParameters,
  getAdditionalParameters,
} from "./shared";
import { readPresetFields } from "./openAI/shared";
import { generateVertexToken } from "./google/vertex";
import {
  expandGoogleToolCallParts,
  resolveGoogleStoredSignature,
  toGeminiChats,
} from "./google/conversation";
import { requestGoogle } from "./google/request";
import {
  addPropertyOrdering,
  getGeneralJSONSchema,
} from "../templates/jsonSchema";
import type {
  GoogleChatPayload,
  GoogleGenerationConfigBody,
  GoogleRequestBody,
  GoogleSafetySettingPayload,
} from "./google/types";

type GoogleCloudConfig = {
  sql: Awaited<ReturnType<typeof getSqlStorage>>;
  saveSignatures: boolean;
  gptVisionQuality: string;
  googleSettings: { accessToken?: string; projectId?: string };
  vertexRegion: string;
  vertexAccessToken: string;
  vertexAccessTokenExpires: number;
  vertexClientEmail: string;
  vertexPrivateKey: string;
  googleSafetySettings: Record<string, string>;
  jsonSchemaEnabled: boolean;
};

function buildGeneralGoogleConfig(
  settings: Partial<
    Pick<SettingFields, "saveSignatures" | "gptVisionQuality" | "google">
  >,
  preset: {
    googleSafetySettings?: PresetFields["googleSafetySettings"];
    jsonSchemaEnabled?: boolean;
  } | null,
) {
  return {
    saveSignatures: settings.saveSignatures ?? false,
    gptVisionQuality: settings.gptVisionQuality ?? "low",
    googleSettings: settings.google ?? { accessToken: "", projectId: "" },
    googleSafetySettings: preset?.googleSafetySettings ?? {},
    jsonSchemaEnabled: preset?.jsonSchemaEnabled ?? false,
  };
}

function buildVertexGoogleConfig(
  settings: Partial<
    Pick<
      SettingFields,
      | "vertexRegion"
      | "vertexAccessToken"
      | "vertexAccessTokenExpires"
      | "vertexClientEmail"
      | "vertexPrivateKey"
    >
  >,
) {
  return {
    vertexRegion: settings.vertexRegion ?? "global",
    vertexAccessToken: settings.vertexAccessToken ?? "",
    vertexAccessTokenExpires: settings.vertexAccessTokenExpires ?? 0,
    vertexClientEmail: settings.vertexClientEmail ?? "",
    vertexPrivateKey: settings.vertexPrivateKey ?? "",
  };
}

async function readGoogleCloudConfig(): Promise<GoogleCloudConfig> {
  const sql = await getSqlStorage();
  const [settings, preset] = await Promise.all([
    sql.setting.getMany([
      "saveSignatures",
      "gptVisionQuality",
      "google",
      "vertexRegion",
      "vertexAccessToken",
      "vertexAccessTokenExpires",
      "vertexClientEmail",
      "vertexPrivateKey",
    ]),
    readPresetFields(["googleSafetySettings", "jsonSchemaEnabled"], sql),
  ]);
  return {
    sql,
    ...buildGeneralGoogleConfig(settings, preset),
    ...buildVertexGoogleConfig(settings),
  };
}

async function prepareGoogleCloudChat(
  arg: RequestDataArgumentExtended,
  saveSignatures: boolean,
): Promise<{ chats: GoogleChatPayload[]; systemPrompt: string }> {
  const formated = arg.formated;
  const preparedConversation = prepareGoogleConversation(formated, {
    hasImageInput: arg.modelInfo.flags.includes(LLMFlags.hasImageInput),
    hasAudioInput: arg.modelInfo.flags.includes(LLMFlags.hasAudioInput),
    hasVideoInput: arg.modelInfo.flags.includes(LLMFlags.hasVideoInput),
    resolveSignature: (modal) => {
      if (modal.type !== "signature" || !saveSignatures) return null;
      return resolveGoogleStoredSignature(modal, [
        arg.modelInfo.internalID,
        arg.modelInfo.id,
      ]);
    },
  });
  if (preparedConversation.consumedLeadingSystem) formated.shift();
  const chats: GoogleChatPayload[] = preparedConversation.chats;
  await expandGoogleToolCallParts(chats, arg);
  mergeGoogleConsecutiveChats(toGeminiChats(chats));
  return { chats, systemPrompt: preparedConversation.systemPrompt };
}

async function buildGoogleGenerationConfig(
  arg: RequestDataArgumentExtended,
): Promise<GoogleGenerationConfigBody> {
  const para = selectGoogleGenerationParameters(arg.modelInfo.parameters, {
    thinking:
      arg.modelInfo.flags.includes(LLMFlags.geminiThinking) ||
      arg.modelInfo.flags.includes(LLMFlags.geminiThinkingLevel),
  });
  const generationConfig = await applyParameters(
    { maxOutputTokens: arg.maxTokens },
    para,
    GOOGLE_GENERATION_PARAMETER_RENAMES,
    arg.mode,
    {
      ignoreTopKIfZero: true,
      modelId: arg.modelInfo.id,
    },
  );
  return { ...generationConfig };
}

function buildGoogleTools(arg: RequestDataArgumentExtended) {
  return {
    functionDeclarations: (arg.tools ?? []).map((tool, index) => {
      console.log(tool.name, index);
      return {
        name: tool.name,
        description: tool.description,
        parameters: z.json().parse(simplifySchema(tool.inputSchema)),
      };
    }),
  };
}

async function buildGoogleBody(
  arg: RequestDataArgumentExtended,
  config: GoogleCloudConfig,
  chats: GoogleChatPayload[],
  systemPrompt: string,
): Promise<GoogleRequestBody> {
  const safetySettings: GoogleSafetySettingPayload[] = buildGoogleSafetySettings(
    {
      includeCivicIntegrity: !arg.modelInfo.flags.includes(
        LLMFlags.noCivilIntegrity,
      ),
      settings: config.googleSafetySettings,
    },
  );
  const body: GoogleRequestBody = {
    contents: chats,
    generation_config: await buildGoogleGenerationConfig(arg),
    safetySettings,
    systemInstruction: { parts: [{ text: systemPrompt }] },
    tools: buildGoogleTools(arg),
  };
  if (systemPrompt === "") delete body.systemInstruction;

  const finalizedGeneration = finalizeGoogleGenerationConfig(
    body.generation_config,
    {
      thinking:
        arg.modelInfo.flags.includes(LLMFlags.geminiThinking) ||
        arg.modelInfo.flags.includes(LLMFlags.geminiThinkingLevel),
      thinkingNoMinimal: arg.modelInfo.flags.includes(
        LLMFlags.geminiThinkingNoMinimal,
      ),
      useStreaming: arg.useStreaming,
      hasAudioOutput: arg.modelInfo.flags.includes(LLMFlags.hasAudioOutput),
      hasImageOutput: arg.modelInfo.flags.includes(LLMFlags.hasImageOutput),
      imageResponse: arg.imageResponse,
      highMediaResolution: config.gptVisionQuality === "high",
    },
  );
  arg.useStreaming = finalizedGeneration.useStreaming;
  return body;
}

async function applyGoogleJsonSchema(
  body: GoogleRequestBody,
  arg: RequestDataArgumentExtended,
  jsonSchemaEnabled: boolean,
): Promise<void> {
  if (!jsonSchemaEnabled && !arg.schema) return;
  body.generation_config.response_mime_type = "application/json";
  body.generation_config.response_schema = addPropertyOrdering(
    z.json().parse(
      await getGeneralJSONSchema(
        arg.schema,
        ["$schema", "additionalProperties"],
        await resolveRequestParserContext(arg),
      ),
    ),
  );
  console.log(body.generation_config.response_schema);
}

async function applyVertexAuthorization(
  headers: Record<string, string>,
  arg: RequestDataArgumentExtended,
  config: GoogleCloudConfig,
): Promise<requestDataResponse | null> {
  if (arg.modelInfo.format !== LLMFormat.VertexAIGemini) return null;
  if (config.vertexAccessTokenExpires >= Date.now()) {
    headers["Authorization"] = "Bearer " + config.vertexAccessToken;
    return null;
  }
  if (!config.vertexClientEmail || !config.vertexPrivateKey) {
    void alertError(
      "Vertex AI authentication information is missing or incomplete. Please check your settings.",
    );
    return {
      type: "fail",
      result:
        "Vertex AI authentication information is missing or incomplete. Please check your settings.",
    };
  }
  const token = await generateVertexToken(
    config.vertexClientEmail,
    config.vertexPrivateKey,
    config.sql,
  );
  headers["Authorization"] = "Bearer " + token;
  return null;
}

function buildGoogleCustomUrl(
  arg: RequestDataArgumentExtended,
  apiKey: string,
): string {
  let baseURL = arg.customURL ?? "";
  if (!baseURL.endsWith("/")) baseURL += "/";
  const endpoint = arg.useStreaming
    ? "streamGenerateContent"
    : "generateContent";
  const url = new URL(
    `models/${arg.modelInfo.internalID}:${endpoint}`,
    baseURL,
  );
  url.searchParams.set("key", apiKey);
  if (arg.useStreaming) url.searchParams.set("alt", "sse");
  return url.toString();
}

function buildGoogleVertexUrl(
  arg: RequestDataArgumentExtended,
  config: GoogleCloudConfig,
): string {
  const endpoint = arg.useStreaming
    ? "streamGenerateContent?alt=sse"
    : "generateContent";
  const effectiveRegion = selectGoogleVertexRegion(
    arg.modelInfo.internalID ?? "",
    config.vertexRegion,
  );
  const projectId = config.googleSettings.projectId;
  const host =
    effectiveRegion === "global"
      ? "aiplatform.googleapis.com"
      : `${effectiveRegion}-aiplatform.googleapis.com`;
  return `https://${host}/v1/projects/${projectId}/locations/${effectiveRegion}/publishers/google/models/${arg.modelInfo.internalID}:${endpoint}`;
}

function resolveGoogleRequestUrl(
  arg: RequestDataArgumentExtended,
  config: GoogleCloudConfig,
  apiKey: string,
): string {
  if (arg.customURL) return buildGoogleCustomUrl(arg, apiKey);
  if (arg.modelInfo.format === LLMFormat.VertexAIGemini) {
    return buildGoogleVertexUrl(arg, config);
  }
  if (
    arg.modelInfo.format === LLMFormat.GoogleCloud &&
    arg.useStreaming
  ) {
    return `https://generativelanguage.googleapis.com/v1beta/models/${arg.modelInfo.internalID}:streamGenerateContent?key=${apiKey}&alt=sse`;
  }
  return buildGoogleGenerateContentUrl(arg.modelInfo.internalID ?? "", apiKey);
}

/**
 * Sends a Google Cloud or Vertex AI generation request.
 * Google Cloud 또는 Vertex AI 생성 요청을 전송함.
 */
export async function requestGoogleCloudVertex(
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const config = await readGoogleCloudConfig();
  const { chats, systemPrompt } = await prepareGoogleCloudChat(
    arg,
    config.saveSignatures,
  );
  const body = await buildGoogleBody(arg, config, chats, systemPrompt);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const authFailure = await applyVertexAuthorization(headers, arg, config);
  if (authFailure) return authFailure;
  await applyGoogleJsonSchema(body, arg, config.jsonSchemaEnabled);

  const apiKey = arg.key || config.googleSettings.accessToken;
  const url = resolveGoogleRequestUrl(arg, config, apiKey ?? "");
  if (body.tools?.functionDeclarations.length === 0) delete body.tools;
  const finalBody = applyAdditionalParameters(
    body,
    headers,
    await getAdditionalParameters(arg.aiModel),
  );
  if (arg.previewBody) {
    return {
      type: "success",
      result: JSON.stringify({ url, body: finalBody, headers }),
    };
  }
  return await requestGoogle(url, finalBody, headers, arg);
}
