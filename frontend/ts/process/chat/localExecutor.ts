import type {
  ContextTokenBreakdown,
  MessageGenerationInfo,
} from "@risuai/protocol/domain/database.ts";
import * as m from "src/paraglide/messages";
import { setChatProcessStage } from "./runtimeState";
import { getRequestModelLabel } from "../models/modelString";
import {
  createChatGenerationPlan,
  executeChatModelRequest,
} from "@risuai/chat-core/generation.ts";
import type { ChatGenerationPlan } from "@risuai/chat-core/generation.ts";
import type {
  ChatExecutor,
  ChatSendOptions,
} from "@risuai/chat-core/executor.ts";
import type {
  ChatModelResponse,
  ChatStageTimings,
  OpenAIChat,
} from "@risuai/chat-core/types.ts";
import { createLocalChatGenerationRuntime } from "./localRuntime";
import { tryCreateNodeChatGenerationPlan } from "./nodePlanner";
import { processChatResponse } from "./response.svelte";
import { finalizeChatGeneration } from "./generationFinalizer.svelte";
import { createChatErrorHandler, type ChatErrorContext } from "./error.svelte";
import { prepareChatSession, type ReadyChatSession } from "./session.svelte";
import { LocalPrepareChatSessionOptions } from "./localSessionOptions";
import { buildGenerationPrompt } from "./promptPipeline";
import { adjustBreakdownForTrimmedPlan } from "./contextUsage";
import {
  cancelChatGenerationStats,
  completeChatGenerationStats,
  recordChatGenerationText,
  startChatGenerationStats,
  updateChatGenerationModel,
} from "./generationStats";

export interface LocalChatExecutorSink {
  /**
   * Passes the prepared chat messages to the preview UI.
   * 미리보기용으로 구성된 채팅 메시지를 전달함.
   *
   * @param chats - Chat messages to preview. 미리볼 채팅 메시지 목록.
   */
  setPreviewFormated(chats: OpenAIChat[]): void;

  /**
   * Passes the request body preview to the UI.
   * 요청 본문 미리보기 결과를 전달함.
   *
   * @param body - Request body to preview. 미리볼 요청 본문.
   */
  setPreviewBody(body: string): void;
}

/**
 * Initializes the start times and durations of the four generation stages to zero.
 * 채팅 생성의 네 단계 시작 시각과 소요 시간을 0으로 초기화함.
 *
 * @returns Initialized stage timing record. 초기화된 단계별 시간 기록.
 */
function createStageTimings(): ChatStageTimings {
  return {
    stage1Start: 0,
    stage2Start: 0,
    stage3Start: 0,
    stage4Start: 0,
    stage1Duration: 0,
    stage2Duration: 0,
    stage3Duration: 0,
    stage4Duration: 0,
  };
}

interface LocalRunSetup {
  chatProcessIndex: number;
  arg: ChatSendOptions;
  abortSignal: AbortSignal;
  errorContext: ChatErrorContext;
  throwError: (error: string) => void;
  stageTimings: ChatStageTimings;
  generationStartedAt: number;
}

type PromptResult = Extract<
  Awaited<ReturnType<typeof buildGenerationPrompt>>,
  { ok: true }
>;
type ReadyPlan = Extract<ChatGenerationPlan, { ok: true }>;
type LocalRuntime = Awaited<ReturnType<typeof createLocalChatGenerationRuntime>>;
type ReadyResponse = Extract<
  Awaited<ReturnType<typeof processChatResponse>>,
  { ok: true }
>;

interface LocalExecutionState {
  setup: LocalRunSetup;
  session: ReadyChatSession;
  currentChat: ReadyChatSession["currentChat"];
  prompt: PromptResult;
  plan: ReadyPlan;
  runtime: LocalRuntime;
  generationInfo: MessageGenerationInfo;
  trackGeneration: boolean;
}

/**
 * Builds generation metadata with context breakdown adjusted for any chat messages
 * trimmed during final plan creation.
 * 최종 계획 생성 중 잘려 나간 채팅 메시지를 반영해 보정된 컨텍스트 분류로 생성 메타데이터를 구성함.
 *
 * @param plan - Finalized generation plan. 확정된 생성 계획.
 * @param prompt - Built generation prompt and initial breakdown. 구성된 생성 프롬프트와 초기 분류.
 * @param session - Ready chat session. 준비된 채팅 세션.
 * @param stageTimings - Stage duration record. 단계별 소요 시간 기록.
 * @returns Populated generation metadata. 채워진 생성 메타데이터.
 */
async function buildGenerationInfo(
  plan: ReadyPlan,
  prompt: PromptResult,
  session: ReadyChatSession,
  stageTimings: ChatStageTimings,
): Promise<MessageGenerationInfo> {
  const contextBreakdown = await adjustBreakdownForTrimmedPlan({
    breakdown: prompt.contextBreakdown,
    formated: prompt.formated,
    keptIndexes: plan.keptIndexes,
    tokenizer: session.tokenizer,
  });
  return createGenerationInfo(
    plan,
    session.maxContextTokens,
    stageTimings,
    contextBreakdown,
  );
}

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

function createGenerationInfo(
  plan: ReadyPlan,
  maxContextTokens: number,
  stageTimings: ChatStageTimings,
  contextBreakdown?: ContextTokenBreakdown,
): MessageGenerationInfo {
  return {
    model: plan.generationModel,
    generationId: plan.generationId,
    inputTokens: plan.inputTokens,
    outputTokens: plan.outputTokens,
    maxContext: maxContextTokens,
    contextBreakdown,
    stageTiming: {
      stage1: stageTimings.stage1Duration,
      stage2: stageTimings.stage2Duration,
      stage3: 0,
      stage4: 0,
    },
  };
}

async function createPlan(
  runtime: LocalRuntime,
  formated: OpenAIChat[],
  maxContextTokens: number,
  tokenizer: ReadyChatSession["tokenizer"],
): Promise<ChatGenerationPlan> {
  return (
    (await tryCreateNodeChatGenerationPlan({
      formated,
      maxContextTokens,
      tokenizer,
      runtime,
    })) ??
    (await createChatGenerationPlan(runtime, {
      formated,
      maxContextTokens,
    }))
  );
}

function buildPromptForSession(
  setup: LocalRunSetup,
  session: ReadyChatSession,
) {
  return buildGenerationPrompt({
    currentChar: session.currentChar,
    currentChat: session.currentChat,
    nowChatroom: session.nowChatroom,
    tokenizer: session.tokenizer,
    maxContextTokens: session.maxContextTokens,
    selectedChar: session.selectedChar,
    selectedChat: session.selectedChat,
    stageTimings: setup.stageTimings,
    promptInfo: session.promptInfo,
    continued: setup.arg.continue,
    findCharacter: session.findCharacter,
    throwError: setup.throwError,
    chatTarget: session.chatTarget,
  });
}

async function startTracking(state: LocalExecutionState): Promise<void> {
  startChatGenerationStats({
    generationId: state.plan.generationId,
    selectedChar: state.session.selectedChar,
    selectedChat: state.session.selectedChat,
    model: await getRequestModelLabel(state.plan.generationModel),
    startedAt: state.setup.generationStartedAt,
  });
}

function recordFirstResponse(
  state: LocalExecutionState,
  req: ChatModelResponse,
): void {
  if (
    !state.trackGeneration ||
    req.type === "streaming" ||
    req.type === "fail"
  ) {
    return;
  }
  const firstResponse =
    req.type === "success" ? req.result : (req.result[0]?.[1] ?? "");
  recordChatGenerationText(
    state.plan.generationId,
    firstResponse,
    Date.now(),
    state.setup.stageTimings.stage3Start,
  );
}

function handleModelComplete(state: LocalExecutionState): void {
  const completedAt = Date.now();
  state.setup.stageTimings.stage3Duration =
    completedAt - state.setup.stageTimings.stage3Start;
  if (state.generationInfo.stageTiming) {
    state.generationInfo.stageTiming.stage3 =
      state.setup.stageTimings.stage3Duration;
  }
  state.setup.stageTimings.stage4Start = completedAt;
  setChatProcessStage(state.currentChat.id, 4);
}

/**
 * Prepares and runs chat generation through the local runtime, then applies the response.
 * 로컬 런타임으로 채팅 생성을 준비하고 실행한 뒤 응답을 반영함.
 */
export class LocalChatExecutor implements ChatExecutor {
  /**
   * Stores the destination for preview results.
   * 미리보기 결과를 전달할 대상을 보관함.
   *
   * @param sink - Receiver of preview results. 미리보기 결과 수신자.
   */
  constructor(private readonly sink: LocalChatExecutorSink) {}

  /**
   * Prepares the session and prompt, requests the model, processes its response, and finalizes generation.
   * In preview mode, sends the result to the sink; cancellation or failure ends the run early.
   * 세션과 프롬프트를 준비하고, 모델 요청 및 응답 처리와 생성을 마무리함.
   * 미리보기에서는 결과를 sink에 전달하며 취소 또는 처리 실패 시 일찍 종료함.
   *
   * @param chatProcessIndex - Group generation index; -1 means a regular generation. 그룹 채팅 생성 순서(-1은 일반 생성).
   * @param arg - Options for continuation, preview, cancellation, and the target chat. 이어쓰기, 미리보기, 취소 신호, 대상 채팅 등 실행 옵션.
   * @returns Whether generation or preview completed successfully. 생성 또는 미리보기 성공 여부.
   */
  async execute(
    chatProcessIndex = -1,
    arg: ChatSendOptions = {},
  ): Promise<boolean> {
    const abortSignal = arg.signal ?? new AbortController().signal;
    const errorContext: ChatErrorContext = {
      selectedChar: -1,
      selectedChat: -1,
      targetChatId: arg.targetChatId,
    };
    const setup: LocalRunSetup = {
      chatProcessIndex,
      arg,
      abortSignal,
      errorContext,
      throwError: createChatErrorHandler(errorContext),
      stageTimings: createStageTimings(),
      generationStartedAt: Date.now(),
    };
    const session = await prepareChatSession(
      new LocalPrepareChatSessionOptions({
        chatProcessIndex,
        arg,
        abortSignal,
        errorContext,
        throwError: setup.throwError,
        execute: (index, options) => this.execute(index, options),
      }),
    );
    if (session.status === "done") return session.result;
    return await this.runReadySession(setup, session);
  }

  private async runReadySession(
    setup: LocalRunSetup,
    session: ReadyChatSession,
  ): Promise<boolean> {
    const prompt = await buildPromptForSession(setup, session);
    if (!prompt.ok) return false;
    const runtime = await createLocalChatGenerationRuntime(session.tokenizer);
    const plan = await createPlan(
      runtime,
      prompt.formated,
      session.maxContextTokens,
      session.tokenizer,
    );
    if (!plan.ok) {
      setup.throwError(
        m.errors_toomuchtoken() +
          "\n\nAt token rechecking. Required Tokens: " +
          plan.requiredTokens,
      );
      return false;
    }
    if (isAborted(setup.abortSignal)) return false;

    const generationInfo = await buildGenerationInfo(
      plan,
      prompt,
      session,
      setup.stageTimings,
    );
    setup.errorContext.generationInfo = generationInfo;
    const currentChat = prompt.currentChat;
    setChatProcessStage(currentChat.id, 3);
    setup.stageTimings.stage3Start = Date.now();
    if (setup.arg.preview) {
      this.sink.setPreviewFormated(plan.formated);
      return true;
    }

    const state: LocalExecutionState = {
      setup,
      session,
      currentChat,
      prompt,
      plan,
      runtime,
      generationInfo,
      trackGeneration: !setup.arg.previewPrompt,
    };
    if (state.trackGeneration) await startTracking(state);
    const model = await this.requestModelPhase(state);
    if (!model.ok) return false;
    if (setup.arg.previewPrompt && model.req.type === "success") {
      this.sink.setPreviewBody(model.req.result);
      return true;
    }
    recordFirstResponse(state, model.req);
    const response = await this.processResponsePhase(state, model.req);
    if (!response) return false;
    return await this.finalizePhase(state, model.req, response);
  }

  private async requestModelPhase(
    state: LocalExecutionState,
  ): Promise<{ ok: true; req: ChatModelResponse } | { ok: false }> {
    const { setup, session, currentChat, prompt, plan, runtime } = state;
    let req: ChatModelResponse;
    try {
      req = await executeChatModelRequest(
        runtime,
        {
          plan,
          biases: prompt.biases,
          triggerTarget: {
            characterId: session.nowChatroom.chaId,
            chatId: currentChat.id,
          },
          currentChar: session.currentChar,
          isGroupChat: session.nowChatroom.type === "group",
          continueGeneration: setup.arg.continue,
          previewBody: setup.arg.previewPrompt,
          escape:
            session.nowChatroom.type === "character" &&
            session.nowChatroom.escapeOutput,
          durableChatId: currentChat.id,
          speakerId: session.currentChar.chaId,
        },
        setup.abortSignal,
      );
    } catch (error) {
      if (state.trackGeneration) {
        cancelChatGenerationStats(plan.generationId);
      }
      throw error;
    }
    if (isAborted(setup.abortSignal)) {
      if (state.trackGeneration) {
        cancelChatGenerationStats(plan.generationId);
      }
      return { ok: false };
    }

    console.log(req);
    if (req.model) {
      const resolvedModel = runtime.getGenerationModel(req.model);
      state.generationInfo.model = resolvedModel;
      if (state.trackGeneration) {
        updateChatGenerationModel(
          plan.generationId,
          await getRequestModelLabel(resolvedModel),
        );
      }
      console.log(state.generationInfo.model, req.model);
    }
    return { ok: true, req };
  }

  private async processResponsePhase(
    state: LocalExecutionState,
    req: ChatModelResponse,
  ): Promise<ReadyResponse | null> {
    let response: Awaited<ReturnType<typeof processChatResponse>>;
    try {
      response = await processChatResponse({
        req,
        abortSignal: state.setup.abortSignal,
        selectedChar: state.session.selectedChar,
        selectedChat: state.session.selectedChat,
        currentChar: state.session.currentChar,
        nowChatroom: state.session.nowChatroom,
        currentChat: state.currentChat,
        continueGeneration: state.setup.arg.continue,
        generationInfo: state.generationInfo,
        promptInfo: state.session.promptInfo,
        generationId: state.plan.generationId,
        onModelComplete: () => handleModelComplete(state),
        reformatContent: (data) => data.trim(),
        throwError: state.setup.throwError,
      });
    } catch (error) {
      if (state.trackGeneration) {
        cancelChatGenerationStats(state.plan.generationId);
      }
      throw error;
    }
    if (!response.ok) {
      if (state.trackGeneration) {
        cancelChatGenerationStats(state.plan.generationId);
      }
      return null;
    }
    if (state.trackGeneration) {
      completeChatGenerationStats(
        state.plan.generationId,
        response.result,
      );
    }
    return response;
  }

  private continueFromState(
    state: LocalExecutionState,
    resultTokens: number,
  ): Promise<boolean> {
    const { setup } = state;
    return this.execute(setup.chatProcessIndex, {
      chatAdditonalTokens: setup.arg.chatAdditonalTokens,
      continue: true,
      signal: setup.abortSignal,
      usedContinueTokens: resultTokens,
      targetCharacterId: setup.arg.targetCharacterId,
      targetChatId: setup.arg.targetChatId,
    });
  }

  private resendFromState(state: LocalExecutionState): Promise<boolean> {
    const { setup } = state;
    return this.execute(setup.chatProcessIndex, {
      signal: setup.abortSignal,
      targetCharacterId: setup.arg.targetCharacterId,
      targetChatId: setup.arg.targetChatId,
    });
  }

  private async finalizePhase(
    state: LocalExecutionState,
    req: ChatModelResponse,
    response: ReadyResponse,
  ): Promise<boolean> {
    const { setup, session, generationInfo } = state;
    const currentChat = response.currentChat;
    const illustrationMessageId = currentChat.message.at(-1)?.chatId;
    return await finalizeChatGeneration({
      req,
      result: response.result,
      emoChanged: response.emoChanged,
      resendChat: response.resendChat,
      selectedChar: session.selectedChar,
      selectedChat: session.selectedChat,
      chatProcessIndex: setup.chatProcessIndex,
      currentChar: session.currentChar,
      generationInfo,
      stageTimings: setup.stageTimings,
      abortSignal: setup.abortSignal,
      usedContinueTokens: setup.arg.usedContinueTokens,
      chatAdditonalTokens: setup.arg.chatAdditonalTokens,
      throwError: setup.throwError,
      continueGeneration: (resultTokens) =>
        this.continueFromState(state, resultTokens),
      resendGeneration: () => this.resendFromState(state),
      illustrationContext: state.prompt.illustrationContext,
      illustrationTarget:
        state.prompt.illustrationContext && currentChat.id && illustrationMessageId
          ? {
              characterId: session.currentChar.chaId,
              chatId: currentChat.id,
              messageId: illustrationMessageId,
            }
          : undefined,
    });
  }
}

/**
 * Creates a local chat executor connected to the given preview sink.
 * 지정한 미리보기 수신자에 연결된 로컬 채팅 실행기를 만듦.
 *
 * @param sink - Receiver of preview results. 미리보기 결과 수신자.
 * @returns Chat executor interface. 채팅 실행기 인터페이스.
 */
export function createLocalChatExecutor(
  sink: LocalChatExecutorSink,
): ChatExecutor {
  return new LocalChatExecutor(sink);
}
