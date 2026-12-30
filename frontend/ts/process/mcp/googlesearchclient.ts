import { MCPClientLike } from "./internalmcp";
import type { MCPTool, RPCToolCallContent } from "./mcplib";
import { fetchNative } from "../../core/globalApi.svelte";
import { alertInput } from "../../gui/alert";
import localforage from "localforage";
import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";
import type { JsonObject } from "@risuai/protocol/json.ts";
import { z } from "zod";
import { getGoogleSearchTools } from "./googlesearchTools";

const safeSchema = z.enum(["active", "off"]);
const imageSizeSchema = z.enum([
  "huge",
  "icon",
  "large",
  "medium",
  "small",
  "xlarge",
  "xxlarge",
]);
const imageTypeSchema = z.enum([
  "clipart",
  "face",
  "lineart",
  "stock",
  "photo",
  "animated",
]);
const imageColorTypeSchema = z.enum(["color", "gray", "mono", "trans"]);

const webSearchArgsSchema = z.object({
  query: z.string().optional().catch(undefined),
  num: z.number().optional().catch(undefined),
  start: z.number().optional().catch(undefined),
  dateRestrict: z.string().optional().catch(undefined),
  siteSearch: z.string().optional().catch(undefined),
  fileType: z.string().optional().catch(undefined),
  language: z.string().optional().catch(undefined),
  safe: safeSchema.optional().catch(undefined),
});

const imageSearchArgsSchema = z.object({
  query: z.string().optional().catch(undefined),
  num: z.number().optional().catch(undefined),
  start: z.number().optional().catch(undefined),
  imageSize: imageSizeSchema.optional().catch(undefined),
  imageType: imageTypeSchema.optional().catch(undefined),
  imageColorType: imageColorTypeSchema.optional().catch(undefined),
  safe: safeSchema.optional().catch(undefined),
});

const searchImageSchema = z.object({
  thumbnailLink: z.string().optional().catch(undefined),
  contextLink: z.string().optional().catch(undefined),
  width: z.number().optional().catch(undefined),
  height: z.number().optional().catch(undefined),
  byteSize: z.number().optional().catch(undefined),
});

const searchResultItemSchema = z.object({
  title: z.string().optional().catch(undefined),
  link: z.string().optional().catch(undefined),
  displayLink: z.string().optional().catch(undefined),
  snippet: z.string().optional().catch(undefined),
  image: searchImageSchema.optional().catch(undefined),
});

const searchInformationSchema = z.object({
  totalResults: z.json().optional().catch(undefined),
  searchTime: z.json().optional().catch(undefined),
});

const searchResponseSchema = z.object({
  searchInformation: searchInformationSchema.optional().catch(undefined),
  items: z.array(z.json()).optional().catch(undefined),
});

type SearchResultItem = z.infer<typeof searchResultItemSchema>;
type SearchImage = z.infer<typeof searchImageSchema>;

interface WebSearchArgs {
  query: string;
  num?: number;
  start?: number;
  dateRestrict?: string;
  siteSearch?: string;
  fileType?: string;
  language?: string;
  safe?: "active" | "off";
}

interface ImageSearchArgs {
  query: string;
  num?: number;
  start?: number;
  imageSize?:
    "huge" | "icon" | "large" | "medium" | "small" | "xlarge" | "xxlarge";
  imageType?: "clipart" | "face" | "lineart" | "stock" | "photo" | "animated";
  imageColorType?: "color" | "gray" | "mono" | "trans";
  safe?: "active" | "off";
}

const DEFAULT_GOOGLE_SEARCH_BASE_URL =
  "https://customsearch.googleapis.com/customsearch/v1";

/**
 * Validates and normalizes a Google Custom Search endpoint URL.
 * Google Custom Search 엔드포인트 URL을 검증하고 정규화합니다.
 *
 * @param baseUrl - Optional custom endpoint URL. 선택적 커스텀 엔드포인트 URL.
 * @returns Validated HTTP(S) URL or the default Google Custom Search URL. 검증된 HTTP(S) URL 또는 기본 URL.
 */
function resolveGoogleSearchBaseUrl(baseUrl?: string): string {
  const trimmed = baseUrl?.trim();
  if (!trimmed) return DEFAULT_GOOGLE_SEARCH_BASE_URL;
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error("Google Custom Search Base URL must start with http:// or https://");
  }
  return trimmed;
}

interface GoogleSearchCredentials {
  apiKey: string;
  searchEngineId: string;
  baseUrl?: string;
}

function parseWebSearchArgs(args: unknown): WebSearchArgs {
  const parsed = webSearchArgsSchema.safeParse(args);
  const data = parsed.success ? parsed.data : {};
  return {
    query: data.query ?? "",
    num: data.num,
    start: data.start,
    dateRestrict: data.dateRestrict,
    siteSearch: data.siteSearch,
    fileType: data.fileType,
    language: data.language,
    safe: data.safe,
  };
}

function parseImageSearchArgs(args: unknown): ImageSearchArgs {
  const parsed = imageSearchArgsSchema.safeParse(args);
  const data = parsed.success ? parsed.data : {};
  return {
    query: data.query ?? "",
    num: data.num,
    start: data.start,
    imageSize: data.imageSize,
    imageType: data.imageType,
    imageColorType: data.imageColorType,
    safe: data.safe,
  };
}

function buildBaseResultItem(
  item: SearchResultItem,
  position: number,
): { [key: string]: string | number | undefined } {
  return {
    position,
    title: item.title ?? "No title",
    link: item.link,
    displayLink: item.displayLink,
    snippet: item.snippet ?? "No snippet available",
  };
}

function buildImageFields(
  image: SearchImage | undefined,
): { [key: string]: string | number | undefined } {
  if (!image) return {};
  return {
    thumbnail: image.thumbnailLink,
    contextLink: image.contextLink,
    width: image.width,
    height: image.height,
    size: image.byteSize,
  };
}

function buildResultItem(
  itemValue: unknown,
  position: number,
  image: boolean,
): { [key: string]: string | number | undefined } {
  const parsed = searchResultItemSchema.safeParse(itemValue);
  const item = parsed.success ? parsed.data : {};
  const base = buildBaseResultItem(item, position);
  if (!image) return base;
  return { ...base, ...buildImageFields(item.image) };
}

function extractSearchInfo(data: JsonObject): {
  totalResults: unknown;
  searchTime: unknown;
  items: unknown;
} {
  const parsed = searchResponseSchema.safeParse(data);
  if (!parsed.success) {
    return { totalResults: undefined, searchTime: undefined, items: undefined };
  }
  const info = parsed.data.searchInformation;
  return {
    totalResults: info?.totalResults,
    searchTime: info?.searchTime,
    items: parsed.data.items,
  };
}

function getSearchValidationError(
  query: string,
): RPCToolCallContent[] | null {
  if (!query || !query.trim()) {
    return [{ type: "text", text: "Search query cannot be empty." }];
  }
  return null;
}

export class GoogleSearchClient extends MCPClientLike {
  private initialized: boolean = false;
  private API_KEY = "";
  private SEARCH_ENGINE_ID = "";
  private BASE_URL = DEFAULT_GOOGLE_SEARCH_BASE_URL;
  private credentialsStorage = localforage.createInstance({
    name: "google-search-credentials",
    storeName: "credentials",
  });

  constructor() {
    super("internal:googlesearch");
    this.serverInfo.serverInfo.name = "Google Search Client";
    this.serverInfo.serverInfo.version = "1.0.0";
    this.serverInfo.instructions =
      "Provides Google Custom Search functionality using the Google Custom Search REST API to search the web and find images";
  }

  async checkHandshake() {
    if (!this.initialized) {
      await this.initializeCredentials();
      this.initialized = true;
    }
    return this.serverInfo;
  }

  private async initializeCredentials(): Promise<void> {
    const storedCredentials =
      await this.credentialsStorage.getItem<GoogleSearchCredentials>(
        "google-search-creds",
      );

    if (
      storedCredentials &&
      storedCredentials.apiKey &&
      storedCredentials.searchEngineId
    ) {
      this.API_KEY = storedCredentials.apiKey;
      this.SEARCH_ENGINE_ID = storedCredentials.searchEngineId;
      this.BASE_URL = resolveGoogleSearchBaseUrl(storedCredentials.baseUrl);
      return;
    }

    const apiKey = await alertInput(
      "Please enter your Google Custom Search API Key:",
    );
    if (!apiKey || apiKey.trim() === "") {
      throw new Error("Google Custom Search API Key is required");
    }

    const searchEngineId = await alertInput(
      "Please enter your Google Custom Search Engine ID:",
    );
    if (!searchEngineId || searchEngineId.trim() === "") {
      throw new Error("Google Custom Search Engine ID is required");
    }

    const baseUrlInput = await alertInput(
      "Please enter your Google Custom Search Base URL (leave default for official Google API):",
      [],
      DEFAULT_GOOGLE_SEARCH_BASE_URL,
    );
    const resolvedBaseUrl = resolveGoogleSearchBaseUrl(baseUrlInput);

    const credentials: GoogleSearchCredentials = {
      apiKey: apiKey.trim(),
      searchEngineId: searchEngineId.trim(),
      baseUrl: resolvedBaseUrl,
    };

    await this.credentialsStorage.setItem("google-search-creds", credentials);

    this.API_KEY = credentials.apiKey;
    this.SEARCH_ENGINE_ID = credentials.searchEngineId;
    this.BASE_URL = resolvedBaseUrl;
  }

  getToolList(): Promise<MCPTool[]> {
    return Promise.resolve(getGoogleSearchTools());
  }

  async callTool(
    toolName: string,
    args: unknown,
  ): Promise<RPCToolCallContent[]> {
    try {
      switch (toolName) {
        case "google_search":
          return await this.performWebSearch(parseWebSearchArgs(args));
        case "google_search_images":
          return await this.performImageSearch(parseImageSearchArgs(args));
        default:
          return [{ type: "text", text: `Unknown tool: ${toolName}` }];
      }
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error ? error.message : "Unknown error occurred";
      return [{ type: "text", text: `Error: ${errorMessage}` }];
    }
  }

  private buildSearchUrl(
    query: string,
    extraParams: Record<string, string>,
  ): string {
    const params = new URLSearchParams({
      key: this.API_KEY,
      cx: this.SEARCH_ENGINE_ID,
      q: query.trim(),
      ...extraParams,
    });
    return `${this.BASE_URL}?${params.toString()}`;
  }

  private async requestSearch(
    url: string,
  ): Promise<
    | { ok: true; data: JsonObject; status: number }
    | { ok: false; status: number; errorText: string }
  > {
    const response = await fetchNative(url, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      const errorText = await response.text();
      return { ok: false, status: response.status, errorText };
    }
    const raw: unknown = await response.json();
    return { ok: true, data: parseJsonObject(raw) ?? {}, status: response.status };
  }

  private buildSearchSummary(
    query: string,
    data: JsonObject,
    image: boolean,
    start: number,
  ): { text: string; empty: boolean } {
    const { totalResults, searchTime, items } = extractSearchInfo(data);
    if (!Array.isArray(items) || items.length === 0) {
      return { text: "", empty: true };
    }
    const results = items.map((item, index) =>
      buildResultItem(item, start + index, image),
    );
    return {
      empty: false,
      text: JSON.stringify(
        {
          query,
          totalResults: totalResults || "unknown",
          searchTime: searchTime || "unknown",
          resultsCount: results.length,
          results,
        },
        null,
        2,
      ),
    };
  }

  private buildExtraParams(
    common: {
      num: number;
      start: number;
      safe: "active" | "off";
    },
    extras: Record<string, string | undefined>,
    fixed?: Record<string, string>,
  ): Record<string, string> {
    const extraParams: Record<string, string> = {
      num: common.num.toString(),
      start: common.start.toString(),
      safe: common.safe,
      ...fixed,
    };
    for (const [key, value] of Object.entries(extras)) {
      if (value) extraParams[key] = value;
    }
    return extraParams;
  }

  private getSearchConfigError(): RPCToolCallContent[] | null {
    if (!this.API_KEY || !this.SEARCH_ENGINE_ID) {
      return [
        {
          type: "text",
          text: "Google Custom Search API key and Search Engine ID must be configured.",
        },
      ];
    }
    return null;
  }

  private async performWebSearch(
    args: WebSearchArgs,
  ): Promise<RPCToolCallContent[]> {
    const {
      query,
      num = 10,
      start = 1,
      dateRestrict,
      siteSearch,
      fileType,
      language,
      safe = "active",
    } = args;

    const validationError = getSearchValidationError(query);
    if (validationError) return validationError;
    const configError = this.getSearchConfigError();
    if (configError) return configError;

    try {
      const extraParams = this.buildExtraParams(
        { num, start, safe },
        {
          dateRestrict,
          siteSearch,
          fileType,
          hl: language,
        },
      );
      const url = this.buildSearchUrl(query, extraParams);
      const response = await this.requestSearch(url);
      if (!response.ok) {
        return [
          {
            type: "text",
            text: `Search API error (${response.status}): ${response.errorText}`,
          },
        ];
      }
      const summary = this.buildSearchSummary(query, response.data, false, start);
      if (summary.empty) {
        return [
          {
            type: "text",
            text: `No search results found for query: "${query}"`,
          },
        ];
      }
      return [{ type: "text", text: summary.text }];
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error ? error.message : "Unknown error occurred";
      return [{ type: "text", text: `Search failed: ${errorMessage}` }];
    }
  }

  private async performImageSearch(
    args: ImageSearchArgs,
  ): Promise<RPCToolCallContent[]> {
    const {
      query,
      num = 10,
      start = 1,
      imageSize,
      imageType,
      imageColorType,
      safe = "active",
    } = args;

    const validationError = getSearchValidationError(query);
    if (validationError) return validationError;
    const configError = this.getSearchConfigError();
    if (configError) return configError;

    try {
      const extraParams = this.buildExtraParams(
        { num, start, safe },
        {
          imgSize: imageSize,
          imgType: imageType,
          imgColorType: imageColorType,
        },
        { searchType: "image" },
      );
      const url = this.buildSearchUrl(query, extraParams);
      const response = await this.requestSearch(url);
      if (!response.ok) {
        return [
          {
            type: "text",
            text: `Image search API error (${response.status}): ${response.errorText}`,
          },
        ];
      }
      const summary = this.buildSearchSummary(query, response.data, true, start);
      if (summary.empty) {
        return [
          {
            type: "text",
            text: `No image results found for query: "${query}"`,
          },
        ];
      }
      return [{ type: "text", text: summary.text }];
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error ? error.message : "Unknown error occurred";
      return [{ type: "text", text: `Image search failed: ${errorMessage}` }];
    }
  }

  destroy() {
    this.initialized = false;
    this.API_KEY = "";
    this.SEARCH_ENGINE_ID = "";
    this.BASE_URL = DEFAULT_GOOGLE_SEARCH_BASE_URL;
  }
}
