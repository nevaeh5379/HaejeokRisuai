import { addFetchLog, fetchNative, textifyReadableStream } from "src/ts/core/globalApi.svelte";
import { sleep } from "src/ts/util/util";
import { v4 } from "uuid";
import type {
  RequestDataArgumentExtended,
  requestDataResponse,
  StreamResponseChunk,
} from "../requestContracts";
import {
  anthropicBatchCreateResponseSchema,
  anthropicBatchResultLineSchema,
  anthropicBatchStatusResponseSchema,
  type AnthropicBatchContent,
  type AnthropicBatchCreateResponse,
  type AnthropicBatchResultLine,
} from "./schemas";
import { formatAnthropicContentText } from "./format";
import type { AnthropicRequestBody } from "./types";

type AnthropicBatchRequestBody = {
  requests: Array<{ custom_id: string; params: AnthropicRequestBody }>;
};

type AnthropicBatchLogResponse =
  | AnthropicBatchResultLine
  | AnthropicBatchCreateResponse
  | string;

type BatchContext = {
  replacerURL: string;
  headers: Record<string, string>;
  batchRequestBody: AnthropicBatchRequestBody;
  batchRequestUrl: string;
  statusUrl: string;
  resultsUrl: string;
  cancelUrl: string;
  arg: RequestDataArgumentExtended;
  batchStartTime: number;
  cancelRequested: boolean;
};

type BatchResultContext = {
  context: BatchContext;
  controller: ReadableStreamDefaultController<StreamResponseChunk>;
  resultsStatus: number;
};

function parseBatchResultLine(raw: string): AnthropicBatchResultLine | null {
  try {
    const result = anthropicBatchResultLineSchema.safeParse(JSON.parse(raw));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

function formatBatchErrorMessage(
  batchError:
    | {
        error?: {
          type?: string;
          message?: string;
        };
      }
    | undefined,
): string {
  const nested = batchError?.error;
  const message = nested?.message;
  if (message) return `${nested.type}: ${message}`;
  return JSON.stringify(batchError) || "";
}

function logBatchResult(
  resultContext: BatchResultContext,
  response: AnthropicBatchLogResponse,
  success: boolean,
): void {
  const { context, resultsStatus } = resultContext;
  addFetchLog({
    body: context.batchRequestBody,
    headers: context.headers,
    response,
    success,
    url: context.resultsUrl,
    chatId: context.arg.chatId,
    status: resultsStatus,
  });
}

function processBatchResultLine(
  batchData: AnthropicBatchResultLine,
  resultContext: BatchResultContext,
): "continue" | "stop" {
  const type = batchData.result?.type;
  console.log("Claude batch result type:", type);
  if (type === "succeeded") {
    const contents: AnthropicBatchContent[] =
      batchData.result?.message?.content ?? [];
    const resText = formatAnthropicContentText(contents);
    resultContext.controller.enqueue({ "0": resText });
    logBatchResult(resultContext, batchData, true);
    resultContext.controller.close();
    return "stop";
  }
  if (type === "errored") {
    const message = formatBatchErrorMessage(batchData.result?.error);
    logBatchResult(resultContext, batchData, false);
    resultContext.controller.error(new Error(message));
    return "stop";
  }
  if (type === "canceled") {
    logBatchResult(resultContext, batchData, false);
    resultContext.controller.close();
    return "stop";
  }
  if (type === "expired") {
    logBatchResult(resultContext, batchData, false);
    resultContext.controller.error(new Error("Claude batch request expired"));
    return "stop";
  }
  return "continue";
}

function processBatchResultText(
  rawText: string,
  resultContext: BatchResultContext,
): "continue" | "stop" {
  const lines = rawText
    .split("\n")
    .filter((value) => value.trim() !== "")
    .map(parseBatchResultLine)
    .filter((value) => value !== null);
  for (const line of lines) {
    if (processBatchResultLine(line, resultContext) === "stop") return "stop";
  }
  return "continue";
}

async function handleBatchAbort(context: BatchContext): Promise<void> {
  if (!context.arg.abortSignal?.aborted || context.cancelRequested) return;
  context.cancelRequested = true;
  try {
    await fetchNative(context.cancelUrl, {
      body: "{}",
      method: "POST",
      headers: context.headers,
      interceptor: "anthropic_batching_cancel",
      logFetch: false,
    });
  } catch (error) {
    void error;
  }
}

function getBatchSignal(context: BatchContext): AbortSignal | undefined {
  return context.cancelRequested ? undefined : context.arg.abortSignal;
}

async function fetchBatchResults(
  resultContext: BatchResultContext,
): Promise<"continue" | "stop"> {
  const { context, controller } = resultContext;
  const batchRes = await fetchNative(context.resultsUrl, {
    method: "GET",
    headers: context.headers,
    signal: getBatchSignal(context),
    interceptor: "anthropic_batching_results",
    logFetch: false,
  });
  if (batchRes.status !== 200) {
    const resultResponseText = await textifyReadableStream(batchRes.body);
    addFetchLog({
      body: context.batchRequestBody,
      headers: context.headers,
      response: resultResponseText,
      success: false,
      url: context.resultsUrl,
      chatId: context.arg.chatId,
      status: batchRes.status,
    });
    controller.error(new Error(resultResponseText));
    return "stop";
  }
  const rawText = await batchRes.text();
  return processBatchResultText(rawText, {
    ...resultContext,
    resultsStatus: batchRes.status,
  });
}

async function fetchBatchStatus(
  resultContext: BatchResultContext,
): Promise<"continue" | "stop"> {
  const { context, controller } = resultContext;
  const statusRes = await fetchNative(context.statusUrl, {
    method: "GET",
    headers: context.headers,
    signal: getBatchSignal(context),
    interceptor: "anthropic_batching_status",
    logFetch: false,
  });
  if (statusRes.status !== 200) {
    const statusResponseText = await textifyReadableStream(statusRes.body);
    addFetchLog({
      body: context.batchRequestBody,
      headers: context.headers,
      response: statusResponseText,
      success: false,
      url: context.statusUrl,
      chatId: context.arg.chatId,
      status: statusRes.status,
    });
    controller.error(new Error(statusResponseText));
    return "stop";
  }
  const parsed = anthropicBatchStatusResponseSchema.safeParse(
    await statusRes.json(),
  );
  const status = parsed.success ? parsed.data.processing_status : undefined;
  if (status !== "ended") return "continue";
  return await fetchBatchResults(resultContext);
}

async function pollBatchOnce(
  context: BatchContext,
  controller: ReadableStreamDefaultController<StreamResponseChunk>,
): Promise<"continue" | "stop"> {
  await sleep(3000);
  await handleBatchAbort(context);
  const BATCH_TIMEOUT = 24 * 60 * 60 * 1000 + 600 * 1000;
  if (Date.now() - context.batchStartTime > BATCH_TIMEOUT) {
    controller.error(new Error("Claude batch request timed out after 24 hours"));
    return "stop";
  }
  return await fetchBatchStatus({ context, controller, resultsStatus: 0 });
}

async function runBatchPolling(
  context: BatchContext,
  controller: ReadableStreamDefaultController<StreamResponseChunk>,
): Promise<void> {
  for (;;) {
    try {
      const action = await pollBatchOnce(context, controller);
      if (action === "stop") return;
    } catch (error) {
      console.error("Error while waiting for Claude batch results:", error);
    }
  }
}

type SubmitClaudeBatchResult =
  | {
      ok: true;
      batchId: string;
      batchRequestBody: AnthropicBatchRequestBody;
      batchRequestUrl: string;
    }
  | { ok: false; response: requestDataResponse };

type ClaudeBatchLogOptions = {
  headers: Record<string, string>;
  batchRequestBody: AnthropicBatchRequestBody;
  response: AnthropicBatchLogResponse;
  success: boolean;
  url: string;
  chatId: string | undefined;
  status: number;
};

function logClaudeBatchRequest(options: ClaudeBatchLogOptions): void {
  addFetchLog({
    body: options.batchRequestBody,
    headers: options.headers,
    response: options.response,
    success: options.success,
    url: options.url,
    chatId: options.chatId,
    status: options.status,
  });
}

async function submitClaudeBatch(
  replacerURL: string,
  headers: Record<string, string>,
  body: AnthropicRequestBody,
  arg: RequestDataArgumentExtended,
): Promise<SubmitClaudeBatchResult> {
  if (body.stream !== undefined) delete body.stream;
  const id = v4();
  const batchRequestUrl = replacerURL + "/batches";
  const batchRequestBody = {
    requests: [{ custom_id: id, params: body }],
  };
  const resp = await fetchNative(batchRequestUrl, {
    body: JSON.stringify(batchRequestBody),
    method: "POST",
    signal: arg.abortSignal,
    headers,
    interceptor: "anthropic_batching",
    logFetch: false,
  });
  if (resp.status !== 200) {
    const responseText = await textifyReadableStream(resp.body);
    logClaudeBatchRequest({
      headers,
      batchRequestBody,
      response: responseText,
      success: false,
      url: batchRequestUrl,
      chatId: arg.chatId,
      status: resp.status,
    });
    return { ok: false, response: { type: "fail", result: responseText } };
  }

  return await parseClaudeBatchSubmitResponse({
    headers,
    batchRequestBody,
    batchRequestUrl,
    arg,
    resp,
  });
}

type ClaudeBatchSubmitContext = {
  headers: Record<string, string>;
  batchRequestBody: AnthropicBatchRequestBody;
  batchRequestUrl: string;
  arg: RequestDataArgumentExtended;
  resp: Response;
};

function parseClaudeBatchCreateResponse(
  rawText: string,
): AnthropicBatchCreateResponse | null {
  try {
    const parsed = anthropicBatchCreateResponseSchema.safeParse(
      JSON.parse(rawText),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function parseClaudeBatchSubmitResponse(
  context: ClaudeBatchSubmitContext,
): Promise<SubmitClaudeBatchResult> {
  const { headers, batchRequestBody, batchRequestUrl, arg, resp } = context;
  const rawText = await resp.text();
  const parsed = parseClaudeBatchCreateResponse(rawText);
  if (!parsed?.id) {
    logClaudeBatchRequest({
      headers,
      batchRequestBody,
      response: rawText,
      success: false,
      url: batchRequestUrl,
      chatId: arg.chatId,
      status: resp.status,
    });
    return {
      ok: false,
      response: {
        type: "fail",
        result: "No results URL returned from Claude batch request",
      },
    };
  }
  const batchId = parsed.id;
  logClaudeBatchRequest({
    headers,
    batchRequestBody,
    response: parsed,
    success: true,
    url: batchRequestUrl,
    chatId: arg.chatId,
    status: resp.status,
  });
  return { ok: true, batchId, batchRequestBody, batchRequestUrl };
}

/**
 * Submits an Anthropic batch request and streams the polled batch result.
 * Anthropic 배치 요청을 제출하고 폴링된 배치 결과를 스트리밍함.
 */
export async function requestClaudeBatch(
  replacerURL: string,
  headers: Record<string, string>,
  body: AnthropicRequestBody,
  arg: RequestDataArgumentExtended,
): Promise<requestDataResponse> {
  const submitted = await submitClaudeBatch(replacerURL, headers, body, arg);
  if (!submitted.ok) return submitted.response;
  const { batchId, batchRequestBody, batchRequestUrl } = submitted;
  const context: BatchContext = {
    replacerURL,
    headers,
    batchRequestBody,
    batchRequestUrl,
    statusUrl: replacerURL + `/batches/${batchId}`,
    resultsUrl: replacerURL + `/batches/${batchId}/results`,
    cancelUrl: replacerURL + `/batches/${batchId}/cancel`,
    arg,
    batchStartTime: Date.now(),
    cancelRequested: false,
  };
  const stream = new ReadableStream<StreamResponseChunk>({
    async start(controller) {
      await runBatchPolling(context, controller);
    },
  });
  return { type: "streaming", result: stream };
}
