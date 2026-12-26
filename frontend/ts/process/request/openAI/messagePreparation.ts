import { safeStructuredClone } from "../../../util/polyfill";
import { decodeToolCall } from "../../mcp/mcp";
import type { Contents, OpenAIChatExtra } from "./types";

async function expandRememberedToolCalls(
  text: string,
  originalMessage: OpenAIChatExtra,
): Promise<OpenAIChatExtra[]> {
  const segments = text.split(/(<tool_call>.*?<\/tool_call>)/gms);
  const processedMessages: OpenAIChatExtra[] = [];
  const { cachePoint: originalCachePoint, ...baseOriginalMessage } =
    originalMessage;
  let currentContent = "";

  for (const segment of segments) {
    const toolCallMatch = segment.match(/<tool_call>(.*?)<\/tool_call>/s);
    if (!toolCallMatch) {
      currentContent += segment;
      continue;
    }

    const call = await decodeToolCall(toolCallMatch[1]);
    if (!call) continue;
    processedMessages.push({
      ...baseOriginalMessage,
      role: "assistant",
      content: currentContent,
      tool_calls: [
        {
          id: call.call.id,
          type: "function",
          function: {
            name: call.call.name,
            arguments:
              typeof call.call.arg === "string"
                ? call.call.arg
                : JSON.stringify(call.call.arg),
          },
        },
      ],
    });
    const textContents = call.response
      .filter((item) => item.type === "text")
      .map((item) => item.text);
    processedMessages.push({
      role: "tool",
      content: textContents.join("\n"),
      tool_call_id: call.call.id,
    });
    currentContent = "";
  }

  if (currentContent.trim()) {
    processedMessages.push({
      ...baseOriginalMessage,
      role: "assistant",
      content: currentContent,
    });
  }

  if (originalCachePoint && processedMessages.length > 0) {
    processedMessages[processedMessages.length - 1].cachePoint = true;
  }

  return processedMessages;
}

export async function prepareOpenAIProviderMessages(
  messages: OpenAIChatExtra[],
  visionQuality: string,
): Promise<OpenAIChatExtra[]> {
  const prepared: OpenAIChatExtra[] = [];
  for (const message of messages) {
    if (
      typeof message.content === "string" &&
      message.content.includes("<tool_call>")
    ) {
      prepared.push(
        ...(await expandRememberedToolCalls(message.content, message)),
      );
      continue;
    }
    if (message.multimodals?.length && message.role === "user") {
      const cloned = safeStructuredClone(message);
      const contents: Contents[] = message.multimodals.map((multimodal) => ({
        type: "image_url",
        image_url: {
          url: multimodal.base64,
          detail: visionQuality,
        },
      }));
      contents.push({
        type: "text",
        text: typeof message.content === "string" ? message.content : "",
      });
      cloned.content = contents;
      prepared.push(cloned);
      continue;
    }

    prepared.push(message);
  }
  return prepared;
}
