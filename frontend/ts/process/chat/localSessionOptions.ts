import type {
  ChatExecutor,
  ChatSendOptions,
} from "@risuai/chat-core/executor.ts";
import type { ChatErrorContext } from "./error.svelte";
import type {
  GroupGenerationRequest,
  PrepareChatSessionOptions,
} from "./session.svelte";

interface LocalSessionOptionsInit {
  chatProcessIndex: number;
  arg: ChatSendOptions;
  abortSignal: AbortSignal;
  errorContext: ChatErrorContext;
  throwError: (error: string) => void;
  execute: ChatExecutor["execute"];
}

/**
 * Holds session preparation options and group member dispatch for the local chat executor.
 * 로컬 채팅 실행기의 세션 준비 옵션과 그룹 구성원 재호출을 묶음.
 */
export class LocalPrepareChatSessionOptions implements PrepareChatSessionOptions {
  readonly chatProcessIndex: number;
  readonly chatAdditonalTokens?: number;
  readonly abortSignal: AbortSignal;
  readonly errorContext: ChatErrorContext;
  readonly throwError: (error: string) => void;
  readonly targetCharacterId?: string;
  readonly targetChatId?: string;

  private readonly execute: ChatExecutor["execute"];

  /**
   * Stores the values and execution callback needed to prepare the session.
   * 요청 옵션에서 세션 준비에 필요한 값과 실행 콜백을 보관함.
   *
   * @param init - Execution options and error and cancellation context. 실행 옵션과 오류·취소 처리 정보.
   */
  constructor(init: LocalSessionOptionsInit) {
    this.chatProcessIndex = init.chatProcessIndex;
    this.chatAdditonalTokens = init.arg.chatAdditonalTokens;
    this.abortSignal = init.abortSignal;
    this.errorContext = init.errorContext;
    this.throwError = init.throwError;
    this.targetCharacterId = init.arg.targetCharacterId;
    this.targetChatId = init.arg.targetChatId;
    this.execute = init.execute;
  }

  /**
   * Runs a group member with the same chat target and cancellation signal.
   * 그룹 구성원을 같은 채팅 대상과 취소 신호로 실행함.
   *
   * @param request - Member index, extra tokens, and cancellation signal. 구성원 순서, 추가 토큰, 취소 신호.
   * @returns Member generation result. 구성원의 생성 결과.
   */
  sendGroupMember(request: GroupGenerationRequest): Promise<boolean> {
    return this.execute(request.chatProcessIndex, {
      chatAdditonalTokens: request.chatAdditonalTokens,
      signal: request.signal,
      targetCharacterId: this.targetCharacterId,
      targetChatId: this.targetChatId,
    });
  }
}
