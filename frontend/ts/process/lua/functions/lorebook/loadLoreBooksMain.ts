import { getLogger } from "@logtape/logtape";
import { createPresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { loadLoreBookV3Prompt } from "../../../lorebook/lorebook.svelte";
import { risuChatParser } from "../../../../parser/parser.svelte";
import { countTokenTexts } from "../../../../tokenizer/tokenizer";
import type {
  ResolvedScriptingCharacter,
  ScriptingApiDefinition,
  ScriptingApiContext,
} from "../../types";

const logger = getLogger(["haejeok", "lua", "lorebook"]);

type LoreCandidate = {
  parsed: string;
  role: "char" | "user" | "system";
};

type ActiveLoreBook = Awaited<
  ReturnType<typeof loadLoreBookV3Prompt>
>["actives"][number];

/**
 * Reads the active preset max context, falling back to the first preset.
 * 활성 프리셋의 최대 컨텍스트를 읽고 없으면 첫 번째 프리셋을 사용함.
 *
 * @param sql - SQL storage instance. SQL 저장소 인스턴스.
 * @returns Configured max context, or undefined when no presets exist. 설정된 최대 컨텍스트, 프리셋이 없으면 undefined.
 */
async function loadMaxContextSetting(
  sql: ISqlStorage,
): Promise<number | undefined> {
  const activePreset = await sql.preset.active.get();
  if (activePreset) {
    return (await activePreset.get("maxContext")).maxContext;
  }
  const first = await sql.preset.list({ offset: 0, limit: 1 });
  if (first.length === 0) return undefined;
  return (await sql.preset.read(first[0].id, "maxContext")).maxContext;
}

/**
 * Builds parsed, role-normalized lorebook candidates.
 * 파싱되고 역할이 정규화된 로어북 후보를 생성함.
 *
 * @param books - Active lorebook entries. 활성 로어북 항목.
 * @param character - Character used for chat parsing. 채팅 파싱에 사용할 캐릭터.
 * @param ctx - Scripting API context. 스크립팅 API 컨텍스트.
 * @returns Non-empty lore candidates. 비어 있지 않은 로어 후보.
 */
function buildLoreCandidates(
  books: ActiveLoreBook[],
  character: Exclude<ResolvedScriptingCharacter, { type: "group" }>,
  ctx: ScriptingApiContext,
): LoreCandidate[] {
  const candidates: LoreCandidate[] = [];
  for (const book of books) {
    const parsed = risuChatParser(book.prompt, {
      chara: character,
      chatTarget: ctx.state.chatTarget,
    }).trim();
    if (parsed.length === 0) continue;
    candidates.push({
      parsed,
      role: book.role === "assistant" ? "char" : book.role,
    });
  }
  return candidates;
}

/**
 * Selects lorebook candidates within the available token budget.
 * 사용 가능한 토큰 예산 내에서 로어북 후보를 선택함.
 *
 * @param candidates - Candidate lore entries. 후보 로어 항목.
 * @param maxContext - Maximum allowed tokens. 허용되는 최대 토큰 수.
 * @returns Selected lore entries for the Lua response. Lua 응답용으로 선택된 로어 항목.
 */
async function selectLoreBooks(
  candidates: LoreCandidate[],
  maxContext: number,
): Promise<Array<{ data: string; role: LoreCandidate["role"] }>> {
  const tokenCounts =
    candidates.length > 0
      ? await countTokenTexts(candidates.map((candidate) => candidate.parsed))
      : [];
  let totalTokens = 0;
  const loreBooks: Array<{ data: string; role: LoreCandidate["role"] }> = [];
  for (let i = 0; i < candidates.length; i++) {
    const tokens = tokenCounts[i] ?? 0;
    if (totalTokens + tokens > maxContext) break;
    totalTokens += tokens;
    loreBooks.push({
      data: candidates[i].parsed,
      role: candidates[i].role,
    });
  }
  return loreBooks;
}

/**
 * Scripting API definition for `loadLoreBooksMain`.
 * Loads the active lorebook prompts for the current chat target, parses
 * their macros, and returns them as a JSON string of `{ data, role }`
 * entries until the reserved token budget (`maxContext - reserve`) is
 * exceeded. Returns `undefined` when the id is not a low-level id or the
 * selected character is not a character, and an empty JSON array when the
 * remaining context is negative.
 *
 * `loadLoreBooksMain` 스크립팅 API 정의.
 * 현재 채팅 타겟에 대한 활성 로어북 프롬프트를 로드하고 매크로를
 * 해석한 뒤, 예약된 토큰 예산(`maxContext - reserve`)을 초과할 때까지
 * `{ data, role }` 항목의 JSON 문자열로 반환함. id가 low-level id가
 * 아니거나 선택된 캐릭터가 캐릭터가 아닌 경우 `undefined`를 반환하고,
 * 남은 컨텍스트가 음수인 경우 빈 JSON 배열을 반환함.
 */
export const loadLoreBooksMainApi: ScriptingApiDefinition = {
  name: "loadLoreBooksMain",
  /**
   * Creates the `loadLoreBooksMain` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `loadLoreBooksMain` 핸들러를 생성함.
   */
  create: (ctx) => {
    return async (id: string, reserve: number = 0) => {
      const safeReserve =
        typeof reserve === "number" && Number.isFinite(reserve) ? reserve : 0;
      logger.debug("loadLoreBooksMain called: id={id}, reserve={reserve}", {
        id,
        reserve: safeReserve,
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
      const maxContextSetting = await loadMaxContextSetting(sql);
      const maxContext =
        (maxContextSetting ?? createPresetSettings().maxContext) - safeReserve;
      if (maxContext < 0) return JSON.stringify([]);

      const candidates = buildLoreCandidates(
        fullLoreBooks,
        selectedChar,
        ctx,
      );
      return JSON.stringify(await selectLoreBooks(candidates, maxContext));
    };
  },
};
