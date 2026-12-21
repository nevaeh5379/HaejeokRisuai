import { getLogger } from "@logtape/logtape";
import type { loreBook } from "@risuai/protocol/domain/database.ts";
import { getModuleLorebooksWithSource } from "../../../modules/modules";
import { risuChatParser } from "../../../../parser/parser.svelte";
import type {
  ResolvedScriptingCharacter,
  ScriptingApiContext,
  ScriptingEngineState,
} from "../../types";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "lorebook"]);

type LoreSource = {
  lorebook: loreBook;
  sourceModuleId: string | undefined;
};

/**
 * Resolves module override IDs for sandbox-aware lorebook lookup.
 * 샌드박스 인식 로어북 조회를 위한 모듈 재정의 ID를 결정합니다.
 *
 * @param state - Current scripting state. 현재 스크립팅 상태입니다.
 * @returns Module IDs to include, or undefined for default modules. 포함할 모듈 ID 또는 기본 모듈의 경우 undefined입니다.
 */
function resolveModuleOverrideIds(
  state: ScriptingEngineState,
): string[] | undefined {
  if (state.sandboxModuleIds?.length) return state.sandboxModuleIds;
  if (!state.sandboxOwnerModuleId) return undefined;
  const ids: string[] = [];
  if (state.sourceModuleId) ids.push(state.sourceModuleId);
  ids.push(state.sandboxOwnerModuleId);
  return ids;
}

/**
 * Combines local, global, and module lore sources in lookup order.
 * 조회 순서대로 로컬, 전역, 모듈 로어 소스를 결합합니다.
 *
 * @param chat - Current chat, if any. 현재 채팅(있는 경우)입니다.
 * @param character - Selected non-group character. 선택된 비그룹 캐릭터입니다.
 * @param moduleSources - Lorebooks supplied by modules. 모듈이 제공한 로어북입니다.
 * @returns Ordered lore sources. 순서가 지정된 로어 소스입니다.
 */
function buildLoreSources(
  chat: ScriptingEngineState["chat"],
  character: Exclude<ResolvedScriptingCharacter, { type: "group" }>,
  moduleSources: LoreSource[],
): LoreSource[] {
  const sources: LoreSource[] = [];
  for (const lorebook of chat?.localLore ?? []) {
    sources.push({ lorebook, sourceModuleId: undefined });
  }
  for (const lorebook of character.globalLore) {
    sources.push({ lorebook, sourceModuleId: undefined });
  }
  sources.push(...moduleSources);
  return sources;
}

/**
 * Finds lore entries whose comment matches the search string, parsing content.
 * 주석이 검색 문자열과 일치하는 로어 항목을 찾아 내용을 파싱합니다.
 *
 * @param sources - Lore sources to search. 검색할 로어 소스입니다.
 * @param search - Exact comment search string. 정확한 주석 검색 문자열입니다.
 * @param character - Character used for chat parsing. 채팅 파싱에 사용할 캐릭터입니다.
 * @param ctx - Scripting API context. 스크립팅 API 컨텍스트입니다.
 * @returns Matching lore entries with parsed content. 파싱된 내용이 있는 일치 로어 항목입니다.
 */
function findMatchingLore(
  sources: LoreSource[],
  search: string,
  character: Exclude<ResolvedScriptingCharacter, { type: "group" }>,
  ctx: ScriptingApiContext,
) {
  const found: Array<
    loreBook & { sourceModuleId: string | undefined; content: string }
  > = [];
  for (const { lorebook, sourceModuleId } of sources) {
    if (lorebook.comment !== search) continue;
    found.push({
      ...lorebook,
      sourceModuleId,
      content: risuChatParser(lorebook.content, {
        chara: character,
        chatTarget: ctx.state.chatTarget,
      }),
    });
  }
  return found;
}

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
        resolveModuleOverrideIds(ctx.state),
        ctx.state.chat,
      );
      const loreSources = buildLoreSources(
        ctx.state.chat,
        selectedChar,
        moduleLoreSources,
      );
      const found = findMatchingLore(loreSources, search, selectedChar, ctx);
      return JSON.stringify(found);
    };
  },
};
