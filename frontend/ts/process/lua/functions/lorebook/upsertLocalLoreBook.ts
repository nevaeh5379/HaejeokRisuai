import { getLogger } from "@logtape/logtape";
import { z } from "zod";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "lorebook"]);

const upsertLoreBookOptionsSchema = z.object({
  alwaysActive: z.boolean().default(false),
  insertOrder: z.number().default(100),
  key: z.string().default(""),
  secondKey: z.string().default(""),
  regex: z.boolean().default(false),
});

type UpsertLoreBookOptions = z.infer<typeof upsertLoreBookOptionsSchema>;

/**
 * Scripting API definition for `upsertLocalLoreBook`.
 * Adds or replaces a local lorebook with the given name on the current chat
 * when the id is a safe id and the selected character is a character with an
 * active chat, then persists the updated local lorebooks. An existing
 * lorebook with the same name is removed first.
 *
 * `upsertLocalLoreBook` 스크립팅 API 정의.
 * id가 안전한 id이고 선택된 캐릭터가 활성 채팅을 가진 캐릭터인 경우, 현재
 * 채팅에 주어진 이름의 로컬 로어북을 추가하거나 교체한 뒤 업데이트된 로컬
 * 로어북을 저장함. 같은 이름의 기존 로어북은 먼저 제거함.
 */
export const upsertLocalLoreBookApi: ScriptingApiDefinition = {
  name: "upsertLocalLoreBook",
  /**
   * Creates the `upsertLocalLoreBook` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `upsertLocalLoreBook` 핸들러를 생성함.
   */
  create: (ctx) => {
    return async (
      id: string,
      name: string,
      content: string,
      options: unknown,
    ) => {
      const parsedOptions = upsertLoreBookOptionsSchema.safeParse(
        options ?? {},
      );
      logger.debug("upsertLocalLoreBook called: name={name}, key={key}", {
        name,
        key: parsedOptions.success ? parsedOptions.data.key : undefined,
        mode: ctx.mode,
      });
      if (!ctx.safeIds.has(id)) {
        logger.debug("upsertLocalLoreBook: permission denied");
        return;
      }

      const scriptingChar = ctx.getScriptingCharacter();
      const currentChat = ctx.state.chat;
      if (
        !scriptingChar ||
        scriptingChar.type !== "character" ||
        !currentChat ||
        !parsedOptions.success
      ) {
        return;
      }

      const newLocalLoreBooks = updateLocalLoreBooks(
        currentChat.localLore,
        name,
        content,
        parsedOptions.data,
      );
      currentChat.localLore = newLocalLoreBooks;
      ctx.state.chatFieldsMutated = true;
      const chatId = currentChat.id || activeSelection.chatId;
      if (chatId) {
        const sql = await getSqlStorage();
        await sql.chat.update(chatId, { localLore: newLocalLoreBooks });
      }
    };
  },
};

/**
 * Replaces a named local lorebook entry while preserving other entries.
 * 다른 항목을 유지하면서 이름이 지정된 로컬 로어북 항목을 교체함.
 *
 * @param localLore - Existing local lorebooks. 기존 로컬 로어북.
 * @param name - Lorebook comment name to replace. 교체할 로어북 주석 이름.
 * @param content - New lorebook content. 새 로어북 내용.
 * @param options - Validated upsert options. 검증된 업서트 옵션.
 * @returns Updated local lorebook list. 갱신된 로컬 로어북 목록.
 */
function updateLocalLoreBooks(
  localLore: Array<{
    key: string;
    secondkey: string;
    insertorder: number;
    comment: string;
    content: string;
    mode: "multiple" | "constant" | "normal" | "child" | "folder";
    alwaysActive: boolean;
    selective: boolean;
    useRegex?: boolean;
  }>,
  name: string,
  content: string,
  options: UpsertLoreBookOptions,
) {
  const newLocalLoreBooks = localLore.filter((book) => book.comment !== name);
  newLocalLoreBooks.push({
    alwaysActive: options.alwaysActive,
    comment: name,
    content,
    insertorder: options.insertOrder,
    mode: "normal",
    key: options.key,
    secondkey: options.secondKey,
    selective: Boolean(options.secondKey),
    useRegex: options.regex,
  });
  return newLocalLoreBooks;
}
