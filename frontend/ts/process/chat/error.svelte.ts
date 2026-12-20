import type {
  Message,
  MessageGenerationInfo,
} from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { v4 } from "uuid";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { alertError } from "../../gui/alert";
import { reportNodeGenerationFailure } from "../realtime/nodeGenerationLifecycle";

export interface ChatErrorContext {
  selectedChar: number;
  selectedChat: number;
  targetChatId?: string;
  currentChar?: character;
  generationInfo?: MessageGenerationInfo;
}

interface ResolvedErrorChat {
  id: string;
  messages: Message[];
}

/**
 * Resolves the active chat and its messages when it matches the error target.
 * 오류 대상과 일치하는 활성 채팅과 해당 메시지를 조회합니다.
 *
 * @param context - Error handling context carrying the optional target chat ID. 선택적 대상 채팅 ID를 담은 오류 처리 문맥입니다.
 * @returns Active chat ID and messages, or `null` when unavailable. 활성 채팅 ID와 메시지이며 사용할 수 없으면 `null`입니다.
 */
async function resolveErrorChat(
  context: ChatErrorContext,
): Promise<ResolvedErrorChat | null> {
  const activeChatId = activeSelection.chatId;
  if (context.targetChatId && context.targetChatId !== activeChatId) {
    return null;
  }
  if (!activeChatId) return null;
  const sql = await getSqlStorage();
  const [chat, messages] = await Promise.all([
    sql.chat.read(activeChatId, "id"),
    sql.message.list(activeChatId, { mode: "full" }),
  ]);
  return { id: chat.id, messages };
}

function appendInlayError(
  messages: Message[],
  error: string,
  context: ChatErrorContext,
): Message {
  const lastMessage = messages.at(-1);
  const block = `\`\`\`risuerror\n${error}\n\`\`\``;
  if (lastMessage?.role === "char") {
    lastMessage.data += `\n${block}`;
    return lastMessage;
  }

  const message: Message = { role: "char", data: block, time: Date.now() };
  if (context.currentChar?.chaId) message.saying = context.currentChar.chaId;
  if (context.generationInfo) message.generationInfo = context.generationInfo;
  messages.push(message);
  return message;
}

async function handleChatError(context: ChatErrorContext, error: string) {
  let inlayErrorResponse = false;
  try {
    const sql = await getSqlStorage();
    inlayErrorResponse =
      (await sql.setting.get("inlayErrorResponse")) ?? false;
    if (!inlayErrorResponse) {
      alertError(error);
      return;
    }

    const resolved = await resolveErrorChat(context);
    if (!resolved) {
      alertError(error);
      return;
    }
    const message = appendInlayError(resolved.messages, error, context);
    if (!message.chatId) message.chatId = v4();
    await sql.message.save(resolved.id, {
      ...message,
      position: resolved.messages.length - 1,
    });
  } catch (caught) {
    console.error(caught);
    alertError(error);
  }
}

/**
 * Reports whether an error represents a cancellation rather than a failure.
 * Cancellations must not be reported as failures because the server already
 * broadcasts an `aborted` lifecycle event, and a second `failed` event would
 * show other clients an error alert for an intentional cancellation.
 * 오류가 실패가 아니라 의도적인 취소를 나타내는지 확인합니다.
 */
export function isCancellationError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

export function createChatErrorHandler(
  context: ChatErrorContext,
  signal?: AbortSignal,
) {
  return (error: string) => {
    if (signal?.aborted || isCancellationError(error)) return;
    void (async () => {
      const resolved = await resolveErrorChat(context).catch((caught) => {
        console.error(caught);
        return null;
      });
      reportNodeGenerationFailure(resolved?.id, error);
      await handleChatError(context, error);
    })();
  };
}
