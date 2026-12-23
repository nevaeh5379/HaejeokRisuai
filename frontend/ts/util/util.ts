import { endsWithCompletionPunctuation } from "@risuai/chat-core/finalization.ts";
import { writable, type Writable } from "svelte/store";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import type { Message } from "@risuai/protocol/domain/database.ts";

import { activeSelection } from "../storage/sql/activeSelection.svelte";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { onStorageChanged } from "../storage/sql/storageEvents.svelte";
import type { PersonaFields } from "@risuai/protocol/domain/persona.ts";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { open } from "@tauri-apps/plugin-dialog";
import { readFile } from "@tauri-apps/plugin-fs";
import { basename } from "@tauri-apps/api/path";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { isIOS, isTauri } from "src/ts/core/platform";
import { hasKnownMimeType } from "../media/mimeType";
import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";
import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";

export { TagList, searchTagList } from "./tagList";
export { languageCodes } from "./languageCodes";
export { parseToggleSyntax } from "./sidebarToggle";
export type {
  sidebarToggle,
  sidebarToggleGroup,
  sidebarToggleGroupEnd,
} from "./sidebarToggle";
const appWindow = isTauri ? getCurrentWebviewWindow() : null;

async function readActivePersonaDirect(
  storage?: ISqlStorage,
): Promise<PersonaFields | null> {
  const sql = storage ?? (await getSqlStorage());
  const active = await sql.persona.active.get();
  if (active) return active.get();
  const first = await sql.persona.list(
    { offset: 0, limit: 1 },
    "name",
    "icon",
    "personaPrompt",
    "note",
    "largePortrait",
  );
  return first[0] ?? null;
}

async function readPersonaByIdDirect(
  id: string,
  storage?: ISqlStorage,
): Promise<PersonaFields | null> {
  const sql = storage ?? (await getSqlStorage());
  try {
    return await sql.persona.read(id);
  } catch {
    return null;
  }
}

async function readActivePresetFieldsDirect<K extends keyof PresetFields>(
  keys: readonly [K, ...K[]],
  storage?: ISqlStorage,
): Promise<(Pick<PresetFields, K> & { id: string }) | null> {
  const sql = storage ?? (await getSqlStorage());
  const active = await sql.preset.active.get();
  if (active) {
    const fields = await active.get(...keys);
    return { ...fields, id: active.id };
  }
  const first = await sql.preset.list({ offset: 0, limit: 1 });
  if (first.length === 0) return null;
  const fields = await sql.preset.read(first[0].id, ...keys);
  return { ...fields, id: first[0].id };
}

export interface Messagec extends Message {
  index: number;
}

export function messageForm(arg: Message[], loadPages: number) {
  function reformatContent(data: string) {
    return data.trim();
  }

  const a: Messagec[] = [];
  for (let i = 0; i < arg.length; i++) {
    const m = arg[i];
    a.unshift({
      role: m.role,
      data: reformatContent(m.data),
      index: i,
      saying: m.saying,
      chatId: m.chatId ?? "none",
      generationInfo: m.generationInfo,
    });
  }
  return a.slice(0, loadPages);
}

export function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function checkNullish(data: unknown) {
  return data === undefined || data === null;
}

export async function selectSingleFile(ext: string[]) {
  const v = await selectFileByDom(ext, "single");
  const file = v?.[0];
  if (!file) return null;

  return { name: file.name, data: await readFileAsUint8Array(file) };
}

export async function selectMultipleFile(ext: string[]) {
  if (!isTauri) {
    const v = await selectFileByDom(ext, "multiple");
    if (!v) return [];
    const arr: { name: string; data: Uint8Array }[] = [];
    for (const file of v) {
      arr.push({ name: file.name, data: await readFileAsUint8Array(file) });
    }

    return arr;
  }

  const selected = await open({
    filters: [
      {
        name: ext.join(", "),
        extensions: ext,
      },
    ],
    multiple: true,
  });
  if (!Array.isArray(selected)) return null;
  const arr: { name: string; data: Uint8Array }[] = [];
  for (const file of selected) {
    arr.push({ name: await basename(file), data: await readFile(file) });
  }

  return arr;
}

export const replacePlaceholders = async (
  msg: string,
  name: string,
  target?: ChatExecutionTarget,
) => {
  const userName = await getUserName(target);
  return msg
    .replace(/({{char}})|({{Char}})|(<Char>)|(<char>)/gi, name)
    .replace(/({{user}})|({{User}})|(<User>)|(<user>)/gi, userName)
    .replace(/(\{\{((set)|(get))var::.+?\}\})/gu, "");
};

export async function checkPersonaBinded(target?: ChatExecutionTarget) {
  try {
    const activeChatId = activeSelection.chatId;
    if (target && target.chatId !== activeChatId) return null;
    const chatId = target?.chatId ?? activeChatId;
    if (!chatId) return null;
    const sql = await getSqlStorage();
    const chat = await sql.chat.read(chatId, "bindedPersona");
    if (!chat.bindedPersona) return null;

    return await readPersonaByIdDirect(chat.bindedPersona, sql);
  } catch {
    return null;
  }
}

export async function getUserName(target?: ChatExecutionTarget) {
  const bindedPersona = await checkPersonaBinded(target);
  if (bindedPersona) return bindedPersona.name;

  return (await readActivePersonaDirect())?.name ?? "User";
}

export async function getUserIcon(target?: ChatExecutionTarget) {
  const bindedPersona = await checkPersonaBinded(target);
  if (bindedPersona) return bindedPersona.icon;

  return (await readActivePersonaDirect())?.icon ?? "";
}

export async function getPersonaPrompt(target?: ChatExecutionTarget) {
  const bindedPersona = await checkPersonaBinded(target);
  if (bindedPersona) return bindedPersona.personaPrompt;

  return (await readActivePersonaDirect())?.personaPrompt ?? "";
}

export async function getUserIconProtrait(target?: ChatExecutionTarget) {
  try {
    const bindedPersona = await checkPersonaBinded(target);
    if (bindedPersona) return bindedPersona.largePortrait;

    return (await readActivePersonaDirect())?.largePortrait ?? false;
  } catch {
    return false;
  }
}

let cachedAllowAllExtensionFiles: boolean | null = null;
let allowAllExtensionFilesLoad: Promise<boolean> | null = null;

/**
 * Refreshes the cached `allowAllExtentionFiles` setting in the background so
 * `selectFileByDom` can trigger the file picker synchronously within the user
 * activation turn.
 * `selectFileByDom`이 사용자 제스처(user activation) 턴 안에서 동기적으로 파일
 * 선택기를 열 수 있도록 `allowAllExtentionFiles` 설정 캐시를 백그라운드에서 갱신함.
 *
 * @returns Whether all file extensions are allowed. 모든 파일 확장자 허용 여부.
 */
async function primeAllowAllExtensionFiles(): Promise<boolean> {
  if (allowAllExtensionFilesLoad) return allowAllExtensionFilesLoad;

  const load = (async () => {
    try {
      const sql = await getSqlStorage();
      const value = (await sql.setting.get("allowAllExtentionFiles")) ?? false;
      cachedAllowAllExtensionFiles = value;
      return value;
    } catch {
      return cachedAllowAllExtensionFiles ?? false;
    } finally {
      allowAllExtensionFilesLoad = null;
    }
  })();

  allowAllExtensionFilesLoad = load;
  return load;
}

onStorageChanged("setting", (changedKey) => {
  if (!changedKey || changedKey === "allowAllExtentionFiles") {
    cachedAllowAllExtensionFiles = null;
    void primeAllowAllExtensionFiles();
  }
});

/**
 * Configures the `accept` attribute on a file input element for the requested
 * extensions while keeping custom formats selectable on Android pickers.
 * 안드로이드 파일 선택기에서 커스텀 형식을 선택할 수 있도록 유지하면서
 * 요청된 확장자에 맞게 파일 입력 요소의 `accept` 속성을 설정함.
 *
 * @param fileInput - Target file input element. 대상 파일 입력 요소.
 * @param allowedExtensions - Allowed lowercase file extensions. 허용할 소문자 확장자 목록.
 * @param acceptAll - Whether all file types should be accepted. 모든 파일 형식 허용 여부.
 */
function applyFileInputAccept(
  fileInput: HTMLInputElement,
  allowedExtensions: string[],
  acceptAll: boolean,
): void {
  if (acceptAll) {
    // An empty accept filter means "all files". The literal "*" is not a
    // valid HTML accept token and Android WebView may pass it through as an
    // unusable MIME filter to the system document picker.
    fileInput.removeAttribute("accept");
    return;
  }

  if (!allowedExtensions.length) return;

  // Custom formats (e.g. .risum, .charx, .risupreset) have no system
  // MIME mapping. Android file pickers drop unknown extensions from
  // the accept filter, so a list like "json, lorebook, risum, charx"
  // degrades to "application/json" and hides every custom file. When
  // any extension is unknown, drop the filter entirely to show all
  // files; the change handler below still filters by extension.
  const allKnown = allowedExtensions.every((ext) => hasKnownMimeType(ext));
  if (!allKnown) {
    fileInput.removeAttribute("accept");
    return;
  }

  fileInput.accept = allowedExtensions.map((ext) => `.${ext}`).join(",");
}

export function selectFileByDom(
  allowedExtensions: string[],
  multiple: "multiple" | "single" = "single",
): Promise<null | File[]> {
  const allowAllExtensionFiles = cachedAllowAllExtensionFiles ?? false;
  if (cachedAllowAllExtensionFiles === null) {
    void primeAllowAllExtensionFiles();
  }

  return new Promise<null | File[]>((resolve) => {
    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.multiple = multiple === "multiple";
    const acceptAll =
      allowAllExtensionFiles || isIOS() || allowedExtensions[0] === "*";
    applyFileInputAccept(fileInput, allowedExtensions, acceptAll);

    let settled = false;
    const finish = (files: File[]) => {
      if (settled) return;
      settled = true;
      fileInput.remove();
      resolve(files);
    };

    fileInput.addEventListener("change", () => {
      const fileList = fileInput.files;
      if (!fileList || fileList.length === 0) {
        finish([]);
        return;
      }

      const files = acceptAll
        ? Array.from(fileList)
        : Array.from(fileList).filter((file) => {
            const fileExtension =
              file.name.split(".").pop()?.toLowerCase() ?? "";
            return allowedExtensions.includes(fileExtension);
          });

      finish(files);
    });

    fileInput.addEventListener("cancel", () => {
      finish([]);
    });

    document.body.appendChild(fileInput);
    fileInput.click();
    fileInput.style.display = "none"; // Hide the file input element
  });
}

function readFileAsUint8Array(file: File) {
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = (event) => {
      const buffer = event.target?.result;
      if (buffer instanceof ArrayBuffer) {
        resolve(new Uint8Array(buffer));
        return;
      }
      resolve(new Uint8Array());
    };

    reader.onerror = () => {
      reject(new Error("Failed to read file", { cause: reader.error }));
    };

    reader.readAsArrayBuffer(file);
  });
}

export async function changeFullscreen() {
  if (!appWindow) return;
  const sql = await getSqlStorage();
  const fullScreen = (await sql.setting.get("fullScreen")) ?? false;
  const isFull = await appWindow.isFullscreen();
  if (fullScreen && !isFull) await appWindow.setFullscreen(true);

  if (!fullScreen && isFull) await appWindow.setFullscreen(false);
}

export async function getCustomBackground(
  background: string | null | undefined,
) {
  if (!background || background.length < 2) return "";

  const { getCharImage } = await import("../character/image");
  const filesrc = await getCharImage(background, "plain");
  return `background: url("${filesrc}"); background-size: cover;`;
}

export async function getAuthorNoteDefaultText() {
  const preset = await readActivePresetFieldsDirect(["promptTemplate"]);
  const template = preset?.promptTemplate;
  if (!template) return "";

  for (const v of template) {
    if (v.type === "authornote") return v.defaultText ?? "";
  }

  return "";
}

export async function encryptBuffer(data: Uint8Array, keys: string) {
  // hash the key to get a fixed length key value
  const keyArray = await window.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(keys),
  );

  const key = await window.crypto.subtle.importKey(
    "raw",
    keyArray,
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );

  // use web crypto api to encrypt the data
  const result = await window.crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: new Uint8Array(12),
    },
    key,
    asBuffer(data),
  );

  return result;
}

export async function decryptBuffer(data: Uint8Array, keys: string) {
  // hash the key to get a fixed length key value
  const keyArray = await window.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(keys),
  );

  const key = await window.crypto.subtle.importKey(
    "raw",
    keyArray,
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );

  // use web crypto api to encrypt the data
  const result = await window.crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: new Uint8Array(12),
    },
    key,
    asBuffer(data),
  );

  return result;
}

export function toState<T>(t: T): Writable<T> {
  return writable(t);
}

export function BufferToText(data: Uint8Array) {
  return new TextDecoder().decode(data);
}

export function encodeMultilangString(data: { [code: string]: string }) {
  let result = "";
  if (data.xx) result = data.xx;

  for (const key in data) result = `${result}\n# \`${key}\`\n${data[key]}`;

  return result;
}

export function parseMultilangString(data: string) {
  const result: { [code: string]: string } = {};
  const regex = /# `(.+?)`\n([\s\S]+?)(?=\n# `|$)/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(data)) !== null) {
    if (m.index === regex.lastIndex) regex.lastIndex++;

    result[m[1]] = m[2];
  }
  result.xx = data.replace(regex, "");
  return result;
}

export const toLangName = (code: string) => {
  try {
    switch (code) {
      case "xx": {
        //Special case for unknown language
        return "Unknown Language";
      }
      default: {
        return new Intl.DisplayNames([code, "en"], { type: "language" }).of(
          code,
        );
      }
    }
  } catch {
    return code;
  }
};

export const capitalize = (s: string) => {
  return s.charAt(0).toUpperCase() + s.slice(1);
};

export function blobToUint8Array(data: Blob) {
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else reject(new Error("reader.result is not ArrayBuffer"));
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error("FileReader failed"));
    };
    reader.readAsArrayBuffer(data);
  });
}

export function sfc32(a: number, b: number, c: number, d: number) {
  const state = new Int32Array([a, b, c, d]);
  return function () {
    const t = Math.imul(state[0] + state[1] + state[3], 1);
    state[3] += 1;
    state[0] = state[1] ^ (state[1] >>> 9);
    state[1] = state[2] + (state[2] << 3);
    state[2] = (state[2] << 21) | (state[2] >>> 11);
    state[2] += t;
    return (t >>> 0) / 4294967296;
  };
}

export function uuidtoNumber(uuid: string) {
  let result = 0;
  for (let i = 0; i < uuid.length; i++) result += uuid.charCodeAt(i);

  return result;
}

export function isLastCharPunctuation(s: string) {
  return endsWithCompletionPunctuation(s);
}

export function trimUntilPunctuation(s: string) {
  let result = s;
  while (result.length > 0 && !isLastCharPunctuation(result)) {
    result = result.slice(0, -1);
  }

  return result;
}

/**
 * Appends `lastPath` to the provided base URL.
 * 기준 URL에 `lastPath`를 이어 붙임.
 *
 * @param url - Base URL. 기준 URL.
 * @param lastPath - Path segment to append. 이어 붙일 경로.
 * @returns Combined URL string. 결합된 URL 문자열.
 */
export function appendLastPath(url: string, lastPath: string) {
  // Remove trailing slash from url if exists
  const baseUrl = url.replace(/\/$/, "");

  // Remove leading slash from lastPath if exists
  const cleanPath = lastPath.replace(/^\//, "");

  // Concat the url and lastPath
  return baseUrl + "/" + cleanPath;
}

/**
 * Returns the markdown wrapping pair for an element node name, if any.
 * 요소 노드 이름에 해당하는 마크다운 래핑 쌍을 반환함. 없으면 `null`.
 */
function markdownWrapForNodeName(
  nodeName: string,
): readonly [string, string] | null {
  switch (nodeName) {
    case "DEL":
      return ["~", "~"];
    case "STRONG":
    case "B":
      return ["**", "**"];
    case "EM":
    case "I":
      return ["*", "*"];
    default:
      return null;
  }
}

/**
 * Converts one element child node into its plain-text sentence part.
 * 요소 자식 노드 하나를 일반 텍스트 문장 부분으로 변환함.
 */
function elementChildToSentence(child: Node): string {
  const style = child instanceof HTMLElement ? child.style.cssText : "";
  // If a child has a style it's not for a markdown formatting
  if (style !== "") return getNodetextToSentence(child);

  // convert HTML elements to markdown format
  const inner = getNodetextToSentence(child);
  const wrap = markdownWrapForNodeName(child.nodeName);
  if (wrap) return wrap[0] + inner + wrap[1];
  return inner;
}

export function getNodetextToSentence(node: Node): string {
  let result = "";
  for (const child of node.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) result += child.textContent;
    else if (child.nodeType === Node.ELEMENT_NODE) {
      if (child.nodeName === "BR") result += "\n";
      else result += elementChildToSentence(child);
    }
  }

  return result;
}

export const isKnownUri = (uri: string) => {
  return (
    uri.startsWith("http://") ||
    uri.startsWith("https://") ||
    uri.startsWith("ccdefault:") ||
    uri.startsWith("embeded://")
  );
};

export function parseKeyValue(template: string) {
  try {
    if (!template) return [];

    const keyValue: [string, string][] = [];

    for (const line of template.split("\n")) {
      const separatorIndex = line.indexOf("=");
      if (separatorIndex <= 0) continue;
      const key = line.slice(0, separatorIndex);
      const value = line.slice(separatorIndex + 1);
      keyValue.push([key, value]);
    }

    return keyValue;
  } catch {
    return [];
  }
}

/**
 * Finds the first value for `targetKey` in a `key=value` newline-delimited template
 * without allocating intermediate line or tuple arrays.
 * 줄바꿈으로 구분된 `key=value` 템플릿에서 중간 배열이나 튜플 할당 없이
 * `targetKey`에 해당하는 첫 번째 값을 찾아 반환함.
 *
 * @param template - Newline-delimited `key=value` template string. 줄바꿈으로 구분된 `key=value` 템플릿 문자열.
 * @param targetKey - Key to look up. 찾을 키.
 * @returns Matching value string, or `undefined` if not found. 일치하는 값 문자열, 없으면 `undefined`.
 */
export function findKeyValue(
  template: string,
  targetKey: string,
): string | undefined {
  if (!template || !targetKey) return undefined;
  const keyLen = targetKey.length;
  const len = template.length;
  let lineStart = 0;

  while (lineStart <= len) {
    let lineEnd = template.indexOf("\n", lineStart);
    if (lineEnd === -1) lineEnd = len;

    const eqIndex = template.indexOf("=", lineStart);
    if (
      eqIndex > lineStart &&
      eqIndex < lineEnd &&
      eqIndex - lineStart === keyLen &&
      template.startsWith(targetKey, lineStart)
    ) {
      return template.slice(eqIndex + 1, lineEnd);
    }

    if (lineEnd === len) break;
    lineStart = lineEnd + 1;
  }

  return undefined;
}

export const sortableOptions = {
  delay: 300, // time in milliseconds to define when the sorting should start
  delayOnTouchOnly: true,
  filter: ".no-sort",
  onMove: (event: { related: { className: string } }) => {
    return event.related.className.indexOf("no-sort") === -1;
  },
} as const;

export function pickHashRand(cid: number, word: string) {
  let hashAddress = 5515;
  const rand = (word: string) => {
    for (let counter = 0; counter < word.length; counter++) {
      hashAddress = (hashAddress << 5) + hashAddress + word.charCodeAt(counter);
    }

    return hashAddress;
  };
  const randF = sfc32(rand(word), rand(word), rand(word), rand(word));
  const v = cid % 1000;
  for (let i = 0; i < v; i++) randF();

  return randF();
}

export async function replaceAsync(
  string: string,
  regexp: RegExp,
  replacerFunction: (...args: string[]) => Promise<string>,
) {
  const replacements = await Promise.all(
    Array.from(string.matchAll(regexp), (match) => replacerFunction(...match)),
  );
  let i = 0;
  return string.replace(regexp, () => replacements[i++]);
}

/**
 * Simplified JSON-schema shape produced by simplifySchema.
 * simplifySchema가 생성하는 단순화된 JSON 스키마 형태.
 */
interface SimplifiedSchema {
  type?: string;
  properties?: { [key: string]: SimplifiedSchema };
  required?: string[];
  items?: SimplifiedSchema;
  enum?: JsonValue[];
  format?: string;
  nullable?: boolean;
  maxLength?: number;
  minLength?: number;
  minProperties?: number;
  maxProperties?: number;
  description?: string;
  anyOf?: SimplifiedSchema[];
}

/**
 * Collapses a ["null", "x"] type union into a single raw type plus nullable.
 * ["null", "x"] 타입 유니언을 단일 원시 타입과 nullable로 접음.
 */
function resolvedSchemaType(type: JsonValue | undefined): {
  type: string | undefined;
  nullable: boolean;
} {
  if (Array.isArray(type)) {
    const nullable = type.some((item) => item === "null");
    for (const item of type) {
      if (item !== "null" && typeof item === "string") {
        return { type: item, nullable };
      }
    }
    return { type: undefined, nullable };
  }
  if (typeof type === "string") return { type, nullable: false };
  return { type: undefined, nullable: false };
}

/**
 * Reads an optional number field from a parsed schema object.
 * 파싱된 스키마 객체에서 선택적 숫자 필드를 읽음.
 */
function numberField(value: JsonValue | undefined): number | undefined {
  return typeof value === "number" ? value : undefined;
}

/**
 * Reads a string-array field, returning undefined when an item is not a string.
 * 문자열 배열 필드를 읽되, 문자열이 아닌 항목이 있으면 undefined를 반환함.
 */
function stringListField(value: JsonValue | undefined): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return undefined;
    items.push(item);
  }
  return items;
}

/**
 * Simplifies one nested schema node, returning undefined for invalid nodes.
 * 하나의 중첩된 스키마 노드를 단순화하며 잘못된 노드는 undefined를 반환함.
 */
function simplifySchemaChild(
  value: JsonValue | undefined,
): SimplifiedSchema | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const parsed = parseJsonObject(value);
  if (parsed === null) return undefined;
  return simplifySchemaObjectBody(parsed);
}

/**
 * Copies simplified child schemas into the object result properties.
 * 객체 결과의 properties에 단순화된 자식 스키마를 복사함.
 */
function copySimplifiedProperties(
  result: SimplifiedSchema,
  schema: JsonObject,
): void {
  const properties = schema.properties;
  if (
    !properties ||
    typeof properties !== "object" ||
    Array.isArray(properties)
  ) {
    return;
  }
  for (const key in properties) {
    const child = simplifySchemaChild(properties[key]);
    const target: { [key: string]: SimplifiedSchema } =
      result.properties ?? {};
    result.properties = target;
    if (child) target[key] = child;
  }
}

/**
 * Applies object-only fields (properties and required) to the result.
 * 객체 전용 필드(properties와 required)를 결과에 적용함.
 */
function applyObjectFields(
  result: SimplifiedSchema,
  schema: JsonObject,
  rawType: string | undefined,
): void {
  if (rawType !== "object") return;
  result.properties = {};
  copySimplifiedProperties(result, schema);
  const required = stringListField(schema.required);
  if (required && required.length > 0) result.required = required;
}

/**
 * Applies array-only fields (items) to the result.
 * 배열 전용 필드(items)를 결과에 적용함.
 */
function applyArrayField(
  result: SimplifiedSchema,
  schema: JsonObject,
  rawType: string | undefined,
): void {
  if (rawType !== "array") return;
  const items = simplifySchemaChild(schema.items);
  if (items) result.items = items;
}

/**
 * Applies string-only fields (enum and format) to the result.
 * 문자열 전용 필드(enum과 format)를 결과에 적용함.
 */
function applyStringFields(
  result: SimplifiedSchema,
  schema: JsonObject,
  rawType: string | undefined,
): void {
  if (rawType !== "string") return;
  const enumValues = schema.enum;
  if (Array.isArray(enumValues) && enumValues.length > 0) {
    result.enum = enumValues;
  }
  const format = schema.format;
  if (typeof format === "string" && format) result.format = format;
}

/**
 * Applies type-independent fields (nullable, sizes, description).
 * 타입과 무관한 필드(nullable, 크기, 설명)를 적용함.
 */
function applyCommonFields(
  result: SimplifiedSchema,
  schema: JsonObject,
  typeNullable: boolean,
): void {
  if (typeNullable || schema.nullable) result.nullable = true;
  const maxLength = numberField(schema.maxLength);
  if (maxLength !== undefined) result.maxLength = maxLength;
  const minLength = numberField(schema.minLength);
  if (minLength !== undefined) result.minLength = minLength;
  const minProperties = numberField(schema.minProperties);
  if (minProperties !== undefined) result.minProperties = minProperties;
  const maxProperties = numberField(schema.maxProperties);
  if (maxProperties !== undefined) result.maxProperties = maxProperties;
  const description = schema.description;
  if (typeof description === "string" && description) {
    result.description = description;
  }
}

/**
 * Applies anyOf subschemas to the result.
 * anyOf 하위 스키마를 결과에 적용함.
 */
function applyAnyOfField(result: SimplifiedSchema, schema: JsonObject): void {
  const anyOf = schema.anyOf;
  if (!Array.isArray(anyOf) || anyOf.length === 0) return;
  console.log("anyOf", anyOf);
  const simplified: SimplifiedSchema[] = [];
  for (const item of anyOf) {
    const child = simplifySchemaChild(item);
    if (child) simplified.push(child);
  }
  result.anyOf = simplified;
}

/**
 * Simplifies a parsed schema object by applying every field group.
 * 파싱된 스키마 객체에 모든 필드 그룹을 적용해 단순화함.
 */
function simplifySchemaObjectBody(schema: JsonObject): SimplifiedSchema {
  const resolved = resolvedSchemaType(schema.type);
  const rawType = resolved.type;
  const result: SimplifiedSchema = {};
  if (rawType) result.type = rawType.toLowerCase();
  applyObjectFields(result, schema, rawType);
  applyArrayField(result, schema, rawType);
  applyStringFields(result, schema, rawType);
  applyCommonFields(result, schema, resolved.nullable);
  applyAnyOfField(result, schema);
  return result;
}

export function simplifySchema(
  schema: unknown,
  args: {
    upperType?: boolean;
  } = {},
) {
  void args; // The legacy options bag is accepted but never read.
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    console.error("Schema is not an object", schema);
    return schema;
  }

  const parsed = parseJsonObject(schema);
  if (parsed === null) {
    console.error("Schema is not an object", schema);
    return schema;
  }

  console.log("schema", schema);
  return simplifySchemaObjectBody(parsed);
}

export const prebuiltAssetCommand = `
<Image Tag Instruction>Insert HTML image tags between paragraphs based on context.
Set src as keywords from the list below that matches current character, outfit, situation sentiment and etc.
print as many different images as possible. Use only available keywords.
if there are no matching keywords, try to put clostest matching image src.
try to put at least 1 image per output.
<keywords>{{join::{{chardisplayasset}}::,}}</keywords>
Example: <img src="{{ele::{{chardisplayasset}}::0}}">
<Image Tag Instruction>
`;

export const jsonOutputTrimmer = (data: string) => {
  let result = data.replace(/<Thoughts>(.+?)<\/Thoughts>/gms, "").trim();
  if (result.startsWith("```json") && result.endsWith("```")) {
    result = result.slice(7, -3).trim();
  }

  return result.trim();
};

export function asBuffer(
  arr: Uint8Array<ArrayBufferLike>,
): Uint8Array<ArrayBuffer>;
export function asBuffer(arr: ArrayBufferLike): ArrayBuffer;

export function asBuffer(
  arr: Uint8Array<ArrayBufferLike> | ArrayBufferLike,
): Uint8Array<ArrayBuffer> | ArrayBuffer {
  if (arr instanceof Uint8Array) {
    return new Uint8Array(arr);
  }
  if (arr instanceof ArrayBuffer) {
    return arr;
  }
  return new Uint8Array(new Uint8Array(arr));
}

/**
 * Semaphore: Concurrency control mechanism
 *
 * Limits the number of operations that can run simultaneously.
 * When max concurrent operations are running, new operations wait in queue.
 *
 * Example: If max=3, only 3 asset saves can run at once.
 * The 4th save waits until one of the first 3 completes.
 */
export class Semaphore {
  private available: number;
  private readonly max: number;
  private waiting: Array<() => void> = [];

  constructor(max: number) {
    this.available = max;
    this.max = max;
  }

  async acquire(): Promise<void> {
    if (this.available > 0) {
      this.available -= 1;
      return;
    }
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  release(): void {
    const next = this.waiting.shift();
    if (next) {
      next();
      return;
    }
    if (this.available < this.max) this.available += 1;
  }
}

export {
  openKeypairStoreDB,
  saveKeypairStore,
  getKeypairStore,
} from "@risuai/storage-remote/keypairStore";

export function base64url(source: Uint8Array | ArrayBuffer): string {
  const bytes = source instanceof ArrayBuffer ? new Uint8Array(source) : source;
  const encodedSource = btoa(String.fromCharCode.apply(null, [...bytes]))
    .replace(/=+$/, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
  return encodedSource;
}
