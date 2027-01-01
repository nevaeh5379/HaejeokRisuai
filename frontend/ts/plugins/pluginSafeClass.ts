import localforage from "localforage";
import {
  writeOpaqueLocalPluginStorage,
  type DeserializedRpcValue,
} from "./boundaries/rpc";

const pluginStorage = localforage.createInstance({
  name: "plugin",
  storeName: "plugin",
});

export class SafeLocalStorage {
  getItem(key: string): string | null {
    return localStorage.getItem(`safe_plugin_${key}`);
  }
  setItem(key: string, value: string): void {
    localStorage.setItem(`safe_plugin_${key}`, value);
  }
  removeItem(key: string): void {
    localStorage.removeItem(`safe_plugin_${key}`);
  }
  //not a standard localStorage method, but useful
  keys(): string[] {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith("safe_plugin_")) {
        keys.push(key.substring("safe_plugin_".length));
      }
    }
    return keys;
  }

  key(index: number): string | null {
    const safeKeys = this.keys();
    return safeKeys[index] || null;
  }

  clear(): void {
    const keys = this.keys();
    for (const key of keys) this.removeItem(key);
  }

  get length(): number {
    return this.keys().length;
  }
}

export class SafeLocalPluginStorage {
  __classType = "REMOTE_REQUIRED" as const;
  async getItem<T>(key: string): Promise<T | null> {
    return await pluginStorage.getItem<T>(`safe_plugin_${key}`);
  }
  async setItem(key: string, value: DeserializedRpcValue | undefined): Promise<void> {
    await writeOpaqueLocalPluginStorage(
      pluginStorage,
      `safe_plugin_${key}`,
      value,
    );
  }
  async removeItem(key: string): Promise<void> {
    await pluginStorage.removeItem(`safe_plugin_${key}`);
  }
  async keys(): Promise<string[]> {
    const keys: string[] = [];
    await pluginStorage.iterate((value, key) => {
      if (key.startsWith("safe_plugin_")) {
        keys.push(key.substring("safe_plugin_".length));
      }
    });
    return keys;
  }
  async clear(): Promise<void> {
    const keys = await this.keys();
    for (const key of keys) await this.removeItem(key);
  }
}

export const SafeIdbFactory = {
  databases: async (): Promise<{ name: string; version: number }[]> => {
    if (!("databases" in indexedDB)) return [];
    const databases = await indexedDB.databases();
    const result: { name: string; version: number }[] = [];
    for (const db of databases) {
      if (db.name && db.name.startsWith("safe_plugin_")) {
        result.push({
          name: db.name.substring("safe_plugin_".length),
          version: db.version ?? 0,
        });
      }
    }
    return result;
  },
  deleteDatabase: (name: string): IDBOpenDBRequest => {
    return indexedDB.deleteDatabase(`safe_plugin_${name}`);
  },
  open: (name: string, version?: number): IDBOpenDBRequest => {
    return indexedDB.open(`safe_plugin_${name}`, version);
  },
  cmp: (first: string, second: string): number => {
    //well, we don't need to prefix here, as the comparison is the same
    return indexedDB.cmp(first, second);
  },
};

export const tagWhitelist = [
  "a",
  "abbr",
  "acronym",
  "address",
  "area",
  "article",
  "aside",
  "audio",
  "b",
  "bdi",
  "bdo",
  "big",
  "blink",
  "blockquote",
  "body",
  "br",
  "button",
  "canvas",
  "caption",
  "center",
  "cite",
  "code",
  "col",
  "colgroup",
  "content",
  "data",
  "datalist",
  "dd",
  "decorator",
  "del",
  "details",
  "dfn",
  "dialog",
  "dir",
  "div",
  "dl",
  "dt",
  "element",
  "em",
  "fieldset",
  "figcaption",
  "figure",
  "font",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "head",
  "header",
  "hgroup",
  "hr",
  "html",
  "i",
  "img",
  "input",
  "ins",
  "kbd",
  "label",
  "legend",
  "li",
  "main",
  "map",
  "mark",
  "marquee",
  "menu",
  "menuitem",
  "meter",
  "nav",
  "nobr",
  "ol",
  "optgroup",
  "option",
  "output",
  "p",
  "picture",
  "pre",
  "progress",
  "q",
  "rp",
  "rt",
  "ruby",
  "s",
  "samp",
  "search",
  "section",
  "select",
  "shadow",
  "slot",
  "small",
  "source",
  "spacer",
  "span",
  "strike",
  "strong",
  "style",
  "sub",
  "summary",
  "sup",
  "table",
  "tbody",
  "td",
  "template",
  "textarea",
  "tfoot",
  "th",
  "thead",
  "time",
  "tr",
  "track",
  "tt",
  "u",
  "ul",
  "var",
  "video",
  "wbr",
  "svg",
  "a",
  "altglyph",
  "altglyphdef",
  "altglyphitem",
  "animatecolor",
  "animatemotion",
  "animatetransform",
  "circle",
  "clippath",
  "defs",
  "desc",
  "ellipse",
  "enterkeyhint",
  "exportparts",
  "filter",
  "font",
  "g",
  "glyph",
  "glyphref",
  "hkern",
  "image",
  "inputmode",
  "line",
  "lineargradient",
  "marker",
  "mask",
  "metadata",
  "mpath",
  "part",
  "path",
  "pattern",
  "polygon",
  "polyline",
  "radialgradient",
  "rect",
  "stop",
  "style",
  "switch",
  "symbol",
  "text",
  "textpath",
  "title",
  "tref",
  "tspan",
  "view",
  "vkern",
];
