import { getLogger } from "@logtape/logtape";
import { getModuleLorebooksWithSource } from "../../../modules/modules";
import { risuChatParser } from "../../../../parser/parser.svelte";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "lorebook"]);

/**
 * Scripting API definition for `getLoreBooksMain`.
 * Searches the chat-local lorebooks, the character's global lorebooks, and
 * module lorebooks for entries whose `comment` matches the given search
 * string, and returns the matches as a JSON string with parsed content.
 * Returns an empty array when there is no selected character or the
 * character is a group.
 *
 * `getLoreBooksMain` 스크립팅 API 정의입니다.
 * 채팅 로컬 로어북, 캐릭터의 글로벌 로어북, 모듈 로어북에서 `comment`가
 * 주어진 검색 문자열과 일치하는 항목을 찾아, 해석된 내용과 함께 JSON
 * 문자열로 반환합니다. 선택된 캐릭터가 없거나 캐릭터가 그룹인 경우 빈
 * 배열을 반환합니다.
 */
export const getLoreBooksMainApi: ScriptingApiDefinition = {
  name: "getLoreBooksMain",
  /**
   * Creates the `getLoreBooksMain` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `getLoreBooksMain` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return async (id: string, search: string) => {
      logger.debug("getLoreBooksMain called: search={search}", {
        search,
        mode: ctx.mode,
      });
      const selectedChar = ctx.getScriptingCharacter();
      if (!selectedChar || selectedChar.type === "group") {
        return JSON.stringify([]);
      }

      const moduleLoreSources = await getModuleLorebooksWithSource(
        selectedChar,
        ctx.state.sandboxModuleIds?.length
          ? ctx.state.sandboxModuleIds
          : ctx.state.sandboxOwnerModuleId
            ? [
                ctx.state.sourceModuleId,
                ctx.state.sandboxOwnerModuleId,
              ].filter((id): id is string => Boolean(id))
            : undefined,
        ctx.state.chat,
      );

      const loreSources = [
        ...(ctx.state.chat?.localLore ?? []).map((lorebook) => ({
          lorebook,
          sourceModuleId: undefined,
        })),
        ...(selectedChar.globalLore ?? []).map((lorebook) => ({
          lorebook,
          sourceModuleId: undefined,
        })),
        ...moduleLoreSources,
      ];

      const found = [];
      for (const { lorebook, sourceModuleId } of loreSources) {
        if (lorebook.comment === search) {
          found.push({
            ...lorebook,
            sourceModuleId,
            content: risuChatParser(lorebook.content, {
              chara: selectedChar,
              chatTarget: ctx.state.chatTarget,
            }),
          });
        }
      }

      return JSON.stringify(found);
    };
  },
};