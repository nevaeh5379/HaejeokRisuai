import { getInlayAsset } from "../../../files/inlays";
import type {
  ChatModelResponse,
  MultiModal,
  OpenAIChat,
} from "@risuai/chat-core/types.ts";
import type {
  requestDataArgument,
  StreamResponseChunk,
} from "../../../request/requestContracts";
import { z } from "zod";

const luaOptionsSchema = z.object({
  streaming: z.boolean().optional(),
  mode: z.string().optional(),
  schema: z.unknown().optional(),
  maxTokens: z.unknown().optional(),
});

const luaPromptMessageSchema = z.object({
  role: z.string(),
  content: z.string().nullish(),
});

const luaPromptSchema = z.array(luaPromptMessageSchema);

const INLAY_PATTERN = /{{(inlay|inlayed|inlayeddata)::(.+?)}}/g;

/**
 * Parses a JSON options string passed from a Lua/Python script.
 * Returns an empty object when the string is missing, invalid JSON, or not an object.
 *
 * Lua/Python 스크립트에서 전달된 JSON 옵션 문자열을 해석함.
 * 문자열이 없거나 잘못된 JSON이거나 객체가 아닌 경우 빈 객체를 반환함.
 */
export const parseLuaOptions = (
  optionsStr?: string,
): z.infer<typeof luaOptionsSchema> => {
  if (!optionsStr) return {};

  try {
    const parsed: unknown = JSON.parse(optionsStr);
    const result = luaOptionsSchema.safeParse(parsed);
    return result.success ? result.data : {};
  } catch {
    return {};
  }
};

/**
 * Validates optional `schema` and `maxTokens` fields for Lua LLM/axLLM requests.
 * Lua LLM/axLLM 요청의 선택적 `schema` 및 `maxTokens` 필드를 검증함.
 */
export function parseLuaRequestOptions(options: {
  schema?: unknown;
  maxTokens?: unknown;
}):
  | {
      request: Pick<
        requestDataArgument,
        "schema" | "extractJson" | "maxTokens"
      >;
    }
  | { error: string } {
  const request: Pick<
    requestDataArgument,
    "schema" | "extractJson" | "maxTokens"
  > = {};

  if (options.maxTokens !== undefined && options.maxTokens !== null) {
    const maxTokens = options.maxTokens;
    if (
      typeof maxTokens !== "number" ||
      !Number.isInteger(maxTokens) ||
      maxTokens <= 0
    ) {
      return { error: "maxTokens must be a positive integer" };
    }
    request.maxTokens = maxTokens;
  }

  const schema =
    typeof options.schema === "string"
      ? options.schema
      : options.schema && typeof options.schema === "object"
        ? JSON.stringify(options.schema)
        : "";
  if (schema.trim() !== "") {
    if (!/^(export )?interface /.test(schema)) {
      try {
        const parsed: unknown = JSON.parse(schema);
        if (!parsed || typeof parsed !== "object") {
          return { error: "schema must be a JSON Schema object" };
        }
      } catch {
        return { error: "schema must be a JSON Schema object" };
      }
    }
    request.schema = schema;
    request.extractJson = "";
  }

  return { request };
}

/**
 * Maps a Lua prompt role name to an OpenAI chat role.
 * Lua 프롬프트 역할 이름을 OpenAI 채팅 역할로 매핑함.
 *
 * @param role - Raw role string from the Lua payload. Lua 페이로드의 원본 역할 문자열.
 * @returns Normalized OpenAI chat role. 정규화된 OpenAI 채팅 역할.
 */
function normalizePromptRole(role: string): OpenAIChat["role"] {
  switch (role) {
    case "system":
    case "sys":
      return "system";
    case "user":
      return "user";
    case "assistant":
    case "bot":
    case "char":
    default:
      return "assistant";
  }
}

/**
 * Parses a Lua prompt JSON payload into chat messages at the bridge boundary.
 * 브리지 경계에서 Lua 프롬프트 JSON 페이로드를 채팅 메시지로 해석함.
 *
 * @param promptStr - JSON string supplied by the Lua script. Lua 스크립트가 제공한 JSON 문자열.
 * @returns Normalized OpenAI chat messages. 정규화된 OpenAI 채팅 메시지.
 */
export function parseLuaPrompt(promptStr: string): OpenAIChat[] {
  const raw: unknown = JSON.parse(promptStr);
  return luaPromptSchema.parse(raw).map((dict) => ({
    content: dict.content ?? "",
    role: normalizePromptRole(dict.role),
  }));
}

/**
 * Removes inlay placeholders from a message and collects their asset IDs.
 * 메시지에서 인레이 자리표시자를 제거하고 해당 에셋 ID를 수집함.
 *
 * @param message - Message whose inlay markers are extracted. 인레이 마커를 추출할 메시지.
 * @returns Inlay asset identifiers referenced by the message. 메시지가 참조하는 인레이 에셋 식별자.
 */
function extractInlayIds(message: OpenAIChat): string[] {
  const inlays: string[] = [];
  message.content = message.content.replace(
    INLAY_PATTERN,
    (_match: string, kind: string, inlayId: string) => {
      if (message.role === "assistant") {
        if (inlayId && kind === "inlayeddata") inlays.push(inlayId);
      } else if (inlayId) {
        inlays.push(inlayId);
      }
      return "";
    },
  );
  return inlays;
}

/**
 * Loads one inlay asset as a multimodal payload.
 * 하나의 인레이 에셋을 멀티모달 페이로드로 불러옴.
 *
 * @param inlayId - Inlay asset identifier. 인레이 에셋 식별자.
 * @returns Multimodal payload, or null when the asset is missing. 멀티모달 페이로드 에셋이 없으면 null.
 */
async function loadInlayMultimodal(
  inlayId: string,
): Promise<MultiModal | null> {
  const inlayData = await getInlayAsset(inlayId);
  if (!inlayData) return null;
  return {
    type: inlayData.type,
    base64: inlayData.data,
    width: inlayData.width,
    height: inlayData.height,
  };
}

/**
 * Expands inlay markers in prompt messages into multimodal attachments.
 * 프롬프트 메시지의 인레이 마커를 멀티모달 첨부로 확장함.
 *
 * @param promptbody - Messages to expand in place. 제자리에서 확장할 메시지.
 */
export async function expandLuaMultimodal(
  promptbody: OpenAIChat[],
): Promise<void> {
  for (const msg of promptbody) {
    const multimodals: MultiModal[] = [];
    for (const inlay of extractInlayIds(msg)) {
      const multimodal = await loadInlayMultimodal(inlay);
      if (multimodal) multimodals.push(multimodal);
    }
    msg.multimodals = multimodals.length > 0 ? multimodals : undefined;
  }
}

/**
 * Serializes a chat model response into the JSON string expected by Lua.
 * 채팅 모델 응답을 Lua가 기대하는 JSON 문자열로 직렬화함.
 *
 * @param result - Chat model response to serialize. 직렬화할 채팅 모델 응답.
 * @returns JSON string with success and result fields. success 및 result 필드를 가진 JSON 문자열.
 */
export async function serializeLuaLlmResult(
  result: ChatModelResponse,
): Promise<string> {
  if (result.type === "fail") {
    return JSON.stringify({
      success: false,
      result: "Error: " + result.result,
    });
  }
  if (result.type === "streaming") {
    try {
      return JSON.stringify({
        success: true,
        result: await collectLuaStreamText(result.result),
      });
    } catch (error) {
      return JSON.stringify({
        success: false,
        result: "Error: " + String(error),
      });
    }
  }
  if (result.type === "multiline") {
    return JSON.stringify({
      success: false,
      result: result.result,
    });
  }
  return JSON.stringify({
    success: true,
    result: result.result,
  });
}

/**
 * Reads a chat response stream chunk by chunk and collects the streamed text.
 * The most recent string chunk wins, and the reader lock is always released.
 *
 * 채팅 응답 스트림을 청크 단위로 읽으며 스트리밍된 텍스트를 수집함.
 * 가장 마지막에 받은 문자열 청크가 우선되며, 리더 락은 항상 해제됨.
 */
export const collectLuaStreamText = async (
  stream: ReadableStream<StreamResponseChunk>,
) => {
  const reader = stream.getReader();
  let text = "";

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (typeof value["0"] === "string") text = value["0"];
    }
  } finally {
    reader.releaseLock();
  }

  return text;
};
