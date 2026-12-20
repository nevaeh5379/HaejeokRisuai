import { getLogger } from "@logtape/logtape";
import { createPresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { loadLoreBookV3Prompt } from "../../../lorebook/lorebook.svelte";
import { risuChatParser } from "../../../../parser/parser.svelte";
import { countTokenTexts } from "../../../../tokenizer/tokenizer";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "lorebook"]);

/**
 * Scripting API definition for `loadLoreBooksMain`.
 * Loads the active lorebook prompts for the current chat target, parses
 * their macros, and returns them as a JSON string of `{ data, role }`
 * entries until the reserved token budget (`maxContext - reserve`) is
 * exceeded. Returns `undefined` when the id is not a low-level id or the
 * selected character is not a character, and an empty JSON array when the
 * remaining context is negative.
 *
 * `loadLoreBooksMain` 스크립팅 API 정의입니다.
 * 현재 채팅 타겟에 대한 활성 로어북 프롬프트를 로드하고 매크로를
 * 해석한 뒤, 예약된 토큰 예산(`maxContext - reserve`)을 초과할 때까지
 * `{ data, role }` 항목의 JSON 문자열로 반환합니다. id가 low-level id가
 * 아니거나 선택된 캐릭터가 캐릭터가 아닌 경우 `undefined`를 반환하고,
 * 남은 컨텍스트가 음수인 경우 빈 JSON 배열을 반환합니다.
 */
export const loadLoreBooksMainApi: ScriptingApiDefinition = {
  name: "loadLoreBooksMain",
  /**
   * Creates the `loadLoreBooksMain` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `loadLoreBooksMain` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return async (id: string, reserve: number) => {
      logger.debug("loadLoreBooksMain called: id={id}, reserve={reserve}", {
        id,
        reserve,
        mode: ctx.mode,
      });
      if (!ctx.lowLevelIds.has(id)) {
        logger.debug("loadLoreBooksMain: permission denied");
        return;
      }

      const selectedChar = ctx.getScriptingCharacter();

      if (!selectedChar || selectedChar.type !== "character") return;

      const fullLoreBooks = (
        await loadLoreBookV3Prompt(ctx.state.chatTarget)
      ).actives;
      const sql = await getSqlStorage();
      const activePreset = await sql.preset.active.get();
      let maxContextSetting: number | undefined;
      if (activePreset) {
        maxContextSetting = (await activePreset.get("maxContext")).maxContext;
      } else {
        const first = await sql.preset.list({ offset: 0, limit: 1 });
        if (first.length > 0) {
          maxContextSetting = (
            await sql.preset.read(first[0].id, "maxContext")
          ).maxContext;
        }
      }
      const maxContext =
        (maxContextSetting ?? createPresetSettings().maxContext) - reserve;
      if (maxContext < 0) return JSON.stringify([]);

      const candidates: Array<{ parsed: string; role: "char" | "user" | "system" }> = [];
      for (const book of fullLoreBooks) {
        const parsed = risuChatParser(book.prompt, {
          chara: selectedChar,
          chatTarget: ctx.state.chatTarget,
        }).trim();
        if (parsed.length === 0) continue;
        candidates.push({
          parsed,
          role: book.role === "assistant" ? "char" : book.role,
        });
      }

      const tokenCounts =
        candidates.length > 0
          ? await countTokenTexts(candidates.map((c) => c.parsed))
          : [];

      let totalTokens = 0;
      const loreBooks = [];
      for (let i = 0; i < candidates.length; i++) {
        const tokens = tokenCounts[i] ?? 0;
        if (totalTokens + tokens > maxContext) break;
        totalTokens += tokens;
        loreBooks.push({
          data: candidates[i].parsed,
          role: candidates[i].role,
        });
      }

      return JSON.stringify(loreBooks);
    };
  },
};