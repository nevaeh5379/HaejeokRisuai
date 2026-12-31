import {
  jsonRpcPayloadSchema,
  type JsonRpcPayload,
} from "../../mcp/mcpParsing";
import {
  parseGoogleToolResponseValue,
  type RequestJsonValue,
} from "../../boundaries/request";
import type { MultiModal } from "@risuai/chat-core/types.ts";
import type { GeminiChat, GeminiPart } from "@risuai/chat-core/googleProvider.ts";
import { callTool, decodeToolCall, encodeToolCall } from "../../mcp/mcp";
import type { RequestDataArgumentExtended } from "../requestContracts";
import { resolveRequestToolContext } from "../requestContext";
import {
  storedInlaySignatureSchema,
  type GoogleFunctionCallPayload,
} from "./schemas";
import type {
  GoogleChatPayload,
  GooglePartPayload,
} from "./types";

type ToolCallSegment =
  | {
      type: "text";
      content: string;
      role: GoogleChatPayload["role"];
    }
  | {
      type: "functionCall";
      name: string;
      args: object | null;
      responseTexts: string[];
    };

/**
 * Resolves a stored Google signature modal into a thought signature part.
 * 저장된 Google 서명 모달을 사고 서명 파트로 변환함.
 */
export function resolveGoogleStoredSignature(
  modal: MultiModal,
  sourceIds: (string | undefined)[],
): GooglePartPayload | null {
  const parsedBytes = Buffer.from(modal.base64, "base64").toString("utf-8");
  const parsed = storedInlaySignatureSchema.safeParse(JSON.parse(parsedBytes));
  if (!parsed.success) return null;
  if (!sourceIds.includes(parsed.data.source)) return null;
  return {
    thought: true,
    thoughtSignature: parsed.data.signatures[0].content,
  };
}

function extractToolResponseTexts(
  response: Awaited<ReturnType<typeof decodeToolCall>>,
): string[] {
  if (!response) return [];
  const texts: string[] = [];
  for (const item of response.response) {
    if (item.type === "text") texts.push(item.text);
  }
  return texts;
}

async function decodeSegments(
  text: string,
  role: GoogleChatPayload["role"],
  matches: RegExpMatchArray[],
  arg: RequestDataArgumentExtended,
): Promise<ToolCallSegment[]> {
  const segments: ToolCallSegment[] = [];
  let lastIndex = 0;
  for (const match of matches) {
    const matchIndex = match.index ?? 0;
    if (matchIndex > lastIndex) {
      segments.push({
        type: "text",
        content: text.substring(lastIndex, matchIndex).trim(),
        role,
      });
    }
    const call = await decodeToolCall(match[1]);
    if (call) {
      const tool = arg.tools?.find((item) => item.name === call.call.name);
      if (tool) {
        segments.push({
          type: "functionCall",
          name: call.call.name,
          args: toToolArgsObject(call.call.arg),
          responseTexts: extractToolResponseTexts(call),
        });
      }
    }
    lastIndex = matchIndex + match[0].length;
  }
  if (lastIndex < text.length) {
    segments.push({
      type: "text",
      content: text.substring(lastIndex).trim(),
      role,
    });
  }
  return segments;
}

function insertToolSegments(
  chats: GoogleChatPayload[],
  index: number,
  segments: ToolCallSegment[],
): number {
  let insertIndex = index + 1;
  for (const segment of segments) {
    if (segment.type === "text") {
      if (segment.content.trim()) {
        chats.splice(insertIndex, 0, {
          role: segment.role,
          parts: [{ text: segment.content }],
        });
        insertIndex++;
      }
      continue;
    }
    chats.splice(insertIndex, 0, {
      role: "model",
      parts: [
        {
          functionCall: {
            name: segment.name,
            args: segment.args,
          },
        },
      ],
    });
    insertIndex++;
    chats.splice(insertIndex, 0, {
      parts: [
        {
          functionResponse: {
            name: segment.name,
            response: { data: segment.responseTexts },
          },
        },
      ],
    });
    insertIndex++;
  }
  return insertIndex;
}

type ExpandToolPartContext = {
  chats: GoogleChatPayload[];
  index: number;
  part: GooglePartPayload;
  role: GoogleChatPayload["role"];
  arg: RequestDataArgumentExtended;
};

function toToolArgsObject(arg: JsonRpcPayload | undefined): object | null {
  return typeof arg === "object" ? arg : null;
}

function toJsonRpcArg(args: object | null): JsonRpcPayload | undefined {
  if (args === null) return null;
  const parsed = jsonRpcPayloadSchema.safeParse(args);
  return parsed.success ? parsed.data : undefined;
}

async function expandSingleToolCallPart(
  context: ExpandToolPartContext,
): Promise<number | null> {
  const { chats, index, part, role, arg } = context;
  const text = part.text;
  if (!text) return null;
  const matches = [...text.matchAll(/<tool_call>(.*?)<\/tool_call>/g)];
  if (matches.length === 0) return null;

  const segments = await decodeSegments(text, role, matches, arg);
  if (segments.length > 0 && segments[0].type === "text") {
    const firstContent = segments[0].content;
    part.text = firstContent.trim() ? firstContent : "";
    segments.shift();
  } else {
    part.text = "";
  }
  const shouldRemoveCurrentPart = !part.text.trim();
  const insertIndex = insertToolSegments(chats, index, segments);
  if (shouldRemoveCurrentPart) {
    chats.splice(index, 1);
    return insertIndex - 2;
  }
  return insertIndex - 1;
}

/**
 * Expands remembered `<tool_call>` text segments into Google chat function parts.
 * 기억된 `<tool_call>` 텍스트 구간을 Google 채팅 함수 파트로 확장함.
 */
export async function expandGoogleToolCallParts(
  chats: GoogleChatPayload[],
  arg: RequestDataArgumentExtended,
): Promise<void> {
  let index = 0;
  while (index < chats.length) {
    const chat = chats[index];
    for (let partIndex = 0; partIndex < chat.parts.length; partIndex++) {
      const part = chat.parts[partIndex];
      if (!part.text || !part.text.includes("<tool_call>")) continue;
      const nextIndex = await expandSingleToolCallPart({
        chats,
        index,
        part,
        role: chat.role,
        arg,
      });
      if (nextIndex !== null) index = nextIndex;
    }
    index += 1;
  }
}

function parseGoogleToolResponse(text: string): RequestJsonValue {
  return parseGoogleToolResponseValue(text);
}

async function executeSingleGoogleCall(
  call: GoogleFunctionCallPayload,
  arg: RequestDataArgumentExtended,
  callCodes: string[],
): Promise<GooglePartPayload[]> {
  const parts: GooglePartPayload[] = [];
  const tool = arg.tools?.find((item) => item.name === call.name);
  if (!tool) {
    parts.push({
      functionResponse: {
        name: call.name,
        response: `Tool ${call.name} not found.`,
      },
    });
    return parts;
  }

  const results = (
    await callTool(
      tool.name,
      toJsonRpcArg(call.args),
      tool.mcpURL,
      resolveRequestToolContext(arg),
    )
  ).filter((item) => item.type === "text");
  if (results.length === 0) {
    parts.push({
      functionResponse: {
        name: call.name,
        response: "No response from tool.",
      },
    });
  }
  if (arg.rememberToolUsage) {
    callCodes.push(
      await encodeToolCall({
        call: {
          id: call.id ?? "",
          name: call.name,
          arg: toJsonRpcArg(call.args),
        },
        response: results,
      }),
    );
  }
  for (const result of results) {
    const data = parseGoogleToolResponse(result.text);
    parts.push({
      functionResponse: {
        name: call.name,
        response: { data },
      },
    });
  }
  return parts;
}

/**
 * Executes Google function calls and builds function response parts.
 * Google 함수 호출을 실행하고 함수 응답 파트를 생성함.
 */
export async function executeGoogleToolCalls(
  calls: GoogleFunctionCallPayload[],
  arg: RequestDataArgumentExtended,
): Promise<{ functionParts: GooglePartPayload[]; callCodes: string[] }> {
  const functionParts: GooglePartPayload[] = [];
  const callCodes: string[] = [];
  for (const call of calls) {
    const parts = await executeSingleGoogleCall(call, arg, callCodes);
    functionParts.push(...parts);
  }
  return { functionParts, callCodes };
}

export function toGeminiParts(parts: GooglePartPayload[]): GeminiPart[] {
  return parts;
}

export function toGeminiChats(chats: GoogleChatPayload[]): GeminiChat[] {
  return chats;
}
