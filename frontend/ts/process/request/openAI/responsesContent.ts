import type { RequestBoundaryResponse } from "../../boundaries/request";
import { z } from "zod";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { safeStructuredClone } from "src/ts/util/polyfill";

import { extractJSON } from "../../templates/jsonSchema";
import type { RequestDataArgumentExtended } from "../requestContracts";
import { resolveRequestParserContext } from "../requestContext";
import {
  continuationFunctionCallItemSchema,
  continuationMessageItemSchema,
  responsesApiResponseSchema,
  type ResponseReasoningEntry,
  type ResponseReasoningValue,
  type ResponsesApiResponse,
  type ResponsesContentItem,
  type ResponsesOutputItem,
} from "./schemas";
import type {
  ResponseFunctionCallItem,
  ResponseItem,
  ResponseOutputContent,
} from "./types";
import type { ResponsesRequestBody } from "./responsesRequest";
import { readPresetFields } from "./shared";
import { runResponsesToolCalls } from "./toolExecution";

function sanitizeMessageContent(
  content: NonNullable<
    z.infer<typeof continuationMessageItemSchema>["content"]
  >,
): ResponseOutputContent[] {
  const result: ResponseOutputContent[] = [];
  for (const item of content) {
    if (item.type === "output_text") {
      result.push({
        type: "output_text",
        text: item.text ?? "",
        annotations: item.annotations ?? [],
      });
    } else if (item.type === "refusal") {
      result.push({ type: "refusal", refusal: item.refusal ?? "" });
    }
  }
  return result;
}

export function sanitizeResponsesContinuationItem(
  item: ResponseItem | ResponsesOutputItem,
): ResponseItem | null {
  const fnCall = continuationFunctionCallItemSchema.safeParse(item);
  if (fnCall.success) {
    return {
      type: "function_call",
      call_id: fnCall.data.call_id,
      name: fnCall.data.name,
      arguments: fnCall.data.arguments ?? "",
      status: fnCall.data.status ?? "completed",
    };
  }

  const message = continuationMessageItemSchema.safeParse(item);
  if (message.success) {
    const content = sanitizeMessageContent(message.data.content ?? []);
    const status =
      message.data.status === "in_progress" ||
      message.data.status === "incomplete"
        ? message.data.status
        : "completed";
    return {
      type: "message",
      role: "assistant",
      status,
      content,
    };
  }
  return null;
}

function sanitizeExternalInputItem(item: ResponseItem): ResponseItem[] {
  const sanitized = sanitizeResponsesContinuationItem(item);
  if (sanitized) return [sanitized];
  if (!("type" in item)) return [item];
  if (item.type === "reasoning") return [];
  if (item.type === "function_call") {
    const { id: _serverItemId, ...clientItem } = item;
    void _serverItemId;
    return [clientItem];
  }
  return [item];
}

export function toExternalResponsesBody(
  body: ResponsesRequestBody,
): ResponsesRequestBody {
  const { __lastOutput: internalLastOutput, ...externalBody } = body;
  void internalLastOutput;
  const requestBody = safeStructuredClone(externalBody);
  if (requestBody.store === false && Array.isArray(requestBody.input)) {
    requestBody.input = requestBody.input.flatMap((item) =>
      sanitizeExternalInputItem(item),
    );
  }
  return requestBody;
}

function collectReasoningEntry(entry: ResponseReasoningEntry): string[] {
  const texts: string[] = [];
  for (const value of [
    entry.text,
    entry.summary_text,
    entry.reasoning_text,
    entry.reasoning,
  ]) {
    if (value) texts.push(value);
  }
  return texts;
}

function collectReasoningValue(
  value: ResponseReasoningValue | null | undefined,
): string[] {
  if (!value) return [];
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) {
    return value.flatMap((item) =>
      typeof item === "string" ? [item] : collectReasoningEntry(item),
    );
  }
  return collectReasoningEntry(value);
}

function collectReasoningContentItem(item: ResponsesContentItem): string[] {
  const texts: string[] = [];
  if (item.text) texts.push(item.text);
  texts.push(
    ...collectReasoningValue(item.summary_text),
    ...collectReasoningValue(item.reasoning_text),
    ...collectReasoningValue(item.reasoning),
    ...collectReasoningValue(item.summary),
  );
  return texts;
}

function extractResponsesReasoningTexts(
  item: ResponsesOutputItem,
): string[] {
  if (item.type !== "reasoning") return [];
  const texts = [...collectReasoningValue(item.summary)];
  for (const content of item.content ?? []) {
    texts.push(...collectReasoningContentItem(content));
  }
  for (const key of [
    "text",
    "summary_text",
    "reasoning_text",
    "reasoning",
  ] as const) {
    const entry = item[key];
    if (typeof entry === "string") texts.push(entry);
  }
  return texts.filter((text) => text.length > 0);
}

type MessageOutputCollection = {
  texts: string[];
  refusals: string[];
  thoughts: string[];
};

function collectMessageContentItem(
  content: NonNullable<ResponsesOutputItem["content"]>[number],
  hasTopLevelOutputText: boolean,
  output: MessageOutputCollection,
): void {
  if (
    !hasTopLevelOutputText &&
    content.type === "output_text" &&
    content.text
  ) {
    output.texts.push(content.text);
  }
  if (content.type === "refusal" && content.refusal) {
    output.refusals.push(content.refusal);
  }
}

function collectMessageItem(
  item: ResponsesOutputItem,
  hasTopLevelOutputText: boolean,
  output: MessageOutputCollection,
): void {
  if (item.type === "reasoning") {
    output.thoughts.push(...extractResponsesReasoningTexts(item));
    return;
  }
  if (item.type !== "message") return;
  for (const content of item.content ?? []) {
    collectMessageContentItem(content, hasTopLevelOutputText, output);
  }
}

function collectMessageOutput(
  data: ResponsesApiResponse,
  hasTopLevelOutputText: boolean,
): MessageOutputCollection {
  const output: MessageOutputCollection = {
    texts: [],
    refusals: [],
    thoughts: [],
  };
  if (typeof data.output_text === "string") output.texts.push(data.output_text);
  for (const item of data.output ?? []) {
    collectMessageItem(item, hasTopLevelOutputText, output);
  }
  return output;
}

export async function extractResponsesText(
  data: ResponsesApiResponse,
  arg: RequestDataArgumentExtended,
): Promise<string> {
  const hasTopLevelOutputText = typeof data.output_text === "string";
  const { texts, refusals, thoughts } = collectMessageOutput(
    data,
    hasTopLevelOutputText,
  );
  if (refusals.length > 0 && texts.length === 0) return refusals.join("\n");

  let result = texts.join("\n");
  if (thoughts.length > 0 && !result.startsWith("<Thoughts>")) {
    result = `<Thoughts>\n\n${thoughts.join("\n\n")}\n\n</Thoughts>\n${result}`;
  }

  if (arg.extractJson) {
    const sql = await getSqlStorage();
    const preset = await readPresetFields(["jsonSchemaEnabled"], sql);
    if ((preset?.jsonSchemaEnabled ?? false) || arg.schema) {
      return extractJSON(
        result,
        arg.extractJson,
        await resolveRequestParserContext(arg),
      );
    }
  }
  return result;
}

export function extractResponsesFunctionCalls(
  data: ResponsesApiResponse,
): ResponseFunctionCallItem[] {
  const calls: ResponseFunctionCallItem[] = [];
  for (const item of data.output ?? []) {
    if (item.type !== "function_call" || !item.name || !item.call_id) continue;
    calls.push({
      type: "function_call",
      call_id: item.call_id,
      name: item.name,
      arguments: item.arguments ?? "",
      status: item.status ?? "completed",
    });
  }
  return calls;
}

function appendLastOutputItem(
  input: ResponseItem[],
  item: ResponsesOutputItem,
  simplifiedToolUse: boolean,
): void {
  const sanitized = sanitizeResponsesContinuationItem(item);
  if (!sanitized) return;
  const message = continuationMessageItemSchema.safeParse(item);
  if (
    simplifiedToolUse &&
    message.success &&
    "type" in sanitized &&
    sanitized.type === "message"
  ) {
    input.push({ ...sanitized, content: [] });
    return;
  }
  input.push(sanitized);
}

export async function appendResponsesToolOutputs(
  body: ResponsesRequestBody,
  calls: ResponseFunctionCallItem[],
  arg: RequestDataArgumentExtended,
  assistantText: string,
): Promise<string> {
  const sql = await getSqlStorage();
  const simplifiedToolUse =
    (await sql.setting.get("simplifiedToolUse")) ?? false;
  const input = body.input ?? [];
  body.input = input;
  for (const item of body.__lastOutput ?? []) {
    appendLastOutputItem(input, item, simplifiedToolUse);
  }

  const { outputs, callCodes } = await runResponsesToolCalls(calls, arg);
  for (const toolOutput of outputs) {
    input.push({
      type: "function_call_output",
      call_id: toolOutput.call_id,
      output: toolOutput.output,
    });
  }

  return [
    assistantText && !simplifiedToolUse ? assistantText : "",
    callCodes.join("\n\n"),
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function parseResponsesData(
  data: RequestBoundaryResponse["data"],
):
  | { parsed: ResponsesApiResponse; valid: true }
  | { parsed: null; valid: false } {
  const result = responsesApiResponseSchema.safeParse(data);
  return result.success
    ? { parsed: result.data, valid: true }
    : { parsed: null, valid: false };
}
