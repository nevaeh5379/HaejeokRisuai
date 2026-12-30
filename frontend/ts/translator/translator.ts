import DOMPurify from "dompurify";
import { get } from "svelte/store";
import { z } from "zod";
import { globalFetch } from "../core/globalApi.svelte";
import { isTauri, isNodeServer } from "src/ts/core/platform";
import { alertError } from "../gui/alert";
import { doingChat } from "../process/chat/runtimeState";
import { processScriptFull } from "../process/scripts/scripts";
import { applyMarkdownToNode } from "../parser/parser.svelte";
import {
  createEmptyCharacterParseFields,
  type CharacterRuntimeFields,
} from "../character/characterParseFields";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { getNodetextToSentence, sleep } from "../util/util";
import sendSound from "../../etc/send.mp3";

import {
  getLLMCache,
  LLMCacheStorage,
  searchLLMCache,
  setLLMCache,
  exportLLMCacheAsJSON,
  importLLMCacheFromJSON,
  clearLLMCache,
} from "./translatorCache";
import {
  getCurrentTranslatorPreset,
  loadBergamotTranslate,
  readPresetFields,
  readTranslationCharacter,
  type TranslationCharacter,
} from "./translatorShared";
import { applyEdittransRegex as applyEdittransScripts } from "./translatorEdittrans";
import { translateLLM } from "./translatorLlm";

export {
  LLMCacheStorage,
  getLLMCache,
  searchLLMCache,
  setLLMCache,
  exportLLMCacheAsJSON,
  importLLMCacheFromJSON,
  clearLLMCache,
};
export { getCurrentTranslatorPreset };

const cache = new Map<string, string>();
const maxTranslationCacheEntries = 128;

/**
 * Stores a translation in the LRU cache, evicting the oldest entry when the
 * cache grows past its maximum size.
 * 번역을 LRU 캐시에 저장하며, 캐시가 최대 크기를 넘으면 가장 오래된
 * 항목을 제거함.
 *
 * @param key - Cache key. / 캐시 키.
 * @param value - Translated value. / 번역된 값.
 */
function cacheTranslation(key: string, value: string) {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > maxTranslationCacheEntries) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
}

let waitTrans = 0;

/**
 * Throttles DeepLX requests so that consecutive calls are spaced at least
 * three seconds apart.
 * DeepLX 요청을 제한하여 연속 호출 최소 간격을 3초로 맞춤.
 *
 * @param noWaitForTranslate - When true, throttling is skipped. / true이면 제한을 건너뜀.
 */
async function waitForDeeplThrottle(
  noWaitForTranslate: boolean | undefined,
): Promise<void> {
  if (noWaitForTranslate) return;
  const now = Date.now();
  const scheduled = Math.max(now, waitTrans);
  waitTrans = scheduled + 3000;
  if (scheduled > now) await sleep(scheduled - now);
}

/**
 * Computes the source language code for a translation request.
 * 번역 요청의 원본 언어 코드를 계산함.
 *
 * @param translatorType - Configured translator engine. / 설정된 번역 엔진.
 * @param translatorInputLanguage - User-configured input language. / 사용자가 설정한 입력 언어.
 * @param modelLanguage - Language derived from the active model. / 활성 모델에서 도출된 언어.
 * @returns The source language code. / 원본 언어 코드.
 */
function resolveSourceLanguage(
  translatorType: string,
  translatorInputLanguage: string | undefined,
  modelLanguage: string,
): string {
  if (translatorType === "deepl") return "auto";
  if (translatorType === "google") return translatorInputLanguage || "auto";
  return modelLanguage;
}

/**
 * Translates text using the configured translator engine, serving repeated
 * requests from an in-memory cache.
 * 설정된 번역 엔진으로 텍스트를 번역하며, 반복 요청은 메모리 캐시에서
 * 제공함.
 *
 * @param text - Source text. / 원본 텍스트.
 * @param reverse - Whether to translate back to the source language. / 원본 언어로 되번역할지 여부.
 * @returns The translated text. / 번역된 텍스트.
 */
export async function translate(text: string, reverse: boolean) {
  const sql = await getSqlStorage();
  const [settings, presetFields] = await Promise.all([
    sql.setting.getMany([
      "translatorType",
      "translatorInputLanguage",
      "translator",
    ]),
    readPresetFields("aiModel"),
  ]);
  const translatorType = settings.translatorType ?? "google";
  const translator = settings.translator ?? "";
  const modelLanguage = (presetFields?.aiModel ?? "").startsWith("novellist")
    ? "ja"
    : "en";
  const sourceLanguage = resolveSourceLanguage(
    translatorType,
    settings.translatorInputLanguage,
    modelLanguage,
  );
  const from = reverse ? translator : sourceLanguage;
  const to = reverse ? modelLanguage : translator;
  const cacheKey = JSON.stringify([translatorType, from, to, text]);
  const cached = cache.get(cacheKey);
  if (cached !== undefined) {
    cacheTranslation(cacheKey, cached);
    return cached;
  }
  return runTranslator(text, from, to);
}

/** Options accepted by a translation run.
 * 번역 실행이 받는 옵션. */
interface TranslatorRunArg {
  from: string;
  to: string;
  host: string;
  translatorNote?: string;
}

/**
 * Detects lines that must never be merged or translated, such as embedded
 * media directives and blank lines.
 * 임베디드 미디어 지시어와 빈 줄처럼 병합·번역하면 안 되는 줄을 감지함.
 *
 * @param line - Source line. / 원본 줄.
 * @returns Whether the line passes through untranslated. / 번역 없이 통과하는 줄이면 true.
 */
function isPassthroughLine(line: string): boolean {
  return (
    line.startsWith("{{img") ||
    line.startsWith("{{raw") ||
    line.startsWith("{{video") ||
    (line.startsWith("{{audio") && line.endsWith("}}")) ||
    line.length === 0
  );
}

/**
 * Splits text into translatable chunks, merging consecutive translatable
 * lines and keeping passthrough lines separate.
 * 텍스트를 번역 가능한 청크로 나누어 연속된 번역 대상 줄은 병합하고
 * 통과 줄은 분리해 유지함.
 *
 * @param text - Source text. / 원본 텍스트.
 * @returns Chunks paired with their translatable flag. / 번역 가능 여부가 짝을 이루는 청크 배열.
 */
function buildTranslationChunks(text: string): [string, boolean][] {
  const chunks: [string, boolean][] = [];
  for (const line of text.split("\n")) {
    if (isPassthroughLine(line)) {
      chunks.push([line, false]);
      continue;
    }
    const previousChunk = chunks.at(-1);
    if (previousChunk && previousChunk[1]) {
      previousChunk[0] += "\n" + line;
    } else {
      chunks.push([line, true]);
    }
  }
  return chunks;
}

/**
 * Persists a completed translation in the cache (and reverse cache when the
 * source language is explicit).
 * 완료된 번역을 캐시에 저장하며, 원본 언어가 명시된 경우 역방향 캐시도 함께 저장함.
 *
 * @param entry - Translation cache entry fields. / 번역 캐시 항목 필드.
 */
function storeTranslationCache(entry: {
  engine: string;
  from: string;
  to: string;
  source: string;
  translated: string;
}): void {
  const { engine, from, to, source, translated } = entry;
  cacheTranslation(JSON.stringify([engine, from, to, source]), translated);
  if (from !== "auto") {
    cacheTranslation(JSON.stringify([engine, to, from, translated]), source);
  }
}

/**
 * Translates text through the configured engine, splitting into cacheable
 * chunks and skipping caching when a transient transport failure occurs.
 * 설정된 엔진으로 텍스트를 번역하며 청크 단위로 처리하고 일시적 전송 실패가
 * 발생한 경우 캐시 저장을 건너뜀.
 *
 * @param text - Text to translate. / 번역할 텍스트.
 * @param from - Source language code. / 원본 언어 코드.
 * @param to - Target language code. / 대상 언어 코드.
 * @param exarg - Extra options such as the translator note. / 번역기 노트 등 추가 옵션.
 * @returns The translated text. / 번역된 텍스트.
 */
export async function runTranslator(
  text: string,
  from: string,
  to: string,
  exarg?: { translatorNote?: string },
) {
  const arg: TranslatorRunArg = {
    from,
    to,

    host: "translate.googleapis.com",

    translatorNote: exarg?.translatorNote,
  };
  const sql = await getSqlStorage();
  const engine = (await sql.setting.get("translatorType")) ?? "google";
  const chunks = buildTranslationChunks(text);

  const fullResult: string[] = [];
  let allChunksCacheable = true;

  for (const chunk of chunks) {
    const trimed = chunk[0].trim();
    if (!chunk[1] || trimed.length === 0) {
      fullResult.push(chunk[0]);
      continue;
    }
    const chunkOutcome = await translateMain(trimed, arg);
    const result = chunkOutcome.text;
    if (result.startsWith("ERR::")) {
      void alertError(result);
      return text;
    }
    if (!chunkOutcome.cacheable) {
      allChunksCacheable = false;
      fullResult.push(chunk[0]);
      continue;
    }
    fullResult.push(result.trim());
  }

  if (!allChunksCacheable) return fullResult.join("\n");

  const result = fullResult.join("\n").trim();
  if (!arg.translatorNote) {
    storeTranslationCache({ engine, from, to, source: text, translated: result });
  }

  return result;
}

/** Zod schema of a successful DeepL API response.
 * 성공한 DeepL API 응답의 Zod 스키마. */
const deeplResponseSchema = z.strictObject({
  translations: z.array(z.strictObject({ text: z.string() })),
});

/** Zod schema of a successful DeepLX API response.
 * 성공한 DeepLX API 응답의 Zod 스키마. */
const deeplXResponseSchema = z.strictObject({ data: z.string() });

/**
 * Translates text through the DeepL REST API.
 * DeepL REST API로 텍스트를 번역함.
 *
 * @param text - Source text. / 원본 텍스트.
 * @param arg - Translation options. / 번역 옵션.
 * @param options - DeepL credentials and endpoint options. / DeepL 자격 증명 및 엔드포인트 옵션.
 * @returns The translated text or an `ERR::` prefixed error. / 번역된 텍스트 또는 `ERR::` 접두사 오류.
 */
async function translateDeepL(
  text: string,
  arg: TranslatorRunArg,
  options: { key: string; freeApi: boolean },
): Promise<string> {
  const body = {
    text: [text],
    target_lang: arg.to.toLocaleUpperCase(),
    ...(arg.from === "auto"
      ? {}
      : { source_lang: arg.from.toLocaleUpperCase() }),
  };
  const url = options.freeApi
    ? "https://api-free.deepl.com/v2/translate"
    : "https://api.deepl.com/v2/translate";
  const f = await globalFetch(url, {
    headers: {
      Authorization: "DeepL-Auth-Key " + options.key,
      "Content-Type": "application/json",
    },
    body: body,
  });

  if (!f.ok) return "ERR::DeepL API Error" + String(f.data);

  const parsed = deeplResponseSchema.safeParse(f.data);
  if (!parsed.success) {
    throw new Error("ERR::DeepL API Error" + String(f.data));
  }
  return parsed.data.translations[0].text;
}

/**
 * Normalizes a DeepLX base URL into its translate endpoint.
 * DeepLX 기본 URL을 translate 엔드포인트로 정규화함.
 *
 * @param baseUrl - Configured DeepLX base URL. / 설정된 DeepLX 기본 URL.
 * @returns The normalized translate endpoint URL. / 정규화된 translate 엔드포인트 URL.
 */
function buildDeeplXUrl(baseUrl: string): string {
  let url = baseUrl;
  if (url.endsWith("/")) url = url.slice(0, -1);
  if (!url.endsWith("/translate")) url += "/translate";
  return url;
}

/**
 * Translates text through a self-hosted DeepLX endpoint.
 * 자체 호스팅 DeepLX 엔드포인트로 텍스트를 번역함.
 *
 * @param text - Source text. / 원본 텍스트.
 * @param arg - Translation options. / 번역 옵션.
 * @param options - DeepLX endpoint and token options. / DeepLX 엔드포인트 및 토큰 옵션.
 * @param noWaitForTranslate - When true, request throttling is skipped. / true이면 요청 제한을 건너뜀.
 * @returns The translated text or an `ERR::` prefixed error. / 번역된 텍스트 또는 `ERR::` 접두사 오류.
 */
async function translateDeepLX(
  text: string,
  arg: TranslatorRunArg,
  options: { url: string; token: string },
  noWaitForTranslate: boolean | undefined,
): Promise<string> {
  await waitForDeeplThrottle(noWaitForTranslate);

  const url = buildDeeplXUrl(options.url);

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };

  const body = {
    text: text,
    target_lang: arg.to.toLocaleUpperCase(),
    source_lang: arg.from.toLocaleUpperCase(),
  };

  if (options.token.trim() !== "") {
    headers["Authorization"] = "Bearer " + options.token;
  }

  //Since the DeepLX API is non-CORS restricted, we can use the plain fetch function
  const f = await globalFetch(url, {
    method: "POST",
    headers: headers,
    body: body,
    plainFetchForce: true,
  });

  if (!f.ok) return "ERR::DeepLX API Error" + String(f.data);

  const parsed = deeplXResponseSchema.safeParse(f.data);
  if (!parsed.success) {
    throw new Error("ERR::DeepLX API Error" + String(f.data));
  }
  return parsed.data.data;
}

/**
 * Translates text through the experimental Google Translate mobile endpoint
 * when a high-quality fetch route is available.
 * 고품질_fetch_ 경로를 사용할 수 있을 때 실험적 Google Translate 모바일
 * 엔드포인트로 텍스트를 번역함.
 *
 * @param text - Source text. / 원본 텍스트.
 * @param arg - Translation options. / 번역 옵션.
 * @returns The translated text, or null when unavailable. / 번역된 텍스트이며 사용할 수 없으면 null.
 */
async function translateGoogleExperimental(
  text: string,
  arg: TranslatorRunArg,
): Promise<string | null> {
  const hqAvailable = isTauri || isNodeServer || Boolean(window.userScriptFetch);

  if (!hqAvailable) return null;

  try {
    const ua = navigator.userAgent;
    const d = await globalFetch(
      `https://translate.google.com/m?tl=${arg.to}&sl=${arg.from}&q=${encodeURIComponent(text)}`,
      {
        headers: {
          "User-Agent": ua,
          Accept: "*/*",
        },
        method: "GET",
      },
    );
    const parser = new DOMParser();
    const dom = parser.parseFromString(String(d.data), "text/html");
    const result = dom.querySelector(".result-container")?.textContent.trim();
    if (result) return result;
  } catch {
    return null;
  }
  return null;
}

/**
 * Result of translating one chunk, indicating whether transient transport
 * failures occurred so callers avoid caching untranslated fallback text.
 * 단일 청크 번역 결과로, 일시적 전송 실패 발생 여부를 함께 전달하여
 * 호출자가 번역되지 않은 폴백 원문을 캐시하지 않도록 함.
 */
interface TranslateChunkOutcome {
  text: string;
  cacheable: boolean;
}

/**
 * Fetches JSON from the Google Translate guest endpoint, returning `null` on
 * transport, body-read, or non-OK HTTP failures while keeping JSON parsing
 * outside so malformed payloads still fail fast.
 * Google Translate 게스트 엔드포인트에서 JSON을 가져오며, 전송·본문 수신·비정상
 * HTTP 실패 시 `null`을 반환하고 JSON 파싱은 외부에 두어 잘못된 페이로드는 즉시 실패하게 함.
 *
 * @param url - Guest endpoint URL. / 게스트 엔드포인트 URL.
 * @returns Parsed JSON payload, or `null` when the request or body stream fails. / 파싱된 JSON 페이로드, 요청 또는 본문 스트림 실패 시 `null`.
 */
async function fetchGoogleTranslatePayload(url: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, { method: "GET" });
  } catch (error) {
    console.warn("[Translator] Google Translate fetch failed:", error);
    return null;
  }
  if (!response.ok) {
    console.warn("[Translator] Google Translate HTTP error:", response.status);
    return null;
  }
  let bodyText: string;
  try {
    bodyText = await response.text();
  } catch (error) {
    console.warn("[Translator] Google Translate body read failed:", error);
    return null;
  }
  return JSON.parse(bodyText);
}

/**
 * Zod schema validating the Google Translate guest endpoint JSON response.
 * Google Translate 게스트 엔드포인트 JSON 응답을 검증하는 Zod 스키마.
 */
const googleTranslateGuestResponseSchema = z.union([
  z.string(),
  z
    .tuple([
      z.array(z.tuple([z.string().nullable()]).rest(z.unknown())).min(1),
    ])
    .rest(z.unknown()),
]);

/**
 * Parses and validates the JSON payload returned by Google Translate's guest
 * endpoint into translated text, failing fast on unexpected response shapes
 * instead of caching untranslated fallback text.
 * Google Translate 게스트 엔드포인트가 반환한 JSON 페이로드를 검증·파싱하며,
 * 예상치 못한 응답 구조는 원문을 캐시하지 않고 즉시 실패시킴.
 *
 * @param res - Raw JSON payload. / 원본 JSON 페이로드.
 * @returns Parsed translated text. / 파싱된 번역 텍스트.
 */
function parseGoogleTranslatePayload(res: unknown): string {
  const parsed = googleTranslateGuestResponseSchema.parse(res);
  if (typeof parsed === "string") return parsed;

  const segments: string[] = [];
  for (const entry of parsed[0]) {
    const value = entry[0];
    if (typeof value === "string" && value.length > 0) segments.push(value);
  }

  return segments
    .join("")
    .replace(/\* ([^*]+)\*/g, "*$1*")
    .replace(/\*([^*]+) \*/g, "*$1*");
}

/**
 * Translates text through the plain Google Translate guest endpoint.
 * 일반 Google Translate 게스트 엔드포인트로 텍스트를 번역함.
 *
 * @param text - Source text. / 원본 텍스트.
 * @param arg - Translation options. / 번역 옵션.
 * @returns The translated text. / 번역된 텍스트.
 */
async function translateGoogleFallback(
  text: string,
  arg: TranslatorRunArg,
): Promise<TranslateChunkOutcome> {
  const url =
    `https://${arg.host}/translate_a/single?client=gtx&dt=t&sl=${arg.from}&tl=${arg.to}&q=` +
    encodeURIComponent(text);

  const res: unknown = await fetchGoogleTranslatePayload(url);
  if (res === null) return { text, cacheable: false };
  return { text: parseGoogleTranslatePayload(res), cacheable: true };
}

/**
 * Translates text through Google, using the experimental endpoint when
 * enabled and available.
 * 사용 가능하고 활성화된 경우 실험적 엔드포인트를 사용하여 Google로
 * 텍스트를 번역함.
 *
 * @param text - Source text. / 원본 텍스트.
 * @param arg - Translation options. / 번역 옵션.
 * @param useExperimental - Whether the experimental endpoint is enabled. / 실험적 엔드포인트 활성화 여부.
 * @returns The translated text and cacheability flag. / 번역된 텍스트와 캐시 가능 여부.
 */
async function translateGoogle(
  text: string,
  arg: TranslatorRunArg,
  useExperimental: boolean,
): Promise<TranslateChunkOutcome> {
  if (useExperimental) {
    const result = await translateGoogleExperimental(text, arg);
    if (result !== null) return { text: result, cacheable: true };
  }
  return translateGoogleFallback(text, arg);
}

/**
 * Dispatches translation to the configured engine: LLM, DeepL, DeepLX,
 * Bergamot, or Google.
 * 번역을 설정된 엔진(LLM, DeepL, DeepLX, Bergamot, Google)으로
 * 전달함.
 *
 * @param text - Source text. / 원본 텍스트.
 * @param arg - Translation options. / 번역 옵션.
 * @returns The translated text (or `ERR::` prefixed error) and cacheability flag. / 번역된 텍스트(또는 `ERR::` 접두사 오류)와 캐시 가능 여부.
 */
async function translateMain(
  text: string,
  arg: TranslatorRunArg,
): Promise<TranslateChunkOutcome> {
  const sql = await getSqlStorage();
  const db = await sql.setting.getMany([
    "translatorType",
    "deeplOptions",
    "noWaitForTranslate",
    "deeplXOptions",
    "useExperimentalGoogleTranslator",
  ]);
  const translatorType = db.translatorType ?? "google";
  if (translatorType === "llm") {
    const tr = arg.to || "en";
    return {
      text: await translateLLM(text, {
        to: tr,
        from: arg.from,
        translatorNote: arg.translatorNote,
      }),
      cacheable: true,
    };
  }
  if (translatorType === "deepl") {
    return {
      text: await translateDeepL(
        text,
        arg,
        db.deeplOptions ?? { key: "", freeApi: false },
      ),
      cacheable: true,
    };
  }
  if (translatorType === "deeplX") {
    return {
      text: await translateDeepLX(
        text,
        arg,
        db.deeplXOptions ?? {
          url: "http://localhost:1188",
          token: "",
        },
        db.noWaitForTranslate,
      ),
      cacheable: true,
    };
  }
  if (translatorType === "bergamot") {
    const bergamotTranslate = await loadBergamotTranslate();
    return {
      text: await bergamotTranslate(text, arg.from, arg.to, false),
      cacheable: true,
    };
  }

  return translateGoogle(text, arg, Boolean(db.useExperimentalGoogleTranslator));
}

/**
 * Translates Vox (Japanese) text back to English.
 * Vox(일본어) 텍스트를 영어로 되번역함.
 *
 * @param text - Source text. / 원본 텍스트.
 * @returns The translated text. / 번역된 텍스트.
 */
export async function translateVox(text: string) {
  return jaTrans(text);
}

/**
 * Translates text from English to Japanese.
 * 텍스트를 영어에서 일본어로 번역함.
 *
 * @param text - Source text. / 원본 텍스트.
 * @returns The translated text. / 번역된 텍스트.
 */
async function jaTrans(text: string) {
  return await runTranslator(text, "en", "ja");
}

/**
 * Reports whether the configured translator is an experimental backend.
 * 설정된 번역기가 실험적 백엔드인지 보고함.
 *
 * @returns True for LLM, DeepL, or DeepLX. / LLM, DeepL, DeepLX이면 true.
 */
export async function isExpTranslator(): Promise<boolean> {
  const sql = await getSqlStorage();
  const translatorType = (await sql.setting.get("translatorType")) ?? "google";
  return (
    translatorType === "llm" ||
    translatorType === "deepl" ||
    translatorType === "deeplX"
  );
}

/** Positional arguments accepted by `translateHTML`.
 * `translateHTML`이 받는 위치 인자. */
interface TranslateHTMLFn {
  (
    html: string,
    reverse: boolean,
    charArg?: CharacterRuntimeFields | string,
    chatID?: number,
    regenerate?: boolean,
    chatTarget?: ChatExecutionTarget,
  ): Promise<string>;
}

/** Shared context for HTML translation passes.
 * HTML 번역 패스의 공통 컨텍스트. */
interface HtmlTranslationTarget {
  charArg: CharacterRuntimeFields | string;
  alwaysExistChar: TranslationCharacter;
  chatID: number;
  chatTarget?: ChatExecutionTarget;
}

/** Engine dispatch context assembled from settings and call arguments.
 * 설정과 호출 인자로부터 조립된 엔진 전달 컨텍스트. */
interface HtmlEngineContext {
  html: string;
  reverse: boolean;
  translatorType: string;
  translator: string;
  translatorInputLanguage?: string;
  playMessageOnTranslateEnd?: boolean;
  htmlTranslation?: boolean;
  combineTranslation?: boolean;
  regenerate: boolean;
  target: HtmlTranslationTarget;
}

/** Full context used while walking the translated DOM.
 * 번역된 DOM을 순회하는 동안 사용되는 전체 컨텍스트. */
interface DomTranslateContext extends HtmlTranslationTarget {
  reverse: boolean;
  combineTranslation: boolean;
  superChunked: boolean;
  promises: Promise<void>[];
}

/** Fallback character used when no real character is available.
 * 실제 캐릭터가 없을 때 사용되는 대체 캐릭터. */
function createFallbackSimpleChar(): CharacterRuntimeFields {
  return createEmptyCharacterParseFields();
}

/**
 * Resolves the character used for script processing: the given argument wins,
 * otherwise the active or target character is loaded.
 * 스크립트 처리에 사용되는 캐릭터를 해석함: 전달된 인자가 우선하며,
 * 없으면 활성 또는 대상 캐릭터를 로드함.
 *
 * @param charArg - Character argument from the caller. / 호출자의 캐릭터 인자.
 * @param chatTarget - Optional chat execution target. / 선택적 채팅 실행 대상.
 * @returns The resolved character. / 해석된 캐릭터.
 */
async function resolveAlwaysExistChar(
  charArg: CharacterRuntimeFields | string,
  chatTarget: ChatExecutionTarget | undefined,
): Promise<TranslationCharacter> {
  const fallbackSimpleChar = createFallbackSimpleChar();
  if (charArg === "") return fallbackSimpleChar;
  if (typeof charArg !== "string") return charArg;
  const activeChaId = activeSelection.chaId;
  const targetCharacter =
    chatTarget && activeChaId === chatTarget.characterId
      ? await readTranslationCharacter(activeChaId)
      : undefined;
  const activeCharacter =
    targetCharacter ?? (await readTranslationCharacter(activeChaId));
  return targetCharacter ?? activeCharacter ?? fallbackSimpleChar;
}

/**
 * Reports whether the output must stay untranslated while a chat is running
 * with an experimental engine without a cache hit.
 * 실험적 엔진으로 채팅이 실행 중이고 캐시 적중이 없을 때 출력을
 * 번역 없이 유지해야 하는지 보고함.
 *
 * @param translatorType - Configured translator engine. / 설정된 번역 엔진.
 * @param html - Source HTML. / 원본 HTML.
 * @returns True when the HTML must be returned unchanged. / HTML을 변경 없이 반환해야 하면 true.
 */
async function shouldSkipWhileChatting(
  translatorType: string,
  html: string,
): Promise<boolean> {
  if (!get(doingChat)) return false;
  const experimentalTranslator =
    translatorType === "llm" ||
    translatorType === "deepl" ||
    translatorType === "deeplX";
  if (!experimentalTranslator) return false;
  return !(translatorType === "llm" && (await getLLMCache(html)) !== null);
}

/**
 * Plays the notification sound configured for translation completion.
 * 번역 완료 시 재생되도록 설정된 알림음을 재생함.
 */
function playTranslateEndSound(): void {
  const audio = new Audio(sendSound);
  audio.play().catch(() => {});
}

/**
 * Applies the edittrans regex scripts to LLM-translated HTML.
 * LLM으로 번역된 HTML에 edittrans 정규식 스크립트를 적용함.
 *
 * @param ctx - Engine dispatch context. / 엔진 전달 컨텍스트.
 * @returns The processed HTML. / 처리된 HTML.
 */
async function translateHtmlWithLlm(
  ctx: HtmlEngineContext,
): Promise<string> {
  const tr = ctx.translator || "en";
  const from = ctx.translatorInputLanguage || "auto";
  const r = await translateLLM(ctx.html, { to: tr, from: from, regenerate: ctx.regenerate });
  if (ctx.playMessageOnTranslateEnd) {
    playTranslateEndSound();
  }

  return await applyEdittransScripts(r, ctx.target.charArg, ctx.target.alwaysExistChar, {
    chatID: ctx.target.chatID,
    chatTarget: ctx.target.chatTarget,
  });
}

/**
 * Translates HTML with the offline Bergamot engine and applies edittrans
 * regex scripts.
 * 오프라인 Bergamot 엔진으로 HTML을 번역하고 edittrans 정규식 스크립트를
 * 적용함.
 *
 * @param ctx - Engine dispatch context. / 엔진 전달 컨텍스트.
 * @returns The processed HTML. / 처리된 HTML.
 */
async function translateHtmlWithBergamot(
  ctx: HtmlEngineContext,
): Promise<string> {
  const presetFields = await readPresetFields("aiModel");
  const from = (presetFields?.aiModel ?? "").startsWith("novellist")
    ? "ja"
    : "en";
  const to = ctx.translator || "en";

  const translateNow = await loadBergamotTranslate();
  const translated = await translateNow(ctx.html, from, to, true);

  return await applyEdittransScripts(
    translated,
    ctx.target.charArg,
    ctx.target.alwaysExistChar,
    { chatID: ctx.target.chatID, chatTarget: ctx.target.chatTarget },
  );
}

/** Mutable state of the super-chunked translation buffer.
 * 슈퍼 청크 번역 버퍼의 가변 상태. */
interface ChunkTranslator {
  push(node: Node, text: string): Promise<void>;
  flush(force?: boolean, additionalLength?: number): Promise<void>;
}

/**
 * Creates the super-chunk translator that buffers small text nodes and
 * translates them in batches.
 * 작은 텍스트 노드를 버퍼링하여 일괄 번역하는 슈퍼 청크 번역기를
 * 생성함.
 *
 * @param reverse - Whether to translate back to the source language. / 원본 언어로 되번역할지 여부.
 * @param superChunked - Whether super-chunking is enabled. / 슈퍼 청크 사용 여부.
 * @returns The chunk translator interface. / 청크 번역기 인터페이스.
 */
function createChunkTranslator(
  reverse: boolean,
  superChunked: boolean,
): ChunkTranslator {
  let chunks: { node: Node; text: string }[] = [];
  let chunkLength = 0;

  async function flush(force = false, additionalLength = 0) {
    if (chunks.length === 0 || !superChunked) return;

    if (!force && chunkLength + additionalLength < 5000) return;

    const currentChunk = chunks;
    chunks = [];
    chunkLength = 0;
    const text = currentChunk.map((chunk) => chunk.text).join("\n■\n");

    const translated = await translate(text, reverse);

    const split = translated.split("■");

    if (split.length !== currentChunk.length) {
      //try translating one by one
      for (const chunk of currentChunk) {
        chunk.node.textContent = await translate(chunk.text, reverse);
      }

      return;
    }

    for (let i = 0; i < split.length; i++) {
      currentChunk[i].node.textContent = split[i];
    }
  }

  async function push(node: Node, text: string) {
    await flush(false, text.length + (chunks.length ? 3 : 0));
    chunkLength += text.length + (chunks.length ? 3 : 0);
    chunks.push({ node, text });
  }

  return { push, flush };
}

/**
 * Translates the text of one DOM node, optionally re-running editdisplay
 * scripts and replacing the node when the script changes the output.
 * 하나의 DOM 노드 텍스트를 번역하며, 필요 시 editdisplay 스크립트를
 * 다시 실행하고 스크립트 출력이 바뀌면 노드를 교체함.
 *
 * @param ctx - DOM translation context. / DOM 번역 컨텍스트.
 * @param chunker - Super-chunk translator. / 슈퍼 청크 번역기.
 * @param node - Node whose text is translated. / 텍스트를 번역할 노드.
 * @param reprocessDisplayScript - Whether to re-run display scripts. / 표시 스크립트를 다시 실행할지 여부.
 */
async function translateNodeText(
  ctx: DomTranslateContext,
  chunker: ChunkTranslator,
  node: Node,
  reprocessDisplayScript = false,
) {
  const text = node.textContent;
  if (!text || text.trim().length === 0) return;

  if (ctx.superChunked) {
    await chunker.push(node, text);
    return;
  }

  const translateChunks = text.split(/\n\n+/g);
  const translatedChunksPromises: Promise<string>[] = [];
  for (const chunk of translateChunks) {
    const translatedPromise = translate(chunk, ctx.reverse);
    translatedChunksPromises.push(translatedPromise);
  }

  const translatedChunks = await Promise.all(translatedChunksPromises);
  const translated = translatedChunks.join("\n\n");
  if (!reprocessDisplayScript) {
    node.textContent = translated;
    return;
  }

  const { data: processedTranslated } = await processScriptFull(
    ctx.alwaysExistChar,
    translated,
    "editdisplay",
    ctx.chatID,
    {},
    ctx.chatTarget,
  );
  // If the translation is the same, don't replace the node
  if (translated === processedTranslated) {
    node.textContent = processedTranslated;
    applyMarkdownToNode(node);
    return;
  }

  // Replace the old node with the new one
  const newNode = document.createElement(
    node.nodeType === Node.TEXT_NODE ? "span" : node.nodeName,
  );
  newNode.innerHTML = DOMPurify.sanitize(processedTranslated);
  node.parentNode?.replaceChild(newNode, node);
  applyMarkdownToNode(newNode);
}

/** Elements whose children never trigger paragraph combining.
 * 자식이 단락 결합을 유발하지 않는 요소들. */
const PARAGRAPH_BLACKLIST = [
  "img",
  "iframe",
  "script",
  "style",
  "div",
  "button",
  "audio",
  "video",
];

/**
 * Rebuilds a `<p>` element from sentence-split translation when combining is
 * enabled and no blacklisted child exists.
 * 결합이 활성화되고 금지된 자식이 없을 때 단락 분할 번역으로 `<p>`
 * 요소를 재구성함.
 *
 * @param ctx - DOM translation context. / DOM 번역 컨텍스트.
 * @param chunker - Super-chunk translator. / 슈퍼 청크 번역기.
 * @param node - Paragraph element to rebuild. / 재구성할 단락 요소.
 * @returns True when the paragraph was handled. / 단락을 처리했으면 true.
 */
async function combineParagraphTranslation(
  ctx: DomTranslateContext,
  chunker: ChunkTranslator,
  node: HTMLElement,
): Promise<boolean> {
  const children = Array.from(node.childNodes);
  const hasBlacklistChild = children.some((child) =>
    PARAGRAPH_BLACKLIST.includes(child.nodeName.toLowerCase()),
  );
  if (hasBlacklistChild) return false;
  if (node.getAttribute("translate") === "no") return false;

  const text = getNodetextToSentence(node);
  const sentences = text.split("\n");
  if (sentences.length > 1) {
    // Multiple sentences seperated by <br> tags
    // reconstruct the p tag
    node.innerHTML = "";
    for (const sentence of sentences) {
      const newNode = document.createElement("span");
      newNode.textContent = sentence;
      node.appendChild(newNode);
      await translateNodeText(ctx, chunker, newNode, true);
      node.appendChild(document.createElement("br"));
    }
  } else {
    // Single sentence
    node.innerHTML = sentences[0];
    await translateNodeText(ctx, chunker, node, true);
  }
  return true;
}

/**
 * Translates an element node: scripts and styles are skipped, paragraphs may
 * be combined, and children are walked recursively.
 * 요소 노드를 번역함: 스크립트와 스타일은 건너뛰고, 단락은 결합될
 * 수 있으며, 자식은 재귀적으로 순회함.
 *
 * @param ctx - DOM translation context. / DOM 번역 컨텍스트.
 * @param chunker - Super-chunk translator. / 슈퍼 청크 번역기.
 * @param node - Element node to translate. / 번역할 요소 노드.
 */
async function translateElementNode(
  ctx: DomTranslateContext,
  chunker: ChunkTranslator,
  node: Node,
): Promise<void> {
  //skip if it's a script or style tag
  const nodeName = node.nodeName.toLowerCase();
  if (nodeName === "script" || nodeName === "style") {
    return;
  }

  // combineTranslation feature
  if (
    ctx.combineTranslation &&
    nodeName === "p" &&
    node instanceof HTMLElement
  ) {
    if (await combineParagraphTranslation(ctx, chunker, node)) {
      return;
    }
  }

  if (node instanceof Element && node.getAttribute("translate") === "no") {
    return;
  }

  for (const child of Array.from(node.childNodes)) {
    await translateNode(ctx, child, node, chunker);
  }
}

/**
 * Translates a text node that sits directly under a translatable parent,
 * batching pending promises to limit concurrency.
 * 번역 가능한 부모 요소 directo에 있는 텍스트 노드를 번역하며, 병렬
 * 제어를 위해 대기 중 프로미스를 일괄 처리함.
 *
 * @param ctx - DOM translation context. / DOM 번역 컨텍스트.
 * @param chunker - Super-chunk translator. / 슈퍼 청크 번역기.
 * @param node - Text node to translate. / 번역할 텍스트 노드.
 * @param parent - Parent node of the text node. / 텍스트 노드의 부모 노드.
 */
async function translateRootTextNode(
  ctx: DomTranslateContext,
  chunker: ChunkTranslator,
  node: Node,
  parent: Node | undefined,
): Promise<void> {
  if (!node.textContent || !parent) return;

  const parentName = parent.nodeName.toLowerCase();
  if (parentName === "script" || parentName === "style") return;

  if (ctx.promises.length > 10) {
    await Promise.all(ctx.promises);
    ctx.promises = [];
  }
  if (ctx.superChunked) await translateNodeText(ctx, chunker, node);
  else ctx.promises.push(translateNodeText(ctx, chunker, node));
}

/**
 * Recursively translates all text nodes of the DOM tree.
 * DOM 트리의 모든 텍스트 노드를 재귀적으로 번역함.
 *
 * @param ctx - DOM translation context. / DOM 번역 컨텍스트.
 * @param node - Current node. / 현재 노드.
 * @param parent - Parent node, if any. / 부모 노드(있는 경우).
 * @param chunker - Super-chunk translator. / 슈퍼 청크 번역기.
 */
async function translateNode(
  ctx: DomTranslateContext,
  node: Node,
  parent: Node | undefined,
  chunker: ChunkTranslator,
): Promise<void> {
  if (node.nodeType === Node.TEXT_NODE) {
    // Translate the text content of the node
    await translateRootTextNode(ctx, chunker, node, parent);
    return;
  }
  if (node.nodeType === Node.ELEMENT_NODE) {
    // Translate child nodes
    await translateElementNode(ctx, chunker, node);
  }
}

/**
 * Walks the parsed DOM, translates every text node, and serializes the
 * result back to HTML with edittrans scripts applied.
 * 파싱된 DOM을 순회하여 모든 텍스트 노드를 번역하고, edittrans 스크립트를
 * 적용한 결과를 다시 HTML로 직렬화함.
 *
 * @param html - Source HTML. / 원본 HTML.
 * @param ctx - DOM translation context. / DOM 번역 컨텍스트.
 * @returns The translated HTML. / 번역된 HTML.
 */
async function translateHtmlDom(
  html: string,
  ctx: DomTranslateContext,
): Promise<string> {
  const dom = new DOMParser().parseFromString(html, "text/html");
  console.log(html);

  const chunker = createChunkTranslator(ctx.reverse, ctx.superChunked);

  // Start translation from the body element
  await translateNode(ctx, dom.body, undefined, chunker);

  await chunker.flush(true, 0);

  await Promise.all(ctx.promises);
  // Serialize the DOM back to HTML
  const serializer = new XMLSerializer();
  let translatedHTML = serializer.serializeToString(dom);
  // Remove the outer <html|body|head> tags
  translatedHTML = translatedHTML.replace(/<\/?(html|body|head)[^>]*>/g, "");

  // console.log(html)
  // console.log(translatedHTML)
  // Return the translated HTML, excluding the outer <body> tags if needed
  return await applyEdittransScripts(
    translatedHTML,
    ctx.charArg,
    ctx.alwaysExistChar,
    { chatID: ctx.chatID, chatTarget: ctx.chatTarget },
  );
}

function needSuperChunkedTranslate(translatorType: string) {
  return translatorType === "deeplX";
}

/**
 * Dispatches HTML translation to the configured engine.
 * HTML 번역을 설정된 엔진으로 전달함.
 *
 * @param ctx - Engine dispatch context. / 엔진 전달 컨텍스트.
 * @returns The translated HTML. / 번역된 HTML.
 */
async function translateHtmlByEngine(
  ctx: HtmlEngineContext,
): Promise<string> {
  if (ctx.translatorType === "llm") {
    return await translateHtmlWithLlm(ctx);
  }
  if (ctx.translatorType === "bergamot" && ctx.htmlTranslation) {
    return await translateHtmlWithBergamot(ctx);
  }

  const domCtx: DomTranslateContext = {
    ...ctx.target,
    reverse: ctx.reverse,
    combineTranslation: ctx.combineTranslation ?? false,
    superChunked: needSuperChunkedTranslate(ctx.translatorType),
    promises: [],
  };
  return await translateHtmlDom(ctx.html, domCtx);
}

/**
 * Translates the human-readable text of an HTML document with the configured
 * engine, preserving markup and applying character edittrans regex scripts.
 * 설정된 엔진으로 HTML 문서의 사람이 읽는 텍스트를 번역하며, 마크업을
 * 보존하고 캐릭터 edittrans 정규식 스크립트를 적용함.
 *
 * @param args - Positional arguments: html, reverse, charArg, chatID, regenerate, chatTarget. / 위치 인자: html, reverse, charArg, chatID, regenerate, chatTarget.
 * @returns The translated HTML. / 번역된 HTML.
 */
export const translateHTML: TranslateHTMLFn = async (...args) => {
  const html = args[0];
  if (!html) return html;

  const charArg = args[2] ?? "";
  const sql = await getSqlStorage();
  const translatorSettings = await sql.setting.getMany([
    "translatorType",
    "translator",
    "translatorInputLanguage",
    "playMessageOnTranslateEnd",
    "htmlTranslation",
    "combineTranslation",
  ]);
  const translatorType = translatorSettings.translatorType ?? "google";
  if (await shouldSkipWhileChatting(translatorType, html)) {
    return html;
  }

  const target: HtmlTranslationTarget = {
    charArg,
    alwaysExistChar: await resolveAlwaysExistChar(charArg, args[5]),
    chatID: args[3] ?? -1,
    chatTarget: args[5],
  };

  return await translateHtmlByEngine({
    html,
    reverse: args[1],
    translatorType,
    translator: translatorSettings.translator ?? "",
    translatorInputLanguage: translatorSettings.translatorInputLanguage,
    playMessageOnTranslateEnd: translatorSettings.playMessageOnTranslateEnd,
    htmlTranslation: translatorSettings.htmlTranslation,
    combineTranslation: translatorSettings.combineTranslation,
    regenerate: args[4] ?? false,
    target,
  });
};

/** Positional arguments accepted by `applyEdittransRegex`.
 * `applyEdittransRegex`가 받는 위치 인자. */
interface ApplyEdittransFn {
  (
    text: string,
    charArg: CharacterRuntimeFields | string,
    alwaysExistChar: TranslationCharacter,
    chatID?: number,
    chatTarget?: ChatExecutionTarget,
  ): Promise<string>;
}

/**
 * Applies the character's edittrans regex scripts to translated text.
 * 캐릭터의 edittrans 정규식 스크립트를 번역된 텍스트에 적용함.
 *
 * @param text - Translated text. / 번역된 텍스트.
 * @param charArg - Character argument; empty string skips processing. / 캐릭터 인자; 빈 문자열이면 처리를 건너뜀.
 * @param alwaysExistChar - Character used for module scripts. / 모듈 스크립트에 사용되는 캐릭터.
 * @param chatID - Chat ID used by the cbs action. / cbs 액션이 사용하는 채팅 ID.
 * @param chatTarget - Optional chat execution target. / 선택적 채팅 실행 대상.
 * @returns The transformed text. / 변환된 텍스트.
 */
export const applyEdittransRegex: ApplyEdittransFn = async (...args) => {
  return await applyEdittransScripts(args[0], args[1], args[2], {
    chatID: args[3] ?? -1,
    chatTarget: args[4],
  });
};