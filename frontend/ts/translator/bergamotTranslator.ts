import {
  LatencyOptimisedTranslator,
  TranslatorBacking,
} from "@browsermt/bergamot-translator";
import { gunzipSync } from "fflate";
import { asBuffer } from "../util/util";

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

// Mozilla Firefox Translations Models
class FirefoxBacking extends TranslatorBacking {
  private cache: CacheDB;
  downloadTimeout: number = 0;

  constructor(options?: FirefoxBackingOptions) {
    const registryUrl =
      "https://raw.githubusercontent.com/mozilla/firefox-translations-models/refs/heads/main/registry.json";
    const resolvedOptions: FirefoxBackingOptions = {
      ...(options ?? {}),
      registryUrl: options?.registryUrl ?? registryUrl,
    };
    super(resolvedOptions);
    this.cache = new CacheDB("firefox-translations-models");
  }

  async loadModelRegistery() {
    const modelUrl =
      "https://media.githubusercontent.com/media/mozilla/firefox-translations-models/refs/heads/main/models";
    const registry = await super.loadModelRegistery();
    for (const entry of registry) {
      for (const name in entry.files) {
        const file = entry.files[name];
        file.name = `${modelUrl}/${file.modelType}/${entry.from}${entry.to}/${file.name}.gz`;
      }
    }

    return registry;
  }

  async fetch(url: string, checksum: string) {
    const cacheBuffer = await this.cache.load(url, checksum);
    if (cacheBuffer) return cacheBuffer;

    const res = await fetch(url, {
      credentials: "omit",
    });
    // Decompress GZip
    const buffer = await res.arrayBuffer();
    const decomp = await decompressGZip(buffer);
    await this.cache.save(url, checksum, asBuffer(decomp));
    return decomp;
  }
}

async function decompressGZip(buffer: ArrayBuffer): Promise<ArrayBuffer> {
  if (typeof DecompressionStream !== "undefined") {
    const decompressor = new DecompressionStream("gzip");
    const body = new Response(buffer).body;
    if (!body) return new ArrayBuffer(0);
    const stream = body.pipeThrough(decompressor);
    return await new Response(stream).arrayBuffer();
  }

  // GZip decompression fallback
  const inflated = gunzipSync(new Uint8Array(buffer));
  return inflated.buffer.slice(
    inflated.byteOffset,
    inflated.byteOffset + inflated.byteLength,
  );
}

let translator: LatencyOptimisedTranslator | null = null;
let translateTask: Promise<{ target: { text: string } }> | null = null;

// Translate
export async function bergamotTranslate(
  text: string,
  from: string,
  to: string,
  html?: boolean,
): Promise<string> {
  translator ??= new LatencyOptimisedTranslator({}, new FirefoxBacking());
  const activeTranslator = translator;
  const previousTask = translateTask;
  const currentTask = (async () => {
    // A failed request must not block later requests in the queue.
    await previousTask?.catch(() => {});
    return activeTranslator.translate({
      from: from,
      to: to,
      text: text,
      html: html,
    });
  })();
  translateTask = currentTask;
  const result = await currentTask;
  return result.target.text;
}

// Clear Cache
export async function clearCache() {
  await new CacheDB("firefox-translations-models").clear();
}
