import { z } from "zod";
import type { JsonValue } from "@risuai/protocol/json.ts";
import { callTool, encodeToolCall } from "../../mcp/mcp";
import type { RequestDataArgumentExtended } from "../requestContracts";
import { resolveRequestToolContext } from "../requestContext";
import type { OpenAIChatExtra, ToolCall } from "./types";

/**
 * Parses model-generated JSON tool arguments at the provider response boundary.
 * 제공자 응답 경계에서 모델이 생성한 JSON 도구 인자를 파싱합니다.
 */
export function parseToolArguments(argumentsText: string): JsonValue {
  const raw: unknown = JSON.parse(argumentsText);
  return z.json().parse(raw);
}

type ToolCallExecutionOptions = {
  messages: OpenAIChatExtra[];
  arg: RequestDataArgumentExtended;
  callCodes: string[];
  emptyArguments: "skip" | "object";
};

type ToolInvocationContext = {
  toolName: string;
  mcpURL?: string;
  functionName: string;
  functionArgs: JsonValue;
  toolCallId: string;
  options: ToolCallExecutionOptions;
};

async function invokeToolAndAppend(
  context: ToolInvocationContext,
): Promise<void> {
  const { toolName, mcpURL, functionName, functionArgs, toolCallId, options } =
    context;
  const { messages, arg, callCodes } = options;
  const results = (
    await callTool(
      toolName,
      functionArgs,
      mcpURL,
      resolveRequestToolContext(arg),
    )
  ).filter((item) => item.type === "text");
  if (results.length === 0) {
    messages.push({
      role: "tool",
      content: "Tool call failed with no text response",
      tool_call_id: toolCallId,
    });
    return;
  }

  messages.push({
    role: "tool",
    content: results[0].text,
    tool_call_id: toolCallId,
  });
  if (arg.rememberToolUsage) {
    callCodes.push(
      await encodeToolCall({
        call: {
          id: toolCallId,
          name: functionName,
          arg: functionArgs,
        },
        response: results,
      }),
    );
  }
}

async function runSingleToolCall(
  toolCall: ToolCall,
  options: ToolCallExecutionOptions,
): Promise<void> {
  const { messages, arg, emptyArguments } = options;
  const functionName = toolCall.function.name;
  const argumentsText = toolCall.function.arguments;
  if (!functionName) return;
  if (!argumentsText && emptyArguments === "skip") return;

  try {
    const functionArgs = argumentsText ? parseToolArguments(argumentsText) : {};
    if (!arg.tools || arg.tools.length === 0) return;

    const tool = arg.tools.find((item) => item.name === functionName);
    if (!tool) {
      messages.push({
        role: "tool",
        content: "No tool found with name: " + functionName,
        tool_call_id: toolCall.id,
      });
      return;
    }
    await invokeToolAndAppend({
      toolName: tool.name,
      mcpURL: tool.mcpURL,
      functionName,
      functionArgs,
      toolCallId: toolCall.id,
      options,
    });
  } catch (error) {
    messages.push({
      role: "tool",
      content: "Tool call failed with error: " + String(error),
      tool_call_id: toolCall.id,
    });
  }
}

/**
 * Executes a batch of chat tool calls and appends tool-result messages.
 * 채팅 도구 호출 배치를 실행하고 도구 결과 메시지를 추가합니다.
 */
export async function runOpenAIChatToolCalls(
  toolCalls: ToolCall[],
  options: ToolCallExecutionOptions,
): Promise<void> {
  for (const toolCall of toolCalls) {
    await runSingleToolCall(toolCall, options);
  }
}

export type ResponsesToolExecutionResult = {
  outputs: { call_id: string; output: string }[];
  callCodes: string[];
};

async function executeSingleResponsesCall(
  call: { call_id: string; name: string; arguments: string },
  arg: RequestDataArgumentExtended,
): Promise<{ output: string; code?: string }> {
  try {
    const parsed = call.arguments ? parseToolArguments(call.arguments) : {};
    const tool = arg.tools?.find((item) => item.name === call.name);
    if (!tool) return { output: "No tool found with name: " + call.name };

    const used = (
      await callTool(
        tool.name,
        parsed,
        tool.mcpURL,
        resolveRequestToolContext(arg),
      )
    ).filter((item) => item.type === "text");
    if (used.length === 0) {
      return { output: "Tool call failed with no text response" };
    }
    let code: string | undefined;
    if (arg.rememberToolUsage) {
      code = await encodeToolCall({
        call: { id: call.call_id, name: call.name, arg: parsed },
        response: used,
      });
    }
    return { output: used[0].text, code };
  } catch (error) {
    return { output: "Tool call failed with error: " + String(error) };
  }
}

/**
 * Executes Responses API function calls and returns their tool outputs.
 * Responses API 함수 호출을 실행하고 도구 출력을 반환합니다.
 */
export async function runResponsesToolCalls(
  calls: { call_id: string; name: string; arguments: string }[],
  arg: RequestDataArgumentExtended,
): Promise<ResponsesToolExecutionResult> {
  const outputs: { call_id: string; output: string }[] = [];
  const callCodes: string[] = [];
  for (const call of calls) {
    const result = await executeSingleResponsesCall(call, arg);
    outputs.push({ call_id: call.call_id, output: result.output });
    if (result.code) callCodes.push(result.code);
  }
  return { outputs, callCodes };
}
