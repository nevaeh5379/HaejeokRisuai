import { describeBoundaryError } from "@risuai/protocol/boundaries/error.ts";
import { readJsonResponseWithSchema } from "@risuai/protocol/boundaries/json.ts";
import type { JsonRpcPayload } from "./mcpParsing.ts";
import { MCPClientLike } from "./internalmcp";
import type { MCPTool, RPCToolCallContent } from "./mcplib";
import { fetchNative } from "../../core/globalApi.svelte";
import { alertInput } from "../../gui/alert";
import localforage from "localforage";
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

const webSearchArgsSchema = z.strictObject({
  query: z.string().default(""),
  num: z.number().optional(),
  start: z.number().optional(),
  dateRestrict: z.string().optional(),
  siteSearch: z.string().optional(),
  fileType: z.string().optional(),
  language: z.string().optional(),
  safe: safeSchema.optional(),
});

const imageSearchArgsSchema = z.strictObject({
  query: z.string().default(""),
  num: z.number().optional(),
  start: z.number().optional(),
  imageSize: imageSizeSchema.optional(),
  imageType: imageTypeSchema.optional(),
  imageColorType: imageColorTypeSchema.optional(),
  safe: safeSchema.optional(),
});

const searchImageSchema = z.strictObject({
  thumbnailLink: z.string().optional(),
  contextLink: z.string().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  byteSize: z.number().optional(),
});

const searchResultItemSchema = z.strictObject({
  title: z.string().optional(),
  link: z.string().optional(),
  displayLink: z.string().optional(),
  snippet: z.string().optional(),
  image: searchImageSchema.optional(),
});

const searchScalarSchema = z.union([z.string(), z.number()]);

const searchInformationSchema = z.strictObject({
  totalResults: searchScalarSchema.optional(),
  searchTime: searchScalarSchema.optional(),
});

const searchResponseSchema = z.strictObject({
  searchInformation: searchInformationSchema.optional(),
  items: z.array(searchResultItemSchema).optional(),
});

type SearchResultItem = z.infer<typeof searchResultItemSchema>;
type SearchImage = z.infer<typeof searchImageSchema>;
type SearchResponse = z.infer<typeof searchResponseSchema>;
type WebSearchArgs = z.infer<typeof webSearchArgsSchema>;
type ImageSearchArgs = z.infer<typeof imageSearchArgsSchema>;

interface GoogleSearchCredentials {
  apiKey: string;
  searchEngineId: string;
}

function parseWebSearchArgs(args: JsonRpcPayload | undefined): WebSearchArgs {
  if (args === undefined || args === null) {
    return webSearchArgsSchema.parse({});
  }
  return webSearchArgsSchema.parse(args);
}

function parseImageSearchArgs(
  args: JsonRpcPayload | undefined,
): ImageSearchArgs {
  if (args === undefined || args === null) {
    return imageSearchArgsSchema.parse({});
  }
  return imageSearchArgsSchema.parse(args);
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
  item: SearchResultItem,
  position: number,
  image: boolean,
): { [key: string]: string | number | undefined } {
  const base = buildBaseResultItem(item, position);
  if (!image) return base;
  return { ...base, ...buildImageFields(item.image) };
}

function extractSearchInfo(data: SearchResponse) {
  const info = data.searchInformation;
  return {
    totalResults: info?.totalResults,
    searchTime: info?.searchTime,
    items: data.items,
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
    args: JsonRpcPayload | undefined,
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
    } catch (error) {
      const errorMessage = describeBoundaryError(
        error,
        "Unknown error occurred",
      );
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
    | { ok: true; data: SearchResponse; status: number }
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
    const data = await readJsonResponseWithSchema(
      response,
      searchResponseSchema,
    );
    return {
      ok: true,
      data,
      status: response.status,
    };
  }

  private buildSearchSummary(
    query: string,
    data: SearchResponse,
    image: boolean,
    start: number,
  ): { text: string; empty: boolean } {
    const { totalResults, searchTime, items } = extractSearchInfo(data);
    if (!items || items.length === 0) {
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
    } catch (error) {
      const errorMessage = describeBoundaryError(
        error,
        "Unknown error occurred",
      );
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
    } catch (error) {
      const errorMessage = describeBoundaryError(
        error,
        "Unknown error occurred",
      );
      return [{ type: "text", text: `Image search failed: ${errorMessage}` }];
    }
  }

  destroy() {
    this.initialized = false;
    this.API_KEY = "";
    this.SEARCH_ENGINE_ID = "";
  }
}
