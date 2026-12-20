import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { language } from "src/lang";
import {
  collectOpenAIToolCalls,
  formatOpenAIReasoningText,
} from "@risuai/chat-core/openAIProvider.ts";
import { alertError } from "src/ts/gui/alert";
import { LLMFlags } from "src/ts/model/modellist";

import { callTool, encodeToolCall } from "../../mcp/mcp";
import { extractJSON } from "../../templates/jsonSchema";
import type {
  RequestDataArgumentExtended,
  requestDataResponse,
} from "../requestContracts";
import {
  resolveRequestParserContext,
  resolveRequestToolContext,
} from "../requestContext";
import type { OpenAIChatExtra, ToolCall } from "./types";

export interface InterpretOpenAINonStreamingOptions {
  ok: boolean;
  data: unknown;
  body: Record<string, any>;
  arg: RequestDataArgumentExtended;
  retry: () => Promise<requestDataResponse>;
}

export async function interpretOpenAINonStreamingResponse(
  options: InterpretOpenAINonStreamingOptions,
): Promise<requestDataResponse> {
  const { ok, data, body, arg, retry } = options;
  const sql = await getSqlStorage();
  const activePreset = await sql.preset.active.get();
  const targetPresetId =
    activePreset?.id ??
    (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ??
    null;
  const [preset, settings] = await Promise.all([
    targetPresetId
      ? sql.preset.read(targetPresetId, "jsonSchemaEnabled")
      : Promise.resolve(null),
    sql.setting.getMany(["simplifiedToolUse", "requestRetrys"]),
  ]);
  const jsonSchemaEnabled = preset?.jsonSchemaEnabled ?? false;
  const simplifiedToolUse = settings.simplifiedToolUse ?? false;
  const requestRetrys = settings.requestRetrys ?? 2;
  async function processTextResponse(dat: any): Promise<string> {
    if (dat?.choices[0]?.text) {
      const text = dat.choices[0].text as string;
      if (arg.extractJson && (jsonSchemaEnabled || arg.schema)) {
        try {
          const parsed = JSON.parse(text);
          const extracted = extractJSON(
            parsed,
            arg.extractJson,
            await resolveRequestParserContext(arg),
          );
          return extracted;
        } catch (error) {
          console.log(error);
          return text;
        }
      }

      return text;
    }
    if (arg.extractJson && (jsonSchemaEnabled || arg.schema)) {
      return extractJSON(
        dat.choices[0].message.content,
        arg.extractJson,
        await resolveRequestParserContext(arg),
      );
    }

    return formatOpenAIReasoningText(dat, {
      deepSeekThinkingOutput: arg.modelInfo.flags.includes(
        LLMFlags.deepSeekThinkingOutput,
      ),
    });
  }

  const dat = data as any;

  if (ok) {
    try {
      // Collect all tool_calls from all choices
      const allToolCalls = collectOpenAIToolCalls(dat) as ToolCall[];

      // Replace choices[0].message.tool_calls with all collected tool calls
      if (dat.choices?.[0]?.message && allToolCalls.length > 0) {
        dat.choices[0].message.tool_calls = allToolCalls;
      }

      if (
        dat.choices?.[0]?.message?.tool_calls &&
        dat.choices[0].message.tool_calls.length > 0
      ) {
        const toolCalls = dat.choices[0].message.tool_calls as ToolCall[];

        const messages = body.messages as OpenAIChatExtra[];

        messages.push(dat.choices[0].message);

        // Remove the last message content if simplifiedToolUse is enabled
        if (
          simplifiedToolUse &&
          messages[messages.length - 1].content
        ) {
          messages[messages.length - 1].content = "";
        }

        const callCodes: string[] = [];

        for (const toolCall of toolCalls) {
          if (
            !toolCall.function ||
            !toolCall.function.name ||
            toolCall.function.arguments === undefined ||
            toolCall.function.arguments === null
          ) {
            continue;
          }

          try {
            const functionArgs = toolCall.function.arguments
              ? JSON.parse(toolCall.function.arguments)
              : {};
            if (arg.tools && arg.tools.length > 0) {
              const tool = arg.tools.find(
                (t) => t.name === toolCall.function.name,
              );
              if (!tool) {
                messages.push({
                  role: "tool",
                  content: "No tool found with name: " + toolCall.function.name,
                  tool_call_id: toolCall.id,
                });
              } else {
                const parsed = functionArgs;
                const x = (
                  await callTool(
                    tool.name,
                    parsed,
                    tool.mcpURL,
                    resolveRequestToolContext(arg),
                  )
                ).filter((m) => m.type === "text");
                if (x.length > 0) {
                  messages.push({
                    role: "tool",
                    content: x[0].text,
                    tool_call_id: toolCall.id,
                  });
                  if (arg.rememberToolUsage) {
                    callCodes.push(
                      await encodeToolCall({
                        call: {
                          id: toolCall.id,
                          name: toolCall.function.name,
                          arg: toolCall.function.arguments,
                        },
                        response: x,
                      }),
                    );
                  }
                } else {
                  messages.push({
                    role: "tool",
                    content: "Tool call failed with no text response",
                    tool_call_id: toolCall.id,
                  });
                }
              }
            }
          } catch (error) {
            messages.push({
              role: "tool",
              content: "Tool call failed with error: " + error,
              tool_call_id: toolCall.id,
            });
          }
        }

        body.messages = messages;

        // Send the next request recursively
        let resRec;
        let attempt = 0;

        do {
          attempt++;
          resRec = await retry();

          if (resRec.type != "fail") break;
        } while (attempt <= requestRetrys); // Retry up to requestRetrys times

        const callCode = callCodes.join("\n\n");

        // Combine the tool call results with the main response (does not include text response if simplifiedToolUse is enabled)
        const result =
          (simplifiedToolUse
            ? ""
            : ((await processTextResponse(dat)) ?? "") + "\n\n") + callCode;

        if (resRec.type === "fail") {
          alertError(`Failed to fetch model response after tool execution`);
          return {
            type: "success",
            result: result,
          };
        } else if (resRec.type === "success") {
          return {
            type: "success",
            result: result + "\n\n" + resRec.result,
          };
        }

        return resRec;
      }

      if (arg.multiGen && dat.choices) {
        const extractJsonKey = arg.extractJson;
        if (extractJsonKey && (jsonSchemaEnabled || arg.schema)) {
          const parserContext = await resolveRequestParserContext(arg);
          const c = dat.choices.map((v: { message: { content: string } }) => {
            const extracted = extractJSON(
              v.message.content ?? "",
              extractJsonKey,
              parserContext,
            );
            return ["char", extracted];
          });

          return {
            type: "multiline",
            result: c,
          };
        }
        return {
          type: "multiline",
          result: dat.choices.map((v: { message: { content?: string } }) => {
            return ["char", v.message.content ?? ""];
          }),
        };
      }

      const result = (await processTextResponse(dat)) ?? "";

      return {
        type: "success",
        result: result,
      };
    } catch (error) {
      return {
        type: "fail",
        result: language.errors.httpError + `${JSON.stringify(dat)}`,
      };
    }
  }

  if (dat.error && dat.error.message) {
    return {
      type: "fail",
      result: language.errors.httpError + `${dat.error.message}`,
    };
  }

  return {
    type: "fail",
    result: language.errors.httpError + `${JSON.stringify(data)}`,
  };
}
