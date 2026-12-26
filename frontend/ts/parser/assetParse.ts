import { distance as levenshteinDistance } from "fastest-levenshtein";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { CharacterParseFields } from "../character/characterParseFields";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { ParserSettingsView } from "./parserState.svelte";
import {
  isLiveObjectUrl,
  trackObjectUrl,
  untrackObjectUrl,
} from "../core/globalApi.svelte";
import { getUserIcon, pickHashRand, replaceAsync } from "../util/util";
import { getInlayAssetBlob } from "../process/files/inlays";
import { getModuleAssets } from "../process/modules/modules";
import { getMimeType } from "../media/mimeType";
import {
  currentAssetCaches,
  getFileSrcCached,
  hasAssetCaches,
  resetAssetsCache,
  type AssetPathEntry,
  type AssetPaths,
} from "./parserState.svelte";

export const assetRegex =
  /{{(raw|path|img|image|video|audio|bgm|bg|emotion|asset|video-img|source)::(.+?)}}/gms;

const imageCBS = ["img", "image", "emotion", "asset", "bg", "raw", "path"];
const videoExtensions = ["mp4", "webm", "avi", "m4p", "m4v"];

type AdditionalAssetOptions = {
  char: CharacterParseFields | character | CharacterFields;
  mode: "normal" | "back";
  chatId: number;
  settings: ParserSettingsView;
};

type AssetTokenState = {
  needsSourceAccess: boolean;
  cx: number | null;
};

type AssetTokenContext = {
  caches: { assets: AssetPaths; emos: AssetPaths };
  char: CharacterParseFields | character | CharacterFields;
  mode: "normal" | "back";
  chatId: number;
  settings: ParserSettingsView;
  state: AssetTokenState;
  assetWidthString: string;
};

/**
 * Renders the `<img>` tag for an emotion asset token.
 * 감정 에셋 토큰에 대한 `<img>` 태그를 렌더링함.
 *
 * @param ctx - Token context. 토큰 컨텍스트.
 * @param name - Lowercased asset name. 소문자 변환된 에셋 이름.
 * @returns Image tag or empty string. 이미지 태그 또는 빈 문자열.
 */
async function renderEmotionAsset(
  ctx: AssetTokenContext,
  name: string,
): Promise<string> {
  const entry = ctx.caches.emos[name];
  const srcPath = entry?.srcPaths[0];
  const path = srcPath ? await getFileSrcCached(srcPath) : null;
  if (!path) return "";

  return `<img src="${path}" alt="${path}" loading="lazy" decoding="async" style="${ctx.assetWidthString} "/>`;
}

/**
 * Handles `source` tokens, marking that character/user sources are needed.
 * `source` 토큰을 처리하며 캐릭터/유저 소스가 필요하다고 표시함.
 *
 * @param ctx - Token context. 토큰 컨텍스트.
 * @param name - Lowercased asset name. 소문자 변환된 에셋 이름.
 * @returns Source token, or `null` to fall through to asset lookup. 소스 토큰이며, 에셋 조회로 넘어가려면 `null`.
 */
function renderSourceToken(ctx: AssetTokenContext, name: string): string | null {
  ctx.state.needsSourceAccess = true;
  if (name === "char") return "\uE9b4CHAR\uE9b4";
  if (name === "user") return "\uE9b4USER\uE9b4";
  return null;
}

/**
 * Finds the asset entry, falling back to the closest legacy match.
 * 에셋 항목을 찾고, 없으면 가장 가까운 레거시 매칭으로 대체함.
 *
 * @param ctx - Token context. 토큰 컨텍스트.
 * @param name - Lowercased asset name. 소문자 변환된 에셋 이름.
 * @returns Matched entry or `null`. 매칭된 항목 또는 `null`.
 */
function resolveAssetMatch(
  ctx: AssetTokenContext,
  name: string,
): AssetPathEntry | null {
  const direct = ctx.caches.assets[name] ?? null;
  if (direct) return direct;

  if (ctx.settings.legacyMediaFindings) return null;

  return getClosestMatch(
    ctx.char,
    name,
    ctx.caches.assets,
    ctx.settings.assetMaxDifference,
  );
}

/**
 * Picks the variant source path, hashing chat id for stable selection.
 * 변형 소스 경로를 선택하며 채팅 ID를 해싱해 안정적으로 고름.
 *
 * @param ctx - Token context. 토큰 컨텍스트.
 * @param match - Matched asset entry. 매칭된 에셋 항목.
 * @returns Chosen source path. 선택된 소스 경로.
 */
function pickVariantPath(ctx: AssetTokenContext, match: AssetPathEntry): string {
  if (match.srcPaths.length <= 1) return match.srcPaths[0];

  if (ctx.state.cx === null) {
    ctx.state.cx = pickHashRand(
      ctx.chatId,
      (ctx.char.chaId || "global") + ctx.chatId,
    );
  }
  const selIndex = Math.floor(ctx.state.cx * match.srcPaths.length);
  return match.srcPaths[selIndex];
}

/**
 * Renders the tag for the `asset` token based on its extension.
 * `asset` 토큰의 확장자에 따라 태그를 렌더링함.
 *
 * @param ctx - Token context. 토큰 컨텍스트.
 * @param resolved - Resolved source details. 해결된 소스 정보.
 * @returns Tag HTML. 태그 HTML.
 */
function renderAssetExtensionTag(
  ctx: AssetTokenContext,
  resolved: { p: string; pSrc: string; ext?: string },
): string {
  const { p, pSrc, ext } = resolved;
  if (ext && videoExtensions.includes(ext)) {
    return `<video autoplay muted loop><source src="${p}" type="${getMimeType(pSrc)}"></video>\n`;
  }

  return `<img src="${p}" alt="${p}" loading="lazy" decoding="async" style="${ctx.assetWidthString} "/>\n`;
}

/**
 * Renders the background overlay tag for the `bg` token.
 * `bg` 토큰의 배경 오버레이 태그를 렌더링함.
 *
 * @param ctx - Token context. 토큰 컨텍스트.
 * @param resolved - Resolved source details. 해결된 소스 정보.
 * @returns Tag HTML or empty string. 태그 HTML 또는 빈 문자열.
 */
function renderBackgroundTag(
  ctx: AssetTokenContext,
  resolved: { p: string },
): string {
  if (ctx.mode !== "back") return "";
  return `<div style="width:100%;height:100%;background: linear-gradient(rgba(0, 0, 0, 0.8), rgba(0, 0, 0, 0.8)),url(${resolved.p}); background-size: cover;"></div>`;
}

/**
 * Renders the tag for media-like asset tokens.
 * 미디어성 에셋 토큰의 태그를 렌더링함.
 *
 * @param ctx - Token context. 토큰 컨텍스트.
 * @param type - Asset token type. 에셋 토큰 유형.
 * @param resolved - Resolved source details. 해결된 소스 정보.
 * @returns Tag HTML. 태그 HTML.
 */
function renderMediaAssetTag(
  ctx: AssetTokenContext,
  type: string,
  resolved: { p: string; pSrc: string },
): string {
  const { p, pSrc } = resolved;
  switch (type) {
    case "raw":
    case "path":
      return p;
    case "img":
      return `<img src="${p}" alt="${p}" loading="lazy" decoding="async" style="${ctx.assetWidthString} "/>`;
    case "image":
      return `<div class="risu-inlay-image"><img src="${p}" alt="${p}" loading="lazy" decoding="async" style="${ctx.assetWidthString}"/></div>\n`;
    case "video":
      return `<video controls autoplay loop><source src="${p}" type="${getMimeType(pSrc)}"></video>\n`;
    case "video-img":
      return `<video autoplay muted loop><source src="${p}" type="${getMimeType(pSrc)}"></video>\n`;
    case "audio":
      return `<audio controls autoplay loop><source src="${p}" type="${getMimeType(pSrc)}"></audio>\n`;
    case "bgm":
      return `<div risu-ctrl="bgm___auto___${p}" style="display:none;"></div>\n`;
    default:
      return "";
  }
}

/**
 * Renders the HTML tag for a resolved asset source.
 * 해결된 에셋 소스에 대한 HTML 태그를 렌더링함.
 *
 * @param ctx - Token context. 토큰 컨텍스트.
 * @param type - Asset token type. 에셋 토큰 유형.
 * @param resolved - Resolved source details. 해결된 소스 정보.
 * @returns Tag HTML or empty string. 태그 HTML 또는 빈 문자열.
 */
function renderAssetTag(
  ctx: AssetTokenContext,
  type: string,
  resolved: { p: string; pSrc: string; ext?: string },
): string {
  if (type === "asset") return renderAssetExtensionTag(ctx, resolved);
  if (type === "bg") return renderBackgroundTag(ctx, resolved);
  return renderMediaAssetTag(ctx, type, resolved);
}

/**
 * Resolves one `{{type::name}}` asset token to its replacement HTML.
 * 하나의 `{{type::name}}` 에셋 토큰을 치환 HTML로 해결함.
 *
 * @param ctx - Token context. 토큰 컨텍스트.
 * @param type - Asset token type. 에셋 토큰 유형.
 * @param name - Raw asset name. 원본 에셋 이름.
 * @returns Replacement HTML. 치환 HTML.
 */
async function resolveAssetToken(
  ctx: AssetTokenContext,
  type: string,
  name: string,
): Promise<string> {
  const lowered = name.toLocaleLowerCase();

  // Skip image-related assets when hideAllImages is enabled
  // raw and path are also included as they're used in CSS background-image
  if (ctx.settings.hideAllImages && imageCBS.includes(type)) {
    return "";
  } // Hide the image asset

  if (type === "emotion") return renderEmotionAsset(ctx, lowered);

  if (type === "source") {
    const sourceToken = renderSourceToken(ctx, lowered);
    if (sourceToken !== null) return sourceToken;
  }

  const match = resolveAssetMatch(ctx, lowered);
  if (!match) return "";

  const pSrc = pickVariantPath(ctx, match);
  const p = await getFileSrcCached(pSrc);
  return renderAssetTag(ctx, type, { p, pSrc, ext: match.ext });
}

/**
 * Replaces the CHAR/USER source tokens with resolved image sources.
 * CHAR/USER 소스 토큰을 해결된 이미지 소스로 치환함.
 *
 * @param data - Text with source tokens. 소스 토큰이 들어간 텍스트.
 * @param char - Character providing the CHAR source. CHAR 소스를 제공하는 캐릭터.
 * @returns Text with resolved sources. 해결된 소스가 들어간 텍스트.
 */
async function replaceSourceTokens(
  data: string,
  char: CharacterParseFields | character | CharacterFields,
): Promise<string> {
  const charImage = "image" in char ? char.image : undefined;
  let result = data.replace(
    /\uE9b4CHAR\uE9b4/g,
    charImage ? await getFileSrcCached(charImage) : "",
  );

  const userIcon = await getUserIcon();
  result = result.replace(
    /\uE9b4USER\uE9b4/g,
    userIcon ? await getFileSrcCached(userIcon) : "",
  );
  return result;
}

/**
 * Parses `{{type::name}}` asset tokens into HTML for the message.
 * 메시지의 `{{type::name}}` 에셋 토큰을 HTML로 파싱함.
 *
 * @param data - Markdown source. 마크다운 원본.
 * @param options - Character, mode, chat id, and settings. 캐릭터, 모드, 채팅 ID, 설정.
 * @returns Text with asset tokens replaced. 에셋 토큰이 치환된 텍스트.
 */
export async function parseAdditionalAssets(
  data: string,
  options: AdditionalAssetOptions,
): Promise<string> {
  if (!data.includes("{{")) return data;
  const { char, mode, chatId, settings } = options;
  const assetWidthString =
    (settings.assetWidth && settings.assetWidth !== -1) ||
    settings.assetWidth === 0
      ? `max-width:${settings.assetWidth}rem;`
      : "";

  if (char.type === "character" && !hasAssetCaches()) {
    resetAssetsCache(
      char.additionalAssets ?? [],
      char.emotionImages,
      await getModuleAssets(),
    );
  }

  const state: AssetTokenState = { needsSourceAccess: false, cx: null };
  const ctx: AssetTokenContext = {
    caches: currentAssetCaches(),
    char,
    mode,
    chatId,
    settings,
    state,
    assetWidthString,
  };

  let result = await replaceAsync(data, assetRegex, async (
    _full: string,
    type: string,
    name: string,
  ) => resolveAssetToken(ctx, type, name));

  if (state.needsSourceAccess) {
    result = await replaceSourceTokens(result, char);
  }

  return result;
}

type NormalizedAssetCandidate = {
  key: string;
  trimmed: string;
  path: string;
  ext: string;
};

const normalizedAssetsCache = new WeakMap<
  readonly [string, string, string][],
  NormalizedAssetCandidate[]
>();

/**
 * Returns memoized lowercased and trimmed candidate metadata for a character's
 * additional assets array so repeated fuzzy lookups avoid re-trimming every entry.
 * 반복적인 퍼지 검색에서 모든 항목의 정규화를 되풀이하지 않도록 캐릭터의
 * 추가 에셋 배열에 대한 소문자·정규화 후보 메타데이터를 메모이제이션함.
 *
 * @param assets - Character additional assets array. 캐릭터 추가 에셋 배열.
 * @returns Normalized candidate list. 정규화된 후보 목록.
 */
function getNormalizedAssetCandidates(
  assets: readonly [string, string, string][],
): NormalizedAssetCandidate[] {
  const cached = normalizedAssetsCache.get(assets);
  if (cached) return cached;

  const normalized: NormalizedAssetCandidate[] = assets.map((asset) => {
    const key = asset[0].toLocaleLowerCase();
    return {
      key,
      trimmed: trimmer(key),
      path: asset[1],
      ext: asset[2],
    };
  });
  normalizedAssetsCache.set(assets, normalized);
  return normalized;
}

function getClosestMatch(
  char: CharacterParseFields | character | CharacterFields,
  name: string,
  assetPaths: AssetPaths,
  assetMaxDifference: number,
): AssetPathEntry | null {
  if (!char.additionalAssets || char.additionalAssets.length === 0) return null;

  let closest: NormalizedAssetCandidate | null = null;
  let closestDist = assetMaxDifference + 1;

  const trimmedName = trimmer(name);
  const candidates = getNormalizedAssetCandidates(char.additionalAssets);
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (Math.abs(trimmedName.length - candidate.trimmed.length) >= closestDist) {
      continue;
    }
    const dist = getDistance(trimmedName, candidate.trimmed);
    if (dist < closestDist) {
      closest = candidate;
      closestDist = dist;
      if (dist === 0) break;
    }
  }

  if (!closest || closestDist > assetMaxDifference) return null;

  assetPaths[closest.key] = {
    srcPaths: [closest.path],
    ext: closest.ext,
  };

  return assetPaths[closest.key] ?? null;
}

/**
 * Computes Levenshtein edit distance between two strings using Myers'
 * bit-parallel algorithm via `fastest-levenshtein`.
 * `fastest-levenshtein`의 Myers 비트 병렬 알고리즘을 사용해 두 문자열의
 * 레벤슈타인 편집 거리를 계산함.
 *
 * @param a - First string. 첫 번째 문자열.
 * @param b - Second string. 두 번째 문자열.
 * @returns Edit distance. 편집 거리.
 */
export function getDistance(a: string, b: string): number {
  return levenshteinDistance(a, b);
}

/**
 * Strips file extensions and separators from an asset name.
 * 에셋 이름에서 파일 확장자와 구분자를 제거함.
 *
 * @param str - Raw asset name. 원본 에셋 이름.
 * @returns Normalized name. 정규화된 이름.
 */
function trimmer(str: string): string {
  const ext = [
    "webp",
    "png",
    "jpg",
    "jpeg",
    "gif",
    "mp4",
    "webm",
    "avi",
    "m4p",
    "m4v",
    "mp3",
    "wav",
    "ogg",
  ];
  let trimmed = str;
  for (const e of ext) {
    if (trimmed.endsWith("." + e)) {
      trimmed = trimmed.substring(0, trimmed.length - e.length - 1);
    }
  }

  return trimmed.trim().replace(/[_ -.]/g, "");
}

type InlayAsset = Awaited<ReturnType<typeof getInlayAssetBlob>>;

const blobUrlCache = new Map<string, string>();

type CachedInlayMeta = Pick<NonNullable<InlayAsset>, "type" | "name">;

const inlayMetaCache = new Map<string, CachedInlayMeta>();

/**
 * Evicts the oldest blob URLs beyond the cache limit.
 * 캐시 한계를 넘는 가장 오래된 블롭 URL을 제거함.
 *
 * @param limit - Maximum cache size. 최대 캐시 크기.
 */
function evictBlobUrls(limit: number): void {
  if (blobUrlCache.size <= limit) return;
  const oldest = blobUrlCache.keys().next();
  if (oldest.done) return;
  const oldUrl = blobUrlCache.get(oldest.value);
  if (oldUrl) {
    untrackObjectUrl(oldUrl);
    URL.revokeObjectURL(oldUrl);
  }
  blobUrlCache.delete(oldest.value);
  inlayMetaCache.delete(oldest.value);
}

/**
 * Returns a live blob URL for an inlay asset, creating and caching one.
 * 인lay 에셋의 활성 블롭 URL을 반환하며 필요 시 생성해 캐시함.
 *
 * @param id - Inlay asset id. 인레이 에셋 ID.
 * @param asset - Loaded inlay asset. 불러온 인레이 에셋.
 * @param settings - Parser settings. 파서 설정.
 * @returns Blob URL when available. 사용 가능하면 블롭 URL.
 */
function ensureInlayBlobUrl(
  id: string,
  asset: InlayAsset | null,
  settings: ParserSettingsView,
): string | undefined {
  const cached = blobUrlCache.get(id);
  if (cached && isLiveObjectUrl(cached)) return cached;
  if (cached) blobUrlCache.delete(id);

  if (!(asset?.data instanceof Blob)) return undefined;

  const url = URL.createObjectURL(asset.data);
  trackObjectUrl(url);
  blobUrlCache.set(id, url);
  inlayMetaCache.set(id, { type: asset.type, name: asset.name });
  evictBlobUrls(settings.lowSpecMode ? 8 : 24);
  return url;
}

/**
 * Builds the replacement HTML for an inlay asset token.
 * 인레이 에셋 토큰의 치환 HTML을 만듦.
 *
 * @param wrapper - Prefix/postfix wrappers. 앞뒤 래퍼.
 * @param asset - Loaded inlay asset metadata. 불러온 인레이 에셋 메타데이터.
 * @param url - Blob URL. 블롭 URL.
 * @param settings - Parser settings. 파서 설정.
 * @returns Replacement HTML, or `null` when the type is unsupported. 치환 HTML이며 유형이 지원되지 않으면 `null`.
 */
function buildInlayReplacement(
  wrapper: { prefix: string; postfix: string },
  asset: CachedInlayMeta | null,
  url: string | undefined,
  settings: ParserSettingsView,
): string | null {
  switch (asset?.type) {
    case "image":
      // Hide inlay images when hideAllImages is enabled
      if (settings.hideAllImages) return "";
      return `${wrapper.prefix}<img src="${url}"/>${wrapper.postfix}`;
    case "video": {
      const videoMime = asset.name ? getMimeType(asset.name) : "video/mp4";
      return `${wrapper.prefix}<video controls><source src="${url}" type="${videoMime}"></video>${wrapper.postfix}`;
    }
    case "audio": {
      const audioMime = asset.name ? getMimeType(asset.name) : "audio/mpeg";
      return `${wrapper.prefix}<audio controls><source src="${url}" type="${audioMime}"></audio>${wrapper.postfix}`;
    }
    default:
      return null;
  }
}

const INLAY_TOKEN_RE = /{{(inlay|inlayed|inlayeddata)::(.+?)}}/g;

/**
 * Resolves a single inlay token to its replacement HTML string.
 * 단일 인레이 토큰을 치환 HTML 문자열로 해석함.
 *
 * @param inlay - Inlay token text. 인레이 토큰 텍스트.
 * @param settings - Parser settings. 파서 설정.
 * @returns Replacement HTML or `null` to keep the token unchanged. 치환 HTML 또는 토큰을 유지할 경우 `null`.
 */
function resolveCachedInlayReplacement(
  id: string,
  wrapper: { prefix: string; postfix: string },
  settings: ParserSettingsView,
): string | null | undefined {
  const cachedUrl = blobUrlCache.get(id);
  const cachedMeta = inlayMetaCache.get(id);
  if (cachedUrl && cachedMeta && isLiveObjectUrl(cachedUrl)) {
    return buildInlayReplacement(wrapper, cachedMeta, cachedUrl, settings);
  }
  if (cachedUrl && !isLiveObjectUrl(cachedUrl)) {
    blobUrlCache.delete(id);
    inlayMetaCache.delete(id);
  }
  return undefined;
}

async function resolveInlayReplacement(
  inlay: string,
  settings: ParserSettingsView,
): Promise<string | null> {
  const inlayType = inlay.startsWith("{{inlayed") ? "inlayed" : "inlay";
  const id = inlay.substring(inlay.indexOf("::") + 2, inlay.length - 2);
  const wrapper = {
    prefix: inlayType !== "inlay" ? `<div class="risu-inlay-image">` : "",
    postfix: inlayType !== "inlay" ? `</div>\n\n` : "",
  };

  const cached = resolveCachedInlayReplacement(id, wrapper, settings);
  if (cached !== undefined) return cached;

  const asset = await getInlayAssetBlob(id);
  if (asset?.type === "signature") return "";

  const url = ensureInlayBlobUrl(id, asset, settings);
  return buildInlayReplacement(wrapper, asset, url, settings);
}

/**
 * Parses `{{inlay::id}}` tokens into rendered media HTML, loading distinct
 * inlay assets in parallel and applying replacements in a single pass.
 * `{{inlay::id}}` 토큰을 렌더링된 미디어 HTML로 파싱하며, 고유 인레이 에셋을
 * 병렬로 로드한 뒤 단일 패스로 치환함.
 *
 * @param data - Markdown source. 마크다운 원본.
 * @param settings - Parser settings. 파서 설정.
 * @returns Text with inlay tokens replaced. 인레이 토큰이 치환된 텍스트.
 */
export async function parseInlayAssets(
  data: string,
  settings: ParserSettingsView,
): Promise<string> {
  if (!data.includes("{{inlay")) return data;

  const uniqueTokens = new Set<string>();
  for (const match of data.matchAll(INLAY_TOKEN_RE)) {
    uniqueTokens.add(match[0]);
  }
  if (uniqueTokens.size === 0) return data;

  const replacements = new Map<string, string>();
  await Promise.all(
    Array.from(uniqueTokens, async (token) => {
      const replacement = await resolveInlayReplacement(token, settings);
      if (replacement !== null) replacements.set(token, replacement);
    }),
  );

  if (replacements.size === 0) return data;
  return data.replace(
    INLAY_TOKEN_RE,
    (token: string) => replacements.get(token) ?? token,
  );
}