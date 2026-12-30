import type { MessageGenerationInfo } from "@risuai/protocol/domain/database.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";

export async function saveGenerationInfo(
  storage: ISqlStorage,
  chatId: string,
  messageId: string,
  generationInfo: MessageGenerationInfo,
) {
  let before: number | undefined;
  do {
    const page = await storage.message.page(
      chatId,
      before,
      before === undefined ? 2 : 50,
    );
    const index = page.messages.findIndex(
      (message) => message.chatId === messageId,
    );
    if (index >= 0) {
      const message = page.messages[index];
      if (message.role !== "char") return;
      await storage.message.save(chatId, {
        ...message,
        position: page.offset + index,
        generationInfo,
      });
      return;
    }
    if (!page.hasMore || page.offset <= 0 || page.offset === before) return;
    before = page.offset;
  } while (true);
}
