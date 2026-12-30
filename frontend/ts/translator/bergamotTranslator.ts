import {
  LatencyOptimisedTranslator,
  TranslatorBacking,
} from "@browsermt/bergamot-translator";
import { z } from "zod";

const MODEL_FILE_TYPES = [
  "model",
  "lex",
  "vocab",
  "srcvocab",
  "trgvocab",
] as const;

type ModelFileType = (typeof MODEL_FILE_TYPES)[number];

const firefoxModelFileTypeSchema = z.enum(MODEL_FILE_TYPES);

const firefoxAttachmentSchema = z.object({
  location: z.string(),
  filename: z.string().optional(),
  size: z.number(),
  hash: z.string(),
});

const firefoxRecordSchema = z.object({
  fromLang: z.string(),
  toLang: z.string(),
  version: z.string(),
  fileType: z.string(),
  filter_expression: z.string().optional(),
  last_modified: z.number().optional(),
  attachment: firefoxAttachmentSchema.optional(),
});

const firefoxRegistryResponseSchema = z.object({
  data: z.array(firefoxRecordSchema),
});

type ModelFileEntry = {
  name: string;
  size: number;
  expectedSha256Hash: string;
};

interface ModelFilesMap {
  [key: string]: ModelFileEntry | Record<string, string> | undefined;
  model?: ModelFileEntry;
  lex?: ModelFileEntry;
  vocab?: ModelFileEntry;
  srcvocab?: ModelFileEntry;
  trgvocab?: ModelFileEntry;
  config?: Record<string, string>;
}

interface ModelReleaseGroup {
  from: string;
  to: string;
  version: string;
  updated: number;
  files: ModelFilesMap;
}

// Cache Translations Models
class CacheDB {
  private readonly dbName: string;
  private readonly storeName: string = "cache";

  constructor(dbName: string = "cache") {
    this.dbName = dbName;
  }

  private async getDB(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(this.dbName, 1);

      request.onupgradeneeded = (event: IDBVersionChangeEvent) => {
        const target = event.target;
        if (!(target instanceof IDBOpenDBRequest)) return;
        const db = target.result;
        if (!db.objectStoreNames.contains(this.storeName)) {
          db.createObjectStore(this.storeName, { keyPath: "url" });
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error("IndexedDB request failed"));
    });
  }

  async load(url: string, checksum: string): Promise<ArrayBuffer | null> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(this.storeName, "readonly");
      const store = transaction.objectStore(this.storeName);
      const request = store.get(url);

      request.onsuccess = () => {
        const result: unknown = request.result;
        if (
          typeof result !== "object" ||
          result === null ||
          !("checksum" in result) ||
          !("buffer" in result) ||
          !(result.buffer instanceof ArrayBuffer) ||
          result.checksum !== checksum
        ) {
          resolve(null);
          return;
        }
        resolve(result.buffer);
      };

      request.onerror = () =>
        reject(request.error ?? new Error("IndexedDB request failed"));
    });
  }

  async save(
    url: string,
    checksum: string,
    buffer: ArrayBuffer,
  ): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(this.storeName, "readwrite");
      const store = transaction.objectStore(this.storeName);
      const request = store.put({ url, checksum, buffer });

      request.onsuccess = () => resolve();
      request.onerror = () =>
        reject(request.error ?? new Error("IndexedDB request failed"));
    });
  }

  async clear(): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(this.storeName, "readwrite");
      const store = transaction.objectStore(this.storeName);
      const request = store.clear();

      request.onsuccess = () => resolve();
      request.onerror = () =>
        reject(request.error ?? new Error("IndexedDB request failed"));
    });
  }
}

interface FirefoxBackingOptions {
  registryUrl?: string;
}

const FIREFOX_REGISTRY_URL =
  "https://raw.githubusercontent.com/mozilla-firefox/firefox/main/services/settings/dumps/main/translations-models.json";
const FIREFOX_MODEL_BASE_URL =
  "https://firefox-settings-attachments.cdn.mozilla.net/";

function setModelFile(
  files: ModelFilesMap,
  fileType: ModelFileType,
  entry: ModelFileEntry,
): void {
  files[fileType] = entry;
}

// Mozilla Firefox Translations Models
class FirefoxBacking extends TranslatorBacking {
  private readonly cache: CacheDB;
  private readonly modelRegistryUrl: string;

  constructor(options?: FirefoxBackingOptions) {
    const resolvedRegistryUrl = options?.registryUrl ?? FIREFOX_REGISTRY_URL;
    const resolvedOptions: FirefoxBackingOptions = {
      ...(options ?? {}),
      registryUrl: resolvedRegistryUrl,
    };
    super(resolvedOptions);
    this.modelRegistryUrl = resolvedRegistryUrl;
    this.cache = new CacheDB("firefox-translations-models");
  }

  async loadModelRegistery() {
    const res = await fetch(this.modelRegistryUrl, {
      credentials: "omit",
    });
    if (!res.ok) {
      throw new Error(
        `Failed to fetch Firefox Translations registry: ${res.status}`,
      );
    }

    const parsed = firefoxRegistryResponseSchema.parse(await res.json());
    const releases = new Map<string, ModelReleaseGroup>();

    for (const record of parsed.data) {
      const fileTypeResult = firefoxModelFileTypeSchema.safeParse(
        record.fileType,
      );
      if (!record.attachment || !fileTypeResult.success) {
        continue;
      }
      const fileType = fileTypeResult.data;
      const { location, filename, size, hash } = record.attachment;
      const isSupportedModel =
        filename?.endsWith("intgemm8.bin") ||
        filename?.endsWith("intgemm.alphas.bin");
      if (fileType === "model" && !isSupportedModel) {
        continue;
      }

      const key = `${record.fromLang}:${record.toLang}:${record.version}:${record.filter_expression ?? ""}`;
      const group: ModelReleaseGroup = releases.get(key) ?? {
        from: record.fromLang,
        to: record.toLang,
        version: record.version,
        updated: 0,
        files: {},
      };
      setModelFile(group.files, fileType, {
        name: new URL(location, FIREFOX_MODEL_BASE_URL).href,
        size,
        expectedSha256Hash: hash,
      });
      if (fileType === "model" && filename?.endsWith("intgemm8.bin")) {
        group.files.config = {
          ...(group.files.config ?? {}),
          "gemm-precision": "int8shiftAll",
        };
      }
      group.updated = Math.max(group.updated, record.last_modified ?? 0);
      releases.set(key, group);
    }

    const selected = new Map<string, ModelReleaseGroup>();
    for (const group of releases.values()) {
      const { files } = group;
      if (
        !files.model ||
        !files.lex ||
        !(files.vocab || (files.srcvocab && files.trgvocab))
      ) {
        continue;
      }

      const pairKey = `${group.from}:${group.to}`;
      const prev = selected.get(pairKey);
      const order = prev
        ? group.version.localeCompare(prev.version, "en", { numeric: true })
        : 1;
      if (!prev || order > 0 || (order === 0 && group.updated > prev.updated)) {
        selected.set(pairKey, group);
      }
    }

    return Array.from(selected.values(), ({ from, to, files }) => {
      const normalizedFiles: Record<
        string,
        ModelFileEntry | Record<string, string>
      > = {};
      for (const [key, value] of Object.entries(files)) {
        if (value !== undefined) {
          normalizedFiles[key] = value;
        }
      }
      return { from, to, files: normalizedFiles };
    });
  }

  async fetch(
    url: string,
    checksum: string,
    extra?: { signal?: AbortSignal },
  ) {
    try {
      const cacheBuffer = await this.cache.load(url, checksum);
      if (cacheBuffer) {
        return cacheBuffer;
      }
    } catch {
      // Fall through to network fetch if IndexedDB cache is unavailable.
    }

    const init: RequestInit = {
      credentials: "omit",
    };
    if (extra?.signal) {
      init.signal = extra.signal;
    }

    const res = await fetch(url, init);
    if (!res.ok) {
      throw new Error(
        `Failed to fetch Firefox Translations model (${res.status}): ${url}`,
      );
    }

    const buffer = await res.arrayBuffer();
    try {
      await this.cache.save(url, checksum, buffer);
    } catch {
      // Ignore cache write failures and still return the downloaded model.
    }
    return buffer;
  }
}

/**
 * Normalizes legacy Chinese language codes to BCP-47 script tags expected by Firefox Translations.
 * 구형 중국어 언어 코드를 Firefox Translations가 요구하는 BCP-47 스크립트 태그로 정규화합니다.
 *
 * @param lang - Input language code. 입력 언어 코드.
 * @returns Normalized language code. 정규화된 언어 코드.
 */
function normalizeLanguage(lang: string): string {
  switch (lang) {
    case "zh":
    case "zh-CN":
      return "zh-Hans";
    case "zh-TW":
      return "zh-Hant";
    default:
      return lang;
  }
}

let translator: LatencyOptimisedTranslator | null = null;
let translateTask: Promise<unknown> = Promise.resolve();

/**
 * Translates text using the local Firefox Bergamot WebAssembly translator.
 * 로컬 Firefox Bergamot WebAssembly 번역기를 사용해 텍스트를 번역합니다.
 *
 * @param text - Source text to translate. 번역할 원문 텍스트.
 * @param from - Source language code. 원본 언어 코드.
 * @param to - Target language code. 대상 언어 코드.
 * @param html - Whether input is HTML. 입력이 HTML인지 여부.
 * @returns Translated text. 번역된 텍스트.
 */
export function bergamotTranslate(
  text: string,
  from: string,
  to: string,
  html?: boolean | null,
): Promise<string> {
  const task = translateTask.then(async () => {
    translator ??= new LatencyOptimisedTranslator({}, new FirefoxBacking());
    try {
      const result = await translator.translate({
        from: normalizeLanguage(from),
        to: normalizeLanguage(to),
        text,
        html: Boolean(html),
      });
      return result.target.text;
    } catch (error) {
      const failed = translator;
      translator = null;
      await failed?.delete().catch(() => undefined);
      if (
        error instanceof Error &&
        "cause" in error &&
        error.cause instanceof Error &&
        !error.message.includes(error.cause.message)
      ) {
        throw new Error(`${error.message}: ${error.cause.message}`, {
          cause: error.cause,
        });
      }
      throw error;
    }
  });
  translateTask = task.catch(() => undefined);
  return task;
}

/**
 * Clears cached Firefox Bergamot translation models and resets the translator instance.
 * 캐시된 Firefox Bergamot 번역 모델을 지우고 번역기 인스턴스를 초기화합니다.
 */
export function clearCache(): Promise<void> {
  const task = translateTask.then(async () => {
    const active = translator;
    translator = null;
    await active?.delete().catch(() => undefined);
    await new CacheDB("firefox-translations-models").clear();
  });
  translateTask = task.catch(() => undefined);
  return task;
}
