import { onBoundaryError } from "@risuai/protocol/boundaries/error.ts";
import type { MessageGenerationInfo } from "@risuai/protocol/domain/database.ts";
import type { MessageFields } from "@risuai/protocol/domain/message.ts";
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
  lastMessage?: Pick<MessageFields, "chatId" | "role" | "data">;
}

/**
 * Resolves the active chat and its messages when it matches the error target.
 * 오류 대상과 일치하는 활성 채팅과 해당 메시지를 조회함.
 *
 * @param context - Error handling context carrying the optional target chat ID. 선택적 대상 채팅 ID를 담은 오류 처리 문맥.
 * @returns Active chat ID and messages, or `null` when unavailable. 활성 채팅 ID와 메시지, 사용할 수 없으면 `null`.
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
  const [chat, ids] = await Promise.all([
    sql.chat.read(activeChatId, "id"),
    sql.message.list(activeChatId),
  ]);
  const lastId = ids.at(-1);
  const lastMessage = lastId
    ? await sql.message.read(lastId, "chatId", "role", "data")
    : undefined;
  return { id: chat.id, lastMessage };
}

async function handleChatError(context: ChatErrorContext, error: string) {
  try {
    const sql = await getSqlStorage();
    const inlayErrorResponse =
      (await sql.setting.get("inlayErrorResponse")) ?? false;
    if (!inlayErrorResponse) {
      void alertError(error);
      return;
    }

    const resolved = await resolveErrorChat(context);
    if (!resolved) {
      void alertError(error);
      return;
    }
    const block = `\`\`\`risuerror\n${error}\n\`\`\``;
    if (resolved.lastMessage?.role === "char") {
      await sql.message.update(resolved.lastMessage.chatId, {
        data: `${resolved.lastMessage.data}\n${block}`,
      });
      return;
    }
    await sql.message.create(resolved.id, {
      chatId: v4(),
      illustrations: [],
      role: "char",
      data: block,
      saying: context.currentChar?.chaId ?? "",
      time: Date.now(),
      generationInfo: context.generationInfo ?? {},
      promptInfo: {},
      name: "",
      otherUser: false,
      disabled: false,
      isComment: false,
    });
  } catch (caught) {
    console.error(caught);
    void alertError(error);
  }
}

/**
 * Reports whether an error represents a cancellation rather than a failure.
 * Cancellations must not be reported as failures because the server already
 * broadcasts an `aborted` lifecycle event, and a second `failed` event would
 * show other clients an error alert for an intentional cancellation.
 * 오류가 실패가 아니라 의도적인 취소를 나타내는지 확인함.
 * 서버가 이미 `aborted` 이벤트를 브로드캐스트하므로 취소를 실패로 다시 보고하지 않음.
 */
export function isCancellationError(
  error: Error | string | null | undefined,
): boolean {
  return error instanceof Error && error.name === "AbortError";
}

export function createChatErrorHandler(
  context: ChatErrorContext,
  signal?: AbortSignal,
) {
  return (error: string) => {
    if (signal?.aborted || isCancellationError(error)) return;
    void (async () => {
      const resolved = await resolveErrorChat(context).catch(
        onBoundaryError((caught) => {
          console.error(caught);
          return null;
        }),
      );
      reportNodeGenerationFailure(resolved?.id, error);
      await handleChatError(context, error);
    })();
  };
}
