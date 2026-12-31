import { Sha256 } from "@aws-crypto/sha256-js";
import { HttpRequest } from "@smithy/protocol-http";
import { SignatureV4 } from "@smithy/signature-v4";
import { globalFetch } from "src/ts/core/globalApi.svelte";
import type {
  RequestDataArgumentExtended,
  requestDataResponse,
} from "../requestContracts";
import { resolveRequestParserContext } from "../requestContext";
import { applyAdditionalParameters } from "../shared";
import { extractJSON } from "../../templates/jsonSchema";
import { parseResponseWithRaw, stringifyBoundaryResponse } from "../../boundaries/request";
import type { AnthropicMessageResponse } from "./schemas";
import { anthropicMessageResponseSchema } from "./schemas";
import { formatAnthropicContentText } from "./format";
import type { AnthropicRequestBody } from "./types";

type BedrockOptions = {
  body: AnthropicRequestBody;
  arg: RequestDataArgumentExtended;
  apiKey: string;
  additionalParams: [string, string][];
  jsonSchemaEnabled: boolean;
  jsonSchema: string;
};

function getCredentialParts(key: string): {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
} {
  const parts = key.split(":");
  const accessKeyId = parts[0];
  const secretAccessKey = parts[1];
  const region = parts[2];
  if (!accessKeyId || !secretAccessKey || !region) {
    throw new Error("The key assigned to this request is invalid.");
  }
  return { accessKeyId, secretAccessKey, region };
}

function shouldUseGlobalBedrock(internalId: string): boolean {
  const dateText = internalId.match(/(\d{8})/)?.[0];
  if (dateText) {
    const datePart = Number(dateText);
    if (!Number.isNaN(datePart)) return datePart >= 20250929;
  }
  const versionMatch = internalId.match(
    /claude-(?:opus-|sonnet-|haiku-)?(\d+)-(\d+)/,
  );
  if (!versionMatch) return false;
  const majorVersion = Number(versionMatch[1]);
  const minorVersion = Number(versionMatch[2]);
  return majorVersion > 4 || (majorVersion === 4 && minorVersion >= 5);
}

function buildBedrockParams(body: AnthropicRequestBody): AnthropicRequestBody {
  const params: AnthropicRequestBody = {
    ...body,
    anthropic_version: "bedrock-2023-05-31",
  };
  delete params.model;
  delete params.stream;
  if (
    params.thinking?.type === "enabled" ||
    params.thinking?.type === "adaptive"
  ) {
    params.temperature = 1.0;
    delete params.top_k;
    delete params.top_p;
  }
  return params;
}

async function formatBedrockResponse(
  decoded: { parsed: AnthropicMessageResponse | null; rawText: string },
  arg: RequestDataArgumentExtended,
  jsonSchemaEnabled: boolean,
  jsonSchema: string,
): Promise<requestDataResponse> {
  if (!decoded.parsed) {
    return { type: "fail", result: decoded.rawText };
  }
  const response = decoded.parsed;
  if (response.error) {
    return { type: "fail", result: JSON.stringify(response.error) };
  }
  const contents = response.content;
  if (!contents || contents.length === 0) {
    return { type: "fail", result: decoded.rawText };
  }
  const resText = formatAnthropicContentText(contents);
  if (arg.extractJson && jsonSchemaEnabled) {
    return {
      type: "success",
      result: extractJSON(
        resText,
        jsonSchema,
        await resolveRequestParserContext(arg),
      ),
    };
  }
  return { type: "success", result: resText };
}

type SignedBedrockRequest = {
  url: string;
  params: AnthropicRequestBody;
  headers: Record<string, string>;
};

async function prepareSignedBedrockRequest(
  options: BedrockOptions,
): Promise<SignedBedrockRequest> {
  const { body, arg, apiKey, additionalParams } = options;
  const { accessKeyId, secretAccessKey, region } = getCredentialParts(apiKey);
  const host = `bedrock-runtime.${region}.amazonaws.com`;
  const internalId = arg.modelInfo.internalID ?? "";
  const useGlobal = shouldUseGlobalBedrock(internalId);
  const awsModel = useGlobal ? "global." + internalId : "us." + internalId;
  const path = `/model/${awsModel}/invoke`;
  let params = buildBedrockParams(body);
  const bedrockHeaders: Record<string, string> = {
    Host: host,
    "Content-Type": "application/json",
    accept: "application/json",
  };
  if (additionalParams.length > 0) {
    params = applyAdditionalParameters(params, bedrockHeaders, additionalParams);
  }
  const request = new HttpRequest({
    method: "POST",
    protocol: "https:",
    hostname: host,
    path,
    headers: bedrockHeaders,
    body: JSON.stringify(params),
  });
  const signer = new SignatureV4({
    sha256: Sha256,
    credentials: { accessKeyId, secretAccessKey },
    region,
    service: "bedrock",
  });
  const signed = await signer.sign(request);
  return {
    url: `https://${host}${path}`,
    params,
    headers: signed.headers,
  };
}

/**
 * Executes an Anthropic Messages request signed for AWS Bedrock.
 * AWS Bedrock용으로 서명된 Anthropic Messages 요청을 실행함.
 */
export async function executeAnthropicBedrock(
  options: BedrockOptions,
): Promise<requestDataResponse> {
  const { arg, jsonSchemaEnabled, jsonSchema } = options;
  const { url, params, headers: signedHeaders } =
    await prepareSignedBedrockRequest(options);
  if (arg.previewBody) {
    return {
      type: "success",
      result: JSON.stringify({
        url,
        body: params,
        headers: signedHeaders,
      }),
    };
  }
  const res = await globalFetch(url, {
    method: "POST",
    body: params,
    headers: signedHeaders,
    plainFetchForce: true,
    chatId: arg.chatId,
    interceptor: "anthropic_bedrock",
  });
  if (!res.ok) {
    return { type: "fail", result: stringifyBoundaryResponse(res.data) };
  }
  const decoded = parseResponseWithRaw(res.data, anthropicMessageResponseSchema);
  return await formatBedrockResponse(
    {
      parsed: decoded.parsed,
      rawText: decoded.rawText || stringifyBoundaryResponse(res.data),
    },
    arg,
    jsonSchemaEnabled,
    jsonSchema,
  );
}
