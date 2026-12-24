import { LRUCache } from "lru-cache";
import type { customscript } from "@risuai/protocol/domain/database.ts";
import { displayController } from "../../chatRender";
import type { ChatVarTarget } from "../../parser/chatVar.svelte";
import {
  type CbsConditions,
  risuChatParser,
} from "../../parser/parser.svelte";
import type { ScriptMode, ScriptParserContext } from "./scriptExecution";

const SCRIPT_CACHE_MAX_ENTRIES = 128;
const SCRIPT_CACHE_MAX_CHARS = 1024 * 1024;
const processScriptCache = new LRUCache<string, string>({
  max: SCRIPT_CACHE_MAX_ENTRIES,
  maxSize: SCRIPT_CACHE_MAX_CHARS,
  sizeCalculation: (value, key) => key.length + value.length + 1,
});

export type ScriptCacheKeyInput = {
  scripts: customscript[];
  data: string;
  mode: ScriptMode;
  chatID: number;
  cbsConditions: CbsConditions;
  chatTarget?: ChatVarTarget;
  parserContext?: ScriptParserContext;
};

function scriptUsesAuthorNote(script: customscript, mode: ScriptMode): boolean {
  if (script.type !== mode) return false;
  return Boolean(
    script.flag?.includes("<cbs>") ||
      script.ableFlag ||
      /author_?note/i.test(script.in + script.out),
  );
}

function hasAuthorNoteSensitiveScript(input: ScriptCacheKeyInput): boolean {
  if (input.chatTarget?.authorNoteContent === undefined) return false;
  for (const script of input.scripts) {
    if (scriptUsesAuthorNote(script, input.mode)) return true;
  }
  return false;
}

function scriptCacheHashSegment(
  script: customscript,
  input: ScriptCacheKeyInput,
): string {
  const inputText = script.flag?.includes("<cbs>")
    ? risuChatParser(script.in, {
        chatID: input.chatID,
        cbsConditions: input.cbsConditions,
        chatTarget: input.chatTarget,
        ...input.parserContext,
      })
    : script.in;
  return `${inputText}|||${script.out}${input.chatID}|||${script.flag ?? ""}|||${script.ableFlag ? 1 : 0}`;
}

/**
 * Generates a deterministic cache key for processed script output, scoped by
 * target chat and explicit persona parser context.
 * 대상 채팅과 명시적 페르소나 파서 컨텍스트로 범위가 지정된 스크립트 처리
 * 출력용 결정적 캐시 키를 생성함.
 *
 * @param input - Script cache key inputs. 스크립트 캐시 키 입력값.
 * @returns Cache key string, or empty string when caching must be bypassed. 캐시 키 문자열, 캐싱을 건너뛰어야 하면 빈 문자열.
 */
export function generateScriptCacheKey(input: ScriptCacheKeyInput): string {
  if (hasAuthorNoteSensitiveScript(input)) return "";
  const targetKey = input.chatTarget
    ? `${input.chatTarget.characterId}:${input.chatTarget.chatId}`
    : "selected";
  const personaKey = input.parserContext
    ? `${input.parserContext.userName ?? ""}\0${input.parserContext.personaPrompt ?? ""}`
    : "";
  let hash =
    input.data +
    "|||" +
    input.mode +
    "|||" +
    displayController.scriptCacheRevision +
    "|||" +
    targetKey +
    "|||" +
    personaKey +
    "|||";
  for (const script of input.scripts) {
    if (script.type !== input.mode) continue;
    hash += scriptCacheHashSegment(script, input);
  }
  return hash;
}

/**
 * Stores processed script output in the bounded LRU cache when within budget.
 * 크기 제한 내일 때 처리된 스크립트 출력을 제한된 LRU 캐시에 저장함.
 *
 * @param hash - Generated cache key. 생성된 캐시 키.
 * @param result - Processed script output. 처리된 스크립트 출력.
 */
export function cacheScript(hash: string, result: string): void {
  if (!hash) return;
  if (hash.length + result.length + 1 > SCRIPT_CACHE_MAX_CHARS) return;
  processScriptCache.set(hash, result);
}

/**
 * Reads a cached script output by key.
 * 키로 캐시된 스크립트 출력을 조회함.
 *
 * @param hash - Generated cache key. 생성된 캐시 키.
 * @returns Cached output, or `undefined` on miss. 캐시된 출력, 미스 시 `undefined`.
 */
export function getScriptCache(hash: string): string | undefined {
  return processScriptCache.get(hash);
}

/**
 * Clears all entries from the processed script LRU cache.
 * 처리된 스크립트 LRU 캐시의 모든 항목을 비움.
 */
export function clearProcessScriptCache(): void {
  processScriptCache.clear();
}
