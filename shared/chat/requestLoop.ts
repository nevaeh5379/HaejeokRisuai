import type { ChatFailureResponse, ChatModelResponse } from "./types.ts";
import {
  containsBannedCharacterSet,
  decideFailedRequestRetry,
  shouldFallbackOnBlankResponse,
} from "./requestPolicy.ts";

export interface ChatRequestFallbackOptions {
  fallbackModels: readonly string[];
  requestRetries: number;
  antiServerOverloads: boolean;
  fallbackWhenBlankResponse: boolean;
  bannedCharacterSets?: readonly string[];
}

export interface ChatRequestAttemptContext {
  fallbackIndex: number;
  fallbackCount: number;
  fallbackModel: string;
  retryCount: number;
}

export interface ChatRequestFallbackRuntime {
  beginFallback?(
    context: Omit<ChatRequestAttemptContext, "retryCount">,
  ): void | Promise<void>;
  executeAttempt(
    context: ChatRequestAttemptContext,
  ): Promise<ChatModelResponse>;
  isAborted?(): boolean;
  sleep?(delayMs: number): Promise<void>;
}

interface FallbackLoopState {
  retryCount: number;
  lastResponse?: ChatModelResponse;
}

interface FallbackRunContext {
  options: ChatRequestFallbackOptions;
  runtime: ChatRequestFallbackRuntime;
  fallbackModels: readonly string[];
  fallbackIndex: number;
  fallbackModel: string;
  state: FallbackLoopState;
}

type FallbackLoopAction =
  | { action: "retry" }
  | { action: "next" }
  | { action: "return"; response: ChatModelResponse };

function hasUsableFallbackAfter(
  fallbackModels: readonly string[],
  fallbackIndex: number,
): boolean {
  for (let index = fallbackIndex + 1; index < fallbackModels.length; index++) {
    if (fallbackModels[index]) return true;
  }

  return false;
}

function rejectedBannedResponse(
  response: ChatModelResponse,
): ChatModelResponse {
  return {
    type: "fail",
    result:
      "Response contained a banned character set after exhausting retries.",
    noRetry: true,
    model: response.model,
  };
}

function abortedAction(): FallbackLoopAction {
  return { action: "return", response: { type: "fail", result: "Aborted" } };
}

function bannedRetryAction(
  context: FallbackRunContext,
  response: ChatModelResponse,
): FallbackLoopAction {
  context.state.retryCount += 1;
  if (context.state.retryCount <= context.options.requestRetries) {
    return { action: "retry" };
  }
  if (hasUsableFallbackAfter(context.fallbackModels, context.fallbackIndex)) {
    return { action: "next" };
  }
  return { action: "return", response: rejectedBannedResponse(response) };
}

function completedResponseAction(
  response: ChatModelResponse,
  fallbackModel: string,
): FallbackLoopAction {
  const usedModel = fallbackModel || response.model;
  return {
    action: "return",
    response: usedModel ? { ...response, model: usedModel } : response,
  };
}

async function failedRetryAction(
  context: FallbackRunContext,
  response: ChatFailureResponse,
): Promise<FallbackLoopAction> {
  const retryDecision = decideFailedRequestRetry({
    response,
    retryCount: context.state.retryCount,
    requestRetries: context.options.requestRetries,
    antiServerOverloads: context.options.antiServerOverloads,
    fallbackIndex: context.fallbackIndex,
    fallbackCount: context.fallbackModels.length,
  });
  context.state.retryCount = retryDecision.retryCount;
  if (retryDecision.delayMs > 0) {
    await (context.runtime.sleep ?? defaultSleep)(retryDecision.delayMs);
  }

  if (retryDecision.action === "return") {
    return { action: "return", response };
  }
  if (retryDecision.action === "fallback") return { action: "next" };
  return { action: "retry" };
}

function isRuntimeAborted(runtime: ChatRequestFallbackRuntime): boolean {
  return Boolean(runtime.isAborted?.());
}

async function evaluateAttemptResponse(
  context: FallbackRunContext,
  response: ChatModelResponse,
): Promise<FallbackLoopAction> {
  if (
    response.type === "success" &&
    containsBannedCharacterSet(
      response.result,
      context.options.bannedCharacterSets,
    )
  ) {
    return bannedRetryAction(context, response);
  }

  if (
    shouldFallbackOnBlankResponse(
      response,
      context.fallbackIndex,
      context.fallbackModels.length,
      context.options.fallbackWhenBlankResponse,
    )
  ) {
    return { action: "next" };
  }

  if (response.type !== "fail" || response.noRetry) {
    return completedResponseAction(response, context.fallbackModel);
  }

  return failedRetryAction(context, response);
}

async function runFallbackRetries(
  context: FallbackRunContext,
): Promise<FallbackLoopAction> {
  for (;;) {
    if (isRuntimeAborted(context.runtime)) return abortedAction();

    const response = await context.runtime.executeAttempt({
      fallbackIndex: context.fallbackIndex,
      fallbackCount: context.fallbackModels.length,
      fallbackModel: context.fallbackModel,
      retryCount: context.state.retryCount,
    });
    context.state.lastResponse = response;

    if (isRuntimeAborted(context.runtime)) return abortedAction();

    const action = await evaluateAttemptResponse(context, response);
    if (action.action !== "retry") return action;
  }
}

async function executeChatRequestFallbacks(
  options: ChatRequestFallbackOptions,
  runtime: ChatRequestFallbackRuntime,
): Promise<ChatModelResponse> {
  const fallbackModels = options.fallbackModels;
  const state: FallbackLoopState = { retryCount: 0 };

  for (
    let fallbackIndex = 0;
    fallbackIndex < fallbackModels.length;
    fallbackIndex++
  ) {
    const fallbackModel = fallbackModels[fallbackIndex];
    if (fallbackIndex !== 0 && !fallbackModel) continue;

    const context: FallbackRunContext = {
      options,
      runtime,
      fallbackModels,
      fallbackIndex,
      fallbackModel,
      state,
    };
    state.retryCount = 0;
    await runtime.beginFallback?.({
      fallbackIndex,
      fallbackCount: fallbackModels.length,
      fallbackModel,
    });

    const action = await runFallbackRetries(context);
    if (action.action === "return") return action.response;
  }

  return state.lastResponse ?? { type: "fail", result: "All models failed" };
}

function defaultSleep(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

export { executeChatRequestFallbacks };