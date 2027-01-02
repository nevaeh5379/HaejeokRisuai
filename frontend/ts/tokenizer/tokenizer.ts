import { activeSelection } from "../storage/sql/activeSelection.svelte";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import type { Tiktoken } from "@dqbd/tiktoken";
import type { Tokenizer } from "@mlc-ai/web-tokenizers";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { groupChat, Message } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";

import type { MultiModal, OpenAIChat } from "@risuai/chat-core/types.ts";
import {
  calculateMultimodalTokenCost,
  collectChatTexts,
  countChatTokensDetailed,
  type ChatTokenAccountingOptions,
} from "@risuai/chat-core/tokenAccounting.ts";
import { SessionTokenCountCache } from "./sessionTokenCountCache.ts";
import { supportsInlayImage } from "../process/files/inlays";
import { risuChatParser } from "../parser/parser.svelte";
import { tokenizeGGUFModel } from "../process/models/local";
import { forageStorage } from "../core/globalApi.svelte";
import { onBoundaryError } from "@risuai/protocol/boundaries/error.ts";
import { z } from "zod";

const googleCountTokensSchema = z.strictObject({
  totalTokens: z.number().finite().optional(),
});
import { getModelInfo, LLMTokenizer, type LLMModel } from "../model/modellist";
import { pluginV2 } from "../plugins/plugins.svelte";
import { LRUMap } from "mnemonist";
import { isNodeServer } from "../core/platform";
import { NodeStorage } from "../storage/files/nodeStorage";
import type { TokenizerEncoding } from "../../../shared/protocol/compute.ts";
import { createTokenizerQueue } from "./tokenizerQueue.ts";
import {
  type TokenizeRoute,
  type WebTokenizerTarget,
  DEFAULT_TIKTOKEN_ROUTE,
  FALLBACK_TIKTOKEN_ROUTE,
  PLUGIN_TOKENIZER_ROUTE,
  nonTiktokenNamedRoutes,
  resolveModelTokenizerRoute,
  resolveNamedTokenizerRoute,
  webTokenizerSources,
} from "./tokenizerRoutes.ts";

const MAX_CACHE_SIZE = 128;

async function readActivePresetProjection<K extends keyof PresetFields>(
  sql: Awaited<ReturnType<typeof getSqlStorage>>,
  keys: readonly [K, ...K[]],
): Promise<(Pick<PresetFields, K> & { id: string }) | null> {
  const active = await sql.preset.active.get();
  const targetId =
    active?.id ?? (await sql.preset.list({ offset: 0, limit: 1 })).at(0)?.id ?? null;
  if (!targetId) return null;
  const fields = await sql.preset.read(targetId, ...keys);
  return { ...fields, id: targetId };
}

const encodeCache = new LRUMap<string, number[] | Uint32Array | Int32Array>(
  MAX_CACHE_SIZE,
);
const tokenCountCache = new LRUMap<string, number>(MAX_CACHE_SIZE * 4);

/** Identity of a cached tokenizer computation. */
interface TokenizerCacheKey {
  data: string;
  aiModel: string;
  customTokenizer: string;
  currentPluginProvider: string;
  googleClaudeTokenizing: boolean;
  modelInfo: LLMModel;
  pluginTokenizer: string;
}

/**
 * Builds the cache identity string from a tokenizer cache key.
 * 토크나이저 캐시 키에서 캐시 식별 문자열을 만듦.
 *
 * @param key - Cache key parts. 캐시 키 부분.
 * @returns Combined identity string. 결합된 식별 문자열.
 */
function getHash(key: TokenizerCacheKey): string {
  return `${key.data}::${key.aiModel}::${key.customTokenizer}::${key.currentPluginProvider}::${key.googleClaudeTokenizing ? "1" : "0"}::${key.modelInfo.tokenizer}::${key.pluginTokenizer}`;
}

export const tokenizerList = [
  ["tik", "Tiktoken (OpenAI)"],
  ["mistral", "Mistral"],
  ["novelai", "NovelAI"],
  ["claude", "Claude"],
  ["llama", "Llama"],
  ["llama3", "Llama3"],
  ["novellist", "Novellist"],
  ["gemma", "Gemma"],
  ["cohere", "Cohere"],
  ["deepseek", "DeepSeek"],
  ["deepseek-v4", "DeepSeek V4"],
  ["glm4", "GLM4"],
  ["glm5", "GLM5"],
] as const;

export async function encodeWithTokenizer(
  data: string,
  tokenizerType: string,
): Promise<number[] | Uint32Array | Int32Array> {
  return await tokenizeWithRoute(
    data,
    resolveNamedTokenizerRoute(tokenizerType, FALLBACK_TIKTOKEN_ROUTE),
  );
}

/**
 * Resolves the encoding used by a `custom` provider plugin tokenizer.
 * `custom` 프로바이더 플러그인 토크나이저가 사용하는 인코딩을 해석함.
 *
 * @param pluginTokenizer - Plugin tokenizer name. 플러그인 토크나이저 이름.
 * @returns Tiktoken encoding or `null` when unusable.
 * Tiktoken 인코딩이며, 사용할 수 없으면 `null`.
 */
function resolvePluginTokenizerEncoding(
  pluginTokenizer: string,
): TokenizerEncoding | null {
  if (pluginTokenizer === "custom") return null;
  if (pluginTokenizer === "cl100k_base") return "cl100k_base";
  if (pluginTokenizer === "o200k_base") return "o200k_base";
  return nonTiktokenNamedRoutes.has(pluginTokenizer) ? null : "o200k_base";
}

/**
 * Resolves the encoding declared by the selected model's tokenizer.
 * 선택된 모델의 토크나이저가 선언하는 인코딩을 해석함.
 *
 * @param modelInfo - Resolved model metadata. 해석된 모델 메타데이터.
 * @returns Tiktoken encoding or `null` when undeclared.
 * Tiktoken 인코딩이며, 선언되지 않았으면 `null`.
 */
function resolveModelTokenizerEncoding(
  modelInfo: LLMModel,
): TokenizerEncoding | null {
  if (modelInfo.tokenizer === LLMTokenizer.tiktokenO200Base) {
    return "o200k_base";
  }
  if (modelInfo.tokenizer === LLMTokenizer.tiktokenCl100kBase) {
    return "cl100k_base";
  }
  if (modelInfo.tokenizer === LLMTokenizer.Unknown) return "cl100k_base";
  return null;
}

/**
 * Resolves the server-side tiktoken encoding for the effective selection.
 * 유효한 선택에 대한 서버 측 tiktoken 인코딩을 해석함.
 *
 * @param modelInfo - Resolved model metadata. 해석된 모델 메타데이터.
 * @param pluginTokenizer - Plugin tokenizer name. 플러그인 토크나이저 이름.
 * @param aiModel - Selected model id. 선택된 모델 id.
 * @param customTokenizer - User tokenizer override. 사용자 토크나이저 재정의.
 * @returns Tiktoken encoding or `null` when server counting is impossible.
 * 서버 계산이 불가능하면 `null`.
 */
function resolveServerTiktokenEncoding(
  modelInfo: LLMModel,
  pluginTokenizer: string,
  aiModel: string,
  customTokenizer: string,
): TokenizerEncoding | null {
  if (aiModel === "openrouter" || aiModel === "reverse_proxy") {
    return nonTiktokenNamedRoutes.has(customTokenizer) ? null : "o200k_base";
  }

  if (aiModel === "custom" && pluginTokenizer) {
    return resolvePluginTokenizerEncoding(pluginTokenizer);
  }

  return resolveModelTokenizerEncoding(modelInfo);
}

export async function getServerTiktokenEncoding(): Promise<TokenizerEncoding | null> {
  const sql = await getSqlStorage();
  const [preset, customTokenizer] = await Promise.all([
    readActivePresetProjection(sql, ["aiModel", "currentPluginProvider"]),
    sql.setting.get("customTokenizer"),
  ]);
  const aiModel = preset?.aiModel ?? "";
  const currentPluginProvider = preset?.currentPluginProvider ?? "";
  const modelInfo = getModelInfo(aiModel);
  const pluginTokenizer = resolvePluginTokenizer(currentPluginProvider);
  return resolveServerTiktokenEncoding(
    modelInfo,
    pluginTokenizer,
    aiModel,
    customTokenizer ?? "",
  );
}

const pendingServerTokenBatches = new Map<
  TokenizerEncoding,
  {
    texts: string[];
    waiters: Array<{
      offset: number;
      length: number;
      resolve: (counts: number[]) => void;
      reject: (error: Error) => void;
    }>;
  }
>();

/**
 * Coalesces concurrent `/api/tokenize-count` requests for the same encoding
 * issued within the same microtask tick into a single HTTP batch request.
 * 동일 마이크로태스크 틱 안에서 같은 인코딩으로 들어온 `/api/tokenize-count`
 * 요청들을 단일 HTTP 배치 요청으로 병합함.
 *
 * @param storage - Active NodeStorage instance. 활성 NodeStorage 인스턴스.
 * @param texts - Texts to count. 토큰 수를 계산할 텍스트 배열.
 * @param encoding - Tiktoken encoding name. Tiktoken 인코딩 이름.
 * @returns Token count per text in matching order. 입력 순서에 대응하는 토큰 수 배열.
 */
function coalescedServerTokenizeCount(
  storage: NodeStorage,
  texts: string[],
  encoding: TokenizerEncoding,
): Promise<number[]> {
  return new Promise<number[]>((resolve, reject) => {
    let batch = pendingServerTokenBatches.get(encoding);
    if (!batch) {
      batch = { texts: [], waiters: [] };
      pendingServerTokenBatches.set(encoding, batch);
      queueMicrotask(() => {
        const current = pendingServerTokenBatches.get(encoding);
        if (!current) return;
        pendingServerTokenBatches.delete(encoding);
        void storage.tokenizeCountBatch(current.texts, encoding).then(
          (allCounts) => {
            for (const waiter of current.waiters) {
              waiter.resolve(
                allCounts.slice(waiter.offset, waiter.offset + waiter.length),
              );
            }
          },
          onBoundaryError((normalized) => {
            for (const waiter of current.waiters) {
              waiter.reject(normalized);
            }
          }),
        );
      });
    }
    const offset = batch.texts.length;
    batch.texts.push(...texts);
    batch.waiters.push({ offset, length: texts.length, resolve, reject });
  });
}

/** Settings and model context shared by token counting and encoding. */
interface TokenizerContext {
  aiModel: string;
  currentPluginProvider: string;
  customTokenizer: string;
  googleClaudeTokenizing: boolean;
  useTokenizerCaching: boolean;
  modelInfo: LLMModel;
  pluginTokenizer: string;
}

/**
 * Resolves the tokenizer name declared by the active provider plugin.
 * 활성 프로바이더 플러그인이 선언한 토크나이저 이름을 해석함.
 *
 * @param currentPluginProvider - Active plugin provider id.
 *   활성 플러그인 프로바이더 id.
 * @returns Plugin tokenizer name, or `"none"` when unset.
 *   설정되지 않았으면 `"none"`.
 */
function resolvePluginTokenizer(currentPluginProvider: string): string {
  return (
    pluginV2.providerOptions.get(currentPluginProvider)?.tokenizer ?? "none"
  );
}

/**
 * Reads the preset, settings, model, and plugin context used for token
 * accounting, optionally overriding the model used for cache identity.
 * 토큰 계산에 사용되는 프리셋, 설정, 모델, 플러그인 컨텍스트를 읽고,
 * 선택적으로 캐시 식별에 사용할 모델을 재정의함.
 *
 * @param modelOverride - Optional model id override. 선택적 모델 id 재정의.
 * @returns Resolved tokenizer context. 해석된 토크나이저 컨텍스트.
 */
async function readTokenizerContext(
  modelOverride?: string,
): Promise<TokenizerContext> {
  const sql = await getSqlStorage();
  const [preset, settings] = await Promise.all([
    readActivePresetProjection(sql, ["aiModel", "currentPluginProvider"]),
    sql.setting.getMany([
      "customTokenizer",
      "googleClaudeTokenizing",
      "useTokenizerCaching",
    ]),
  ]);
  const aiModel = preset?.aiModel ?? "";
  const currentPluginProvider = preset?.currentPluginProvider ?? "";
  return {
    aiModel,
    currentPluginProvider,
    customTokenizer: settings.customTokenizer ?? "",
    googleClaudeTokenizing: settings.googleClaudeTokenizing ?? false,
    useTokenizerCaching: settings.useTokenizerCaching ?? false,
    modelInfo: getModelInfo(modelOverride ?? aiModel),
    pluginTokenizer: resolvePluginTokenizer(currentPluginProvider),
  };
}

/**
 * Counts tokens for texts missing from the count cache, preferring the
 * server batch endpoint and falling back to local encoding.
 * 카운트 캐시에 없는 텍스트들의 토큰 수를 계산하며, 서버 배치 엔드포인트를
 * 우선 사용하고 로컬 인코딩으로 대체함.
 *
 * @param context - Tokenizer context. 토크나이저 컨텍스트.
 * @param missingTexts - Texts without cached counts. 캐시된 수치가 없는 텍스트.
 * @returns Token count per missing text. 누락된 텍스트별 토큰 수.
 */
async function countMissingTexts(
  context: TokenizerContext,
  missingTexts: string[],
): Promise<number[]> {
  const serverCounts = await tryServerTokenCount(context, missingTexts);
  if (serverCounts) return serverCounts;

  const counts = new Array<number>(missingTexts.length);
  for (let i = 0; i < missingTexts.length; i++) {
    counts[i] = (await encode(missingTexts[i])).length;
  }
  return counts;
}

/**
 * Attempts server-side batch tokenization; returns `null` when the server
 * route is unavailable or the request fails.
 * 서버 측 배치 토큰화를 시도하며, 서버 경로를 사용할 수 없거나 요청이
 * 실패하면 `null`을 반환함.
 *
 * @param context - Tokenizer context. 토크나이저 컨텍스트.
 * @param missingTexts - Texts to count. 계산할 텍스트.
 * @returns Server counts, or `null` when unavailable.
 * 서버 카운트이며, 사용할 수 없으면 `null`.
 */
async function tryServerTokenCount(
  context: TokenizerContext,
  missingTexts: string[],
): Promise<number[] | null> {
  const encoding = resolveServerTiktokenEncoding(
    context.modelInfo,
    context.pluginTokenizer,
    context.aiModel,
    context.customTokenizer,
  );
  if (
    !encoding ||
    !isNodeServer ||
    !(forageStorage.realStorage instanceof NodeStorage)
  ) {
    return null;
  }

  try {
    return await coalescedServerTokenizeCount(
      forageStorage.realStorage,
      missingTexts,
      encoding,
    );
  } catch (error) {
    console.warn(
      "Server tokenization failed; falling back to browser tokenizer",
      error,
    );
    return null;
  }
}

/**
 * Writes freshly computed counts into the result array and the optional
 * token count cache.
 * 새로 계산된 수치를 결과 배열과 선택적 토큰 수 캐시에 기록함.
 *
 * @param options - Results, texts, indexes, and counts to store.
 *   저장할 결과, 텍스트, 인덱스, 수치.
 */
function storeTokenCounts(options: {
  context: TokenizerContext;
  results: number[];
  texts: string[];
  missingIndexes: number[];
  counts: number[];
}): void {
  const { context, results, texts, missingIndexes, counts } = options;
  for (let i = 0; i < missingIndexes.length; i++) {
    const index = missingIndexes[i];
    results[index] = counts[i];
    if (context.useTokenizerCaching) {
      const key: TokenizerCacheKey = {
        ...context,
        data: texts[index],
      };
      tokenCountCache.set(getHash(key), counts[i]);
    }
  }
}

/**
 * Counts tokens for `texts` using a preloaded tokenizer context, checking the
 * global count cache when enabled and deduplicating repeated missing texts.
 * 미리 불러온 토크나이저 컨텍스트로 `texts`의 토큰 수를 계산하며, 활성화된
 * 경우 전역 카운트 캐시를 확인하고 중복된 누락 텍스트를 제거함.
 *
 * @param texts - Strings to count. 토큰 수를 계산할 문자열 목록.
 * @param context - Preloaded tokenizer context. 미리 불러온 토크나이저 컨텍스트.
 * @returns Token counts matching `texts`. `texts`에 대응하는 토큰 수 배열.
 */
async function countTokenTextsWithContext(
  texts: string[],
  context: TokenizerContext,
): Promise<number[]> {
  if (texts.length === 0) return [];
  const results = new Array<number>(texts.length);
  const missingTexts: string[] = [];
  const missingIndexes: number[] = [];

  for (let i = 0; i < texts.length; i++) {
    if (texts[i].length === 0) {
      results[i] = 0;
      continue;
    }
    const key: TokenizerCacheKey = { ...context, data: texts[i] };
    const cached = context.useTokenizerCaching
      ? tokenCountCache.get(getHash(key))
      : undefined;
    if (cached !== undefined) results[i] = cached;
    else {
      missingTexts.push(texts[i]);
      missingIndexes.push(i);
    }
  }

  if (missingTexts.length === 0) return results;

  const counts = await countMissingTexts(context, missingTexts);
  storeTokenCounts({ context, results, texts, missingIndexes, counts });
  return results;
}

export async function countTokenTexts(texts: string[]): Promise<number[]> {
  if (texts.length === 0) return [];
  const context = await readTokenizerContext();
  return countTokenTextsWithContext(texts, context);
}

/**
 * Tokenizes text with the effective model and existing tokenizer/cache configuration.
 *
 * 한국어: 적용 모델과 기존 토큰 계산기·캐시 설정으로 텍스트를 토큰화하는 함수.
 *
 * @param data - Text to tokenize. / 토큰화할 텍스트.
 * @param modelOverride - Optional model used for tokenizer selection and cache identity. / 계산기 선택·캐시 식별에 사용할 선택적 모델.
 * @returns Encoded token IDs in the tokenizer's native array format. / 토큰 계산기의 배열 형식으로 반환한 토큰 ID.
 * @remarks
 * The override lets illustration prompts use the submodel budget without changing the selected preset.
 * 한국어: 모델 변경값으로 선택된 프리셋을 바꾸지 않고 삽화 프롬프트의 보조 모델 한도를 계산.
 */
export async function encode(
  data: string,
  modelOverride?: string,
): Promise<number[] | Uint32Array | Int32Array> {
  const context = await readTokenizerContext(modelOverride);
  let cacheKey = "";
  if (context.useTokenizerCaching) {
    const key: TokenizerCacheKey = {
      ...context,
      data,
      aiModel: modelOverride ?? context.aiModel,
    };
    cacheKey = getHash(key);
    const cachedResult = encodeCache.get(cacheKey);
    if (cachedResult !== undefined) return cachedResult;
  }

  const result = await tokenizeWithRoute(data, resolveEncodeRoute(context));

  if (context.useTokenizerCaching) encodeCache.set(cacheKey, result);

  return result;
}

/**
 * Resolves the tokenize route for the effective openrouter/custom/model
 * selection, mirroring the historical fallback chain.
 * 유효한 openrouter/custom/모델 선택에 대해 토큰화 경로를 해석하며,
 * 과거 대체 체인을 미러링함.
 *
 * @param context - Tokenizer context. 토크나이저 컨텍스트.
 * @returns Resolved tokenize route. 해석된 토큰화 경로.
 */
function resolveEncodeRoute(context: TokenizerContext): TokenizeRoute {
  if (context.aiModel === "openrouter" || context.aiModel === "reverse_proxy") {
    return resolveNamedTokenizerRoute(
      context.customTokenizer,
      DEFAULT_TIKTOKEN_ROUTE,
    );
  }
  if (context.aiModel === "custom" && context.pluginTokenizer) {
    return context.pluginTokenizer === "custom"
      ? PLUGIN_TOKENIZER_ROUTE
      : resolveNamedTokenizerRoute(
          context.pluginTokenizer,
          DEFAULT_TIKTOKEN_ROUTE,
        );
  }
  return resolveModelTokenizerRoute(
    context.modelInfo.tokenizer,
    context.googleClaudeTokenizing,
  );
}

let tikParser: Tiktoken | null = null;
let tokenizersTokenizer: Tokenizer | null = null;
let tokenizersTarget: WebTokenizerTarget | null = null;
let lastTikModel = "cl100k_base";
const queueTiktoken = createTokenizerQueue();
const queueWebTokenizer = createTokenizerQueue();

const googleCloudTokenizedCache = new LRUMap<string, number>(128);

async function tokenizeGoogleCloud(text: string) {
  const sql = await getSqlStorage();
  const [preset, google] = await Promise.all([
    readActivePresetProjection(sql, ["aiModel"]),
    sql.setting.get("google"),
  ]);
  const model = getModelInfo(preset?.aiModel ?? "");
  const cacheKey = text + model.internalID;

  const cachedCount = googleCloudTokenizedCache.get(cacheKey);
  if (cachedCount !== undefined) return new Uint32Array(cachedCount);

  let res: Response;
  try {
    res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model.internalID}:countTokens?key=${google?.accessToken}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text: text,
                },
              ],
            },
          ],
        }),
      },
    );
  } catch (error) {
    console.warn(
      "[Tokenizer] Google Cloud countTokens fetch failed; falling back to local gemma tokenizer:",
      error,
    );
    return await tokenizeWebTokenizers(text, "gemma");
  }

  if (res.status !== 200) return await tokenizeWebTokenizers(text, "gemma");

  let count: number;
  try {
    const parsedCount = googleCountTokensSchema.safeParse(await res.json());
    count = parsedCount.success ? (parsedCount.data.totalTokens ?? 0) : 0;
  } catch {
    count = 0;
  }
  googleCloudTokenizedCache.set(cacheKey, count);

  return new Uint32Array(count);
}

/**
 * Tokenizes text through the custom provider plugin tokenizer function.
 * 사용자 정의 프로바이더 플러그인 토크나이저 함수로 텍스트를 토큰화함.
 *
 * @param data - Text to tokenize. 토큰화할 텍스트.
 * @returns Encoded tokens, or `[0]` when no plugin function exists.
 * 인코딩된 토큰이며, 플러그인 함수가 없으면 `[0]`.
 */
async function tokenizeWithPluginRoute(
  data: string,
): Promise<number[] | Uint32Array | Int32Array> {
  const sql = await getSqlStorage();
  const preset = await readActivePresetProjection(sql, [
    "currentPluginProvider",
  ]);
  const provider = preset?.currentPluginProvider ?? "";
  return (
    (await pluginV2.providerOptions
      .get(provider)
      ?.tokenizerFunc?.(data)) ?? [0]
  );
}

async function tokenizeWithRoute(
  data: string,
  route: TokenizeRoute,
): Promise<number[] | Uint32Array | Int32Array> {
  switch (route.kind) {
    case "web":
      return await tokenizeWebTokenizers(data, route.target);
    case "tiktoken":
      return await tikJS(data, route.encoding);
    case "gguf":
      return await tokenizeGGUFModel(data);
    case "googleCloud":
      return await tokenizeGoogleCloud(data);
    case "plugin":
      return await tokenizeWithPluginRoute(data);
  }
}

async function tikJS(text: string, model = "cl100k_base") {
  return queueTiktoken(async () => {
    if (!tikParser || lastTikModel !== model) {
      tikParser?.free();
      tikParser = null;
      if (model === "cl100k_base") {
        const { Tiktoken } = await import("@dqbd/tiktoken");
        const cl100k_base =
          await import("@dqbd/tiktoken/encoders/cl100k_base.json");
        lastTikModel = model;

        tikParser = new Tiktoken(
          cl100k_base.bpe_ranks,
          cl100k_base.special_tokens,
          cl100k_base.pat_str,
        );
      }
      if (model === "o200k_base") {
        const { Tiktoken } = await import("@dqbd/tiktoken");
        const o200k_base = await import("src/etc/o200k_base.json");
        lastTikModel = model;
        tikParser = new Tiktoken(
          o200k_base.bpe_ranks,
          o200k_base.special_tokens,
          o200k_base.pat_str,
        );
      }
    }
    if (!tikParser) {
      throw new Error(`Unsupported tokenizer model: ${model}`);
    }
    return tikParser.encode(text);
  });
}

async function tokenizeWebTokenizers(text: string, target: WebTokenizerTarget) {
  return queueWebTokenizer(async () => {
    if (target !== tokenizersTarget || !tokenizersTokenizer) {
      const webTokenizer = await import("@mlc-ai/web-tokenizers");
      const source = webTokenizerSources[target];
      const buffer = await (await fetch(source.path)).arrayBuffer();
      const nextTokenizer =
        source.loader === "json"
          ? await webTokenizer.Tokenizer.fromJSON(buffer)
          : await webTokenizer.Tokenizer.fromSentencePiece(buffer);
      tokenizersTokenizer?.dispose();
      tokenizersTokenizer = nextTokenizer;
      tokenizersTarget = target;
    }
    return tokenizersTokenizer.encode(text);
  });
}

export async function tokenizerChar(char: character) {
  const encoded = await encode(
    char.name + "\n" + char.firstMessage + "\n" + char.desc,
  );
  return encoded.length;
}

export async function tokenize(data: string) {
  const encoded = await encode(data);
  return encoded.length;
}

export async function tokenizeAccurate(data: string, consistantChar?: boolean) {
  const parsed = risuChatParser(data.replace("{{slot}}", ""), {
    tokenizeAccurate: true,
    consistantChar: consistantChar,
  });
  const encoded = await encode(parsed);
  return encoded.length;
}

/** Shared vision/inlay accounting settings memoized per ChatTokenizer turn. */
interface CachedAccountingBase {
  readonly supportsInlayImage: boolean;
  readonly visionQuality: string;
}

export class ChatTokenizer {
  private chatAdditionalTokens: number;
  private useName: "name" | "noName";
  private readonly sessionTextCache = new SessionTokenCountCache();
  private accountingBasePromise: Promise<CachedAccountingBase> | null = null;
  private tokenizerContextPromise: Promise<TokenizerContext> | null = null;

  constructor(chatAdditionalTokens: number, useName: "name" | "noName") {
    this.chatAdditionalTokens = chatAdditionalTokens;
    this.useName = useName;
  }

  /**
   * Reads vision and inlay accounting settings from SQL storage.
   * SQL 저장소에서 비전 및 인레이 토큰 계산 설정을 읽어옴.
   *
   * @returns Current inlay image support flag and vision quality.
   * 현재 인레이 이미지 지원 여부와 비전 품질 설정.
   */
  private async readAccountingBase(): Promise<CachedAccountingBase> {
    const sql = await getSqlStorage();
    const [visionQuality, inlaySupported] = await Promise.all([
      sql.setting.get("gptVisionQuality"),
      supportsInlayImage(),
    ]);
    return {
      supportsInlayImage: inlaySupported,
      visionQuality: visionQuality ?? "",
    };
  }

  /**
   * Loads and memoizes vision and inlay accounting settings for this tokenizer
   * instance, clearing the memoized promise if loading fails so retries can
   * recover.
   * 이 토크나이저 인스턴스 동안 비전 및 인레이 토큰 계산 설정을 불러와
   * 메모이제이션하며, 로딩이 실패하면 재시도가 복구될 수 있도록 메모이제이션된
   * 프로미스를 초기화함.
   *
   * @returns Memoized inlay image support flag and vision quality.
   * 메모이제이션된 인레이 이미지 지원 여부와 비전 품질 설정.
   */
  private loadAccountingBase(): Promise<CachedAccountingBase> {
    if (!this.accountingBasePromise) {
      const pending = this.readAccountingBase().then(
        (value) => value,
        (error: unknown) => {
          if (this.accountingBasePromise === pending) {
            this.accountingBasePromise = null;
          }
          throw error;
        },
      );
      this.accountingBasePromise = pending;
    }
    return this.accountingBasePromise;
  }

  /**
   * Loads and memoizes tokenizer context settings for this tokenizer instance,
   * clearing the memoized promise on rejection so transient errors do not
   * poison later calls.
   * 이 토크나이저 인스턴스 동안 토크나이저 컨텍스트 설정을 불러와
   * 메모이제이션하며, 실패 시 이후 호출이 오염되지 않도록 프로미스를 초기화함.
   *
   * @returns Memoized tokenizer context. 메모이제이션된 토크나이저 컨텍스트.
   */
  private loadTokenizerContext(): Promise<TokenizerContext> {
    if (!this.tokenizerContextPromise) {
      const pending = readTokenizerContext().then(
        (value) => value,
        (error: unknown) => {
          if (this.tokenizerContextPromise === pending) {
            this.tokenizerContextPromise = null;
          }
          throw error;
        },
      );
      this.tokenizerContextPromise = pending;
    }
    return this.tokenizerContextPromise;
  }

  /**
   * Counts token lengths for `texts` using this instance's session cache and
   * memoized tokenizer context.
   * 이 인스턴스의 세션 캐시와 메모이제이션된 토크나이저 컨텍스트를 사용해
   * `texts`의 토큰 길이를 계산함.
   *
   * @param texts - Strings to count. 토큰 수를 계산할 문자열 목록.
   * @returns Token counts matching `texts`. `texts`와 대응하는 토큰 수 배열.
   */
  private countSessionTexts(texts: string[]): Promise<number[]> {
    return this.sessionTextCache.countTexts(texts, async (uniqueMissing) => {
      const context = await this.loadTokenizerContext();
      return countTokenTextsWithContext(uniqueMissing, context);
    });
  }

  async getTokenAccountingOptions(
    countThoughts = false,
  ): Promise<ChatTokenAccountingOptions> {
    const base = await this.loadAccountingBase();
    return {
      chatAdditionalTokens: this.chatAdditionalTokens,
      useName: this.useName === "name",
      countThoughts,
      supportsInlayImage: base.supportsInlayImage,
      visionQuality: base.visionQuality,
    };
  }

  /**
   * Reports whether this tokenizer already has session-cached counts that
   * overlap with `chats`, indicating local planning can reuse cached counts
   * instead of uploading the full prompt to `/api/chat-executor/plan`.
   * 이 토크나이저가 `chats`와 겹치는 세션 캐시 토큰 수를 이미 보유하는지
   * 반환하여, 전체 프롬프트를 `/api/chat-executor/plan`으로 다시 올리지 않고
   * 로컬 계획에서 캐시를 재사용할 수 있는지 판단함.
   *
   * @param chats - Formatted chat messages to inspect. 검사할 포맷된 채팅 메시지 목록.
   * @param args - Optional thought-counting flag. 선택적 사고 태그 포함 여부.
   * @returns True when cached counts overlap with `chats`. 캐시된 수치가 겹치면 true.
   */
  async hasCachedChatTokenCounts(
    chats: readonly OpenAIChat[],
    args: { countThoughts?: boolean } = {},
  ): Promise<boolean> {
    if (chats.length === 0) return true;
    const options = await this.getTokenAccountingOptions(args.countThoughts);
    const texts = collectChatTexts(chats, options);
    return this.sessionTextCache.hasCachedOverlap(texts);
  }

  async tokenizeChat(data: OpenAIChat, args: { countThoughts?: boolean } = {}) {
    return (await this.tokenizeChatsDetailed([data], args))[0];
  }

  async tokenizeChatsDetailed(
    data: OpenAIChat[],
    args: { countThoughts?: boolean } = {},
  ): Promise<number[]> {
    if (data.length === 0) return [];
    return countChatTokensDetailed(
      data,
      (texts) => this.countSessionTexts(texts),
      await this.getTokenAccountingOptions(args.countThoughts),
    );
  }

  async tokenizeChats(
    data: OpenAIChat[],
    args: { countThoughts?: boolean } = {},
  ) {
    if (data.length === 0) return 0;
    const counts = await this.tokenizeChatsDetailed(data, args);
    let total = 0;
    for (let i = 0; i < counts.length; i++) total += counts[i];

    return total;
  }

  async tokenizeMultiModal(data: MultiModal) {
    return calculateMultimodalTokenCost(
      data,
      await this.getTokenAccountingOptions(false),
    );
  }
}

export async function tokenizeNum(data: string) {
  const encoded = await encode(data);
  return encoded;
}

type StrongBanBias = { [key: number]: number };

/**
 * Parses a cached strong-ban bias payload, rejecting anything that is not a
 * flat object of finite numbers.
 * 캐시된 strong-ban 바이어스 페이로드를 구문 분석하며, 유한수가 아닌
 * 평탄 객체가 아닌 값은 거부함.
 *
 * @param raw - Cached JSON text. 캐시된 JSON 텍스트.
 * @returns Parsed bias, or `null` when invalid.
 * 구문 분석된 바이어스이며, 잘못되면 `null`.
 */
const strongBanCacheSchema = z.record(z.string(), z.number().finite());

function parseStrongBanCache(raw: string): StrongBanBias | null {
  const validated = strongBanCacheSchema.safeParse(JSON.parse(raw));
  if (!validated.success) return null;
  const bias: StrongBanBias = {};
  for (const [key, value] of Object.entries(validated.data)) {
    bias[Number(key)] = value;
  }
  return bias;
}

/**
 * Collects the first token of every banned character that tokenizes to a
 * non-empty sequence, which must never be banned.
 * 비어 있지 않은 시퀀스로 토큰화되는 모든 금지 문자의 첫 토큰을 수집하며,
 * 이는 절대 금지되어서는 안 됨.
 *
 * @param banChars - Characters to inspect. 조사할 문자.
 * @returns Unbanned first tokens. 금지 해제될 첫 토큰.
 */
async function collectUnbanChars(banChars: string): Promise<Set<number>> {
  const unbanChars = new Set<number>();
  for (let i = 0; i < banChars.length; i++) {
    const encoded = await tokenizeNum(banChars[i]);
    if (encoded.length > 0) unbanChars.add(encoded[0]);
  }
  return unbanChars;
}

/**
 * Builds the case/trim variants of the input text used for ban probing.
 * 금지 조사에 사용되는 입력 텍스트의 대소문자/공백 제거 변형을 만듦.
 *
 * @param data - Input text. 입력 텍스트.
 * @returns Alternative text variants. 대체 텍스트 변형.
 */
function buildCharAlternatives(data: string): string[] {
  return [
    data,
    data.trim(),
    data.toLocaleUpperCase(),
    data.toLocaleLowerCase(),
    data[0].toLocaleUpperCase() + data.slice(1),
    data[0].toLocaleLowerCase() + data.slice(1),
  ];
}

/**
 * Bans one character and its prefix/suffix variants unless its first token
 * is unbanned.
 * 첫 토큰이 금지 해제되지 않은 한, 한 문자와 그 접두사/접미사 변형을
 * 금지함.
 *
 * @param char - Character to ban. 금지할 문자.
 * @param charAlt - Alternative text variants. 대체 텍스트 변형.
 * @param unbanChars - Tokens that must stay unbanned. 금지 해제 유지될 토큰.
 * @param bias - Bias table being mutated. 변경 중인 바이어스 표.
 */
async function banCharWithAlternatives(
  char: string,
  charAlt: string[],
  unbanChars: Set<number>,
  bias: StrongBanBias,
): Promise<void> {
  const encoded = await tokenizeNum(char);
  if (encoded.length > 0 && !unbanChars.has(encoded[0])) {
    bias[encoded[0]] = -100;
  }

  for (let j = 0; j < charAlt.length; j++) {
    const alt = charAlt[j];
    const encoded1 = await tokenizeNum(alt + char);
    if (encoded1.length > 0 && !unbanChars.has(encoded1[0])) {
      bias[encoded1[0]] = -100;
    }

    const encoded2 = await tokenizeNum(char + alt);
    if (encoded2.length > 0 && !unbanChars.has(encoded2[0])) {
      bias[encoded2[0]] = -100;
    }
  }
}

export async function strongBan(data: string, bias: StrongBanBias) {
  const cached = localStorage.getItem("strongBan_" + data);
  if (cached) {
    const parsed = parseStrongBanCache(cached);
    if (parsed) return parsed;
  }

  const banChars = " !\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~“”‘’«»「」…–―※";
  const unbanChars = await collectUnbanChars(banChars);
  const charAlt = buildCharAlternatives(data);

  for (let i = 0; i < banChars.length; i++) {
    await banCharWithAlternatives(banChars[i], charAlt, unbanChars, bias);
  }
  localStorage.setItem("strongBan_" + data, JSON.stringify(bias));
  return bias;
}

/** Minimal character surface needed for token counting. */
type TokenCharSource = Pick<
  CharacterFields,
  "type" | "name" | "desc" | "personality" | "scenario" | "globalLore"
> | character | groupChat;

type CharTextSource = Exclude<TokenCharSource, groupChat>;

/**
 * Resolves the active character, falling back to the selected character id
 * from SQL storage.
 * 활성 캐릭터를 해석하며, 필요 시 SQL 저장소에서 선택된 캐릭터 id로
 * 대체함.
 *
 * @param char - Caller-supplied character. 호출자가 제공한 캐릭터.
 * @returns Active character, or `null`/`undefined` when unavailable.
 * 활성 캐릭터이며, 사용할 수 없으면 `null`/`undefined`.
 */
async function resolveActiveChar(
  char?: CharacterFields | character | groupChat | null,
): Promise<TokenCharSource | null | undefined> {
  if (char) return char;
  const chaId = activeSelection.chaId;
  if (!chaId) return null;
  const sql = await getSqlStorage();
  return await sql.character.read(
    chaId,
    "type",
    "name",
    "desc",
    "personality",
    "scenario",
    "globalLore",
  );
}

/**
 * Strips empty lines and `@@` lorebook directives from one lore entry.
 * 하나의 로어북 항목에서 빈 줄과 `@@` 로어북 지침을 제거함.
 *
 * @param content - 원시 로어북 콘텐츠.
 * @returns Stripped text. 제거된 텍스트.
 */
function stripLoreContent(content: string): string {
  let stripped = "";
  const lines = content.split("\n");
  for (let j = 0; j < lines.length; j++) {
    const line = lines[j];
    if (line.length > 0 && !line.startsWith("@@")) {
      stripped += (stripped.length > 0 ? "\n" : "") + line;
    }
  }
  return stripped;
}

/**
 * Builds normalized dynamic texts from the character's global lorebook.
 * 캐릭터의 전역 로어북에서 정규화된 동적 텍스트를 만듦.
 *
 * @param active - Active character data. 활성 캐릭터 데이터.
 * @param normalize - Char-name substitution function. 캐릭터 이름 치환 함수.
 * @returns 정규화된 로어북 텍스트.
 */
function buildDynamicTexts(
  active: CharTextSource,
  normalize: (data: string) => string,
): string[] {
  const dynamicTexts: string[] = [];
  for (let i = 0; i < active.globalLore.length; i++) {
    const content = active.globalLore[i].content;
    if (!content) continue;
    dynamicTexts.push(normalize(stripLoreContent(content)));
  }
  return dynamicTexts;
}

/** Texts to count plus the persistent/dynamic split point. */
interface CharTokenTexts {
  all: string[];
  persistentCount: number;
}

/**
 * Collects persistent and dynamic token-counting texts for a character.
 * 캐릭터의 지속적/동적 토큰 계산 텍스트를 수집함.
 *
 * @param active - Active character data. 활성 캐릭터 데이터.
 * @returns Texts and the persistent/dynamic split. 텍스트와 지속/동적 경계.
 */
function collectCharTexts(active: CharTextSource): CharTokenTexts {
  const charName = active.name;
  const normalize = (data: string) =>
    data.replace(/{{char}}/g, charName).replace(/<char>/g, charName);

  const persistentTexts: string[] = [
    normalize(active.desc),
    normalize(active.personality),
    normalize(active.scenario),
  ];
  const dynamicTexts = buildDynamicTexts(active, normalize);

  return {
    all: [...persistentTexts, ...dynamicTexts],
    persistentCount: persistentTexts.length,
  };
}

/**
 * Sums token counts in the half-open range `[from, to)`.
 * 반열린 구간 `[from, to)`의 토큰 수를 합산함.
 *
 * @param counts - Count array. 수치 배열.
 * @param from - Range start (inclusive). 구간 시작(포함).
 * @param to - Range end (exclusive). 구간 끝(불포함).
 * @returns Summed counts. 합산된 수치.
 */
function sumCounts(counts: number[], from: number, to: number): number {
  let total = 0;
  for (let i = from; i < to; i++) total += counts[i] ?? 0;
  return total;
}

export async function getCharToken(
  char?: CharacterFields | character | groupChat | null,
) {
  const activeChar = await resolveActiveChar(char);
  if (!activeChar || activeChar.type === "group") {
    return { persistant: 0, dynamic: 0 };
  }

  const texts = collectCharTexts(activeChar);
  const counts = await countTokenTexts(texts.all);

  return {
    persistant: sumCounts(counts, 0, texts.persistentCount),
    dynamic: sumCounts(counts, texts.persistentCount, counts.length),
  };
}

export async function getChatToken(chat: { message: readonly Message[] }) {
  const chatTokenizer = new ChatTokenizer(0, "name");
  const chatf: OpenAIChat[] = chat.message.map((message): OpenAIChat => ({
    role: message.role === "user" ? "user" : "assistant",
    content: message.data,
  }));
  return await chatTokenizer.tokenizeChats(chatf);
}