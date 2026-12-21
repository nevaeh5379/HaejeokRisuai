import { MCPClientLike } from "./internalmcp";
import type { MCPTool, RPCToolCallContent } from "./mcplib";
import { fetchNative } from "../../core/globalApi.svelte";
import { alertInput } from "../../gui/alert";
import localforage from "localforage";
import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import type { JsonObject } from "@risuai/protocol/json.ts";
import { getGoogleSearchTools } from "./googlesearchTools";

type ImageSize = ImageSearchArgs["imageSize"];
type ImageType = ImageSearchArgs["imageType"];
type ImageColorType = ImageSearchArgs["imageColorType"];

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

interface GoogleSearchCredentials {
  apiKey: string;
  searchEngineId: string;
}

function readString(obj: JsonObject, key: string): string | undefined {
  const value = objectProperty(obj, key);
  return typeof value === "string" ? value : undefined;
}

function readNumber(obj: JsonObject, key: string): number | undefined {
  const value = objectProperty(obj, key);
  return typeof value === "number" ? value : undefined;
}

function parseSafe(value: string | undefined): "active" | "off" | undefined {
  if (value === "active" || value === "off") return value;
  return undefined;
}

function parseWebSearchArgs(args: unknown): WebSearchArgs {
  const obj = parseJsonObject(args) ?? {};
  return {
    query: readString(obj, "query") ?? "",
    num: readNumber(obj, "num"),
    start: readNumber(obj, "start"),
    dateRestrict: readString(obj, "dateRestrict"),
    siteSearch: readString(obj, "siteSearch"),
    fileType: readString(obj, "fileType"),
    language: readString(obj, "language"),
    safe: parseSafe(readString(obj, "safe")),
  };
}

function parseImageSize(value: string | undefined): ImageSize {
  if (value === "huge") return value;
  if (value === "icon") return value;
  if (value === "large") return value;
  if (value === "medium") return value;
  if (value === "small") return value;
  if (value === "xlarge") return value;
  if (value === "xxlarge") return value;
  return undefined;
}

function parseImageType(value: string | undefined): ImageType {
  if (value === "clipart") return value;
  if (value === "face") return value;
  if (value === "lineart") return value;
  if (value === "stock") return value;
  if (value === "photo") return value;
  if (value === "animated") return value;
  return undefined;
}

function parseImageColorType(value: string | undefined): ImageColorType {
  if (value === "color") return value;
  if (value === "gray") return value;
  if (value === "mono") return value;
  if (value === "trans") return value;
  return undefined;
}

function parseImageSearchArgs(args: unknown): ImageSearchArgs {
  const obj = parseJsonObject(args) ?? {};
  return {
    query: readString(obj, "query") ?? "",
    num: readNumber(obj, "num"),
    start: readNumber(obj, "start"),
    imageSize: parseImageSize(readString(obj, "imageSize")),
    imageType: parseImageType(readString(obj, "imageType")),
    imageColorType: parseImageColorType(readString(obj, "imageColorType")),
    safe: parseSafe(readString(obj, "safe")),
  };
}

function readStringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function readNumberValue(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

function buildBaseResultItem(
  item: JsonObject,
  position: number,
): { [key: string]: string | number | undefined } {
  const title = objectProperty(item, "title");
  const snippet = objectProperty(item, "snippet");
  return {
    position,
    title: readStringValue(title) ?? "No title",
    link: readStringValue(objectProperty(item, "link")),
    displayLink: readStringValue(objectProperty(item, "displayLink")),
    snippet: readStringValue(snippet) ?? "No snippet available",
  };
}

function buildImageFields(
  item: JsonObject,
): { [key: string]: string | number | undefined } {
  const imageObj = parseJsonObject(objectProperty(item, "image"));
  if (!imageObj) return {};
  return {
    thumbnail: readStringValue(objectProperty(imageObj, "thumbnailLink")),
    contextLink: readStringValue(objectProperty(imageObj, "contextLink")),
    width: readNumberValue(objectProperty(imageObj, "width")),
    height: readNumberValue(objectProperty(imageObj, "height")),
    size: readNumberValue(objectProperty(imageObj, "byteSize")),
  };
}

function buildResultItem(
  itemValue: unknown,
  position: number,
  image: boolean,
): { [key: string]: string | number | undefined } {
  const item = parseJsonObject(itemValue) ?? {};
  const base = buildBaseResultItem(item, position);
  if (!image) return base;
  return { ...base, ...buildImageFields(item) };
}

function extractSearchInfo(data: JsonObject): {
  totalResults: unknown;
  searchTime: unknown;
  items: unknown;
} {
  const info = parseJsonObject(objectProperty(data, "searchInformation"));
  return {
    totalResults: info ? objectProperty(info, "totalResults") : undefined,
    searchTime: info ? objectProperty(info, "searchTime") : undefined,
    items: objectProperty(data, "items"),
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

    const credentials: GoogleSearchCredentials = {
      apiKey: apiKey.trim(),
      searchEngineId: searchEngineId.trim(),
    };

    await this.credentialsStorage.setItem("google-search-creds", credentials);

    this.API_KEY = credentials.apiKey;
    this.SEARCH_ENGINE_ID = credentials.searchEngineId;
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
    const baseUrl = "https://customsearch.googleapis.com/customsearch/v1";
    const params = new URLSearchParams({
      key: this.API_KEY,
      cx: this.SEARCH_ENGINE_ID,
      q: query.trim(),
      ...extraParams,
    });
    return `${baseUrl}?${params.toString()}`;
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
  }
}
