import { v4 } from "uuid";
import { z } from "zod";
import * as m from "src/paraglide/messages";
import {
  alertConfirm,
  alertError,
  alertNormal,
  alertWait,
} from "../../gui/alert";
import { importPreset } from "../../storage/presets/presetService";
import { SettingsMenuIndex, settingsOpen } from "../../core/stores.svelte";
import { isTauri } from "../../core/platform";
import { onOpenUrl } from "@tauri-apps/plugin-deep-link";
import { readFile } from "@tauri-apps/plugin-fs";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import { batchStorageNotifications } from "../../storage/sql/storageEvents.svelte";
import { readModule } from "../../process/modules/modules";
import { checkCharOrder } from "../order";
import { importCharacterProcess } from "./import";
import { triggerscriptSchema } from "./importTriggerSchema";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";

declare global {
  interface Window {
    /** PWA file-handling launch queue. PWA 파일 처리 실행 큐. */
    launchQueue?: {
      setConsumer: (
        callback: (params: { files?: FileSystemFileHandle[] }) => void,
      ) => void;
    };
    /** File paths opened by the Tauri shell. Tauri 셸이 연 파일 경로. */
    tauriOpenedFiles?: string[];
  }
}

const nullishOpt = <T extends z.ZodType>(schema: T) =>
  schema.nullish().transform((v) => v ?? undefined);

/** Zod schema for a legacy lorebook entry. 레거시 loreBook 엔트리의 Zod 스키마. */
const legacyLoreBookSchema = z.looseObject({
  key: z.string(),
  secondkey: z
    .string()
    .nullish()
    .transform((v) => v ?? ""),
  insertorder: z
    .number()
    .nullish()
    .transform((v) => v ?? 0),
  comment: z
    .string()
    .nullish()
    .transform((v) => v ?? ""),
  content: z
    .string()
    .nullish()
    .transform((v) => v ?? ""),
  mode: z
    .enum(["multiple", "constant", "normal", "child", "folder"])
    .nullish()
    .transform((v) => v ?? "normal"),
  alwaysActive: z
    .boolean()
    .nullish()
    .transform((v) => v ?? false),
  selective: z
    .boolean()
    .nullish()
    .transform((v) => v ?? false),
  extentions: nullishOpt(
    z.looseObject({
      risu_case_sensitive: z
        .boolean()
        .nullish()
        .transform((v) => v ?? false),
    }),
  ),
  activationPercent: nullishOpt(z.number()),
  loreCache: nullishOpt(
    z.looseObject({ key: z.string(), data: z.array(z.string()) }),
  ),
  useRegex: nullishOpt(z.boolean()),
  bookVersion: nullishOpt(z.number()),
  id: nullishOpt(z.string()),
  folder: nullishOpt(z.string()),
});

/** Zod schema for a regex custom script. 정규식 커스텀 스크립트의 Zod 스키마. */
const customScriptSchema = z.looseObject({
  comment: z
    .string()
    .nullish()
    .transform((v) => v ?? ""),
  in: z.string(),
  out: z
    .string()
    .nullish()
    .transform((v) => v ?? ""),
  type: z.string(),
  flag: nullishOpt(z.string()),
  ableFlag: nullishOpt(z.boolean()),
});

/** Zod schema for a module request rule. 모듈 요청 규칙의 Zod 스키마. */
const moduleRequestRuleSchema = z.looseObject({
  enabled: z.boolean(),
  phrases: z.array(z.string()),
  sourceModuleId: nullishOpt(z.string()),
  role: nullishOpt(z.enum(["user", "assistant", "system"])),
  lastMessages: nullishOpt(z.number()),
  matchMode: nullishOpt(z.enum(["any", "all", "all_request"])),
});

/** Zod schema for a shared module payload. 공유 모듈 페이로드의 Zod 스키마. */
const risuModuleImportSchema = z.looseObject({
  name: nullishOpt(z.string()),
  description: nullishOpt(z.string()),
  lorebook: nullishOpt(z.array(legacyLoreBookSchema)),
  regex: nullishOpt(z.array(customScriptSchema)),
  cjs: nullishOpt(z.string()),
  trigger: nullishOpt(z.array(triggerscriptSchema)),
  lowLevelAccess: nullishOpt(z.boolean()),
  hideIcon: nullishOpt(z.boolean()),
  backgroundEmbedding: nullishOpt(z.string()),
  assets: nullishOpt(
    z.array(z.tuple([z.string(), z.string(), z.string()])),
  ),
  namespace: nullishOpt(z.string()),
  customModuleToggle: nullishOpt(z.string()),
  mcp: nullishOpt(z.looseObject({ url: z.string() })),
  icon: nullishOpt(z.string()),
  folderId: nullishOpt(z.string()),
  subModel: nullishOpt(z.string()),
  subModelRequestRules: nullishOpt(z.array(moduleRequestRuleSchema)),
});

/**
 * Builds a RisuModule from a shared module payload.
 * 공유 모듈 페이로드로부터 RisuModule을 생성한다.
 *
 * @param value - Parsed payload value. 파싱된 페이로드 값.
 * @returns Module with a fresh id, null when invalid. 새 id가 있는 모듈, 잘못된 경우 null.
 */
function toImportModule(value: unknown): RisuModule | null {
  const parsed = risuModuleImportSchema.safeParse(value);
  if (!parsed.success) return null;
  const data = parsed.data;
  return {
    name: data.name ?? "",
    description: data.description ?? "",
    lorebook: data.lorebook,
    regex: data.regex,
    cjs: data.cjs,
    trigger: data.trigger,
    id: v4(),
    lowLevelAccess: data.lowLevelAccess,
    hideIcon: data.hideIcon,
    backgroundEmbedding: data.backgroundEmbedding,
    assets: data.assets,
    namespace: data.namespace,
    customModuleToggle: data.customModuleToggle,
    mcp: data.mcp,
    icon: data.icon,
    folderId: data.folderId,
    subModel: data.subModel,
    subModelRequestRules: data.subModelRequestRules,
  };
}

/**
 * Installs a module into storage and appends it to the module order.
 * 모듈을 저장소에 설치하고 모듈 순서에 추가한다.
 *
 * @param module - Module to install. 설치할 모듈.
 * @returns The created module id. 생성된 모듈 id.
 */
async function installModuleToStorage(module: RisuModule): Promise<string> {
  const sql = await getSqlStorage();
  return batchStorageNotifications(async () => {
    const created = await sql.module.create(module.name || "Untitled Module");
    const patch: Omit<RisuModule, "id"> = { ...module };
    await created.update(patch);
    const currentOrder = (await sql.setting.get("moduleOrder")) ?? [];
    if (!currentOrder.includes(created.id)) {
      await sql.setting.set("moduleOrder", [...currentOrder, created.id]);
    }
    return created.id;
  });
}

/**
 * Imports one file by name, dispatching on its extension.
 * 확장자로 분기하여 이름별 파일을 가져온다.
 *
 * @param name - File name. 파일 이름.
 * @param data - File bytes. 파일 바이트.
 */
async function importFileByName(name: string, data: Uint8Array): Promise<void> {
  if (
    name.endsWith(".charx") ||
    name.endsWith(".jpg") ||
    name.endsWith(".jpeg") ||
    name.endsWith(".png")
  ) {
    await importCharacterProcess({ name, data });
    return;
  }
  if (name.endsWith(".risupreset") || name.endsWith(".risup")) {
    await importPreset({ name, data });
    SettingsMenuIndex.set(1);
    settingsOpen.set(true);
    alertNormal(m.successImport());
    return;
  }
  if (name.endsWith("risum")) {
    const md = await readModule(Buffer.from(data));
    if (!md) return;
    md.id = v4();
    await installModuleToStorage(md);
    alertNormal(m.successImport());
    SettingsMenuIndex.set(14);
    settingsOpen.set(true);
  }
}

/**
 * Extracts a file name from a content-disposition header.
 * content-disposition 헤더에서 파일 이름을 추출한다.
 *
 * @param contentDisposition - Raw header value. 원본 헤더 값.
 * @returns Decoded file name or null. 디코드된 파일 이름 또는 null.
 */
function getFileNameFromDisposition(
  contentDisposition: string | null,
): string | null {
  if (!contentDisposition) return null;
  const pattern =
    /filename\*=UTF-8''([^"';\n]+)|filename[^;\n=]*=["']?([^"';\n]+)["']?/;
  const matches = contentDisposition.match(pattern);
  if (!matches) return null;
  if (matches[1]) return decodeURIComponent(matches[1]);
  if (matches[2]) return matches[2];
  return null;
}

/**
 * Extracts a file name from a URL path, empty string when invalid.
 * URL 경로에서 파일 이름을 추출하며 잘못된 경우 빈 문자열을 반환한다.
 *
 * @param url - Raw URL. 원본 URL.
 * @returns File name part. 파일 이름 부분.
 */
function getFileNameFromUrl(url: string): string {
  try {
    const path = new URL(url).pathname;
    return path.substring(path.lastIndexOf("/") + 1);
  } catch {
    return "";
  }
}

/**
 * Resolves the file name of a fetch response.
 * fetch 응답의 파일 이름을 해결한다.
 *
 * @param res - Fetch response. fetch 응답.
 * @returns File name. 파일 이름.
 */
function resolveResponseFileName(res: Response): string {
  return (
    getFileNameFromDisposition(res.headers.get("content-disposition")) ||
    getFileNameFromUrl(res.url)
  );
}

/**
 * Opens the RisuHub realm page for a `realm` query parameter.
 * `realm` 쿼리 매개변수에 대해 RisuHub realm 페이지를 연다.
 */
function handleRealmParam(): void {
  const realmPath = new URLSearchParams(location.search).get("realm");
  if (realmPath) {
    void import("./hub").then(({ getRealmInfo }) => getRealmInfo(realmPath));
  }
}

/**
 * Downloads and imports a character from Chub via the `charahub` parameter.
 * `charahub` 매개변수를 통해 Chub에서 캐릭터를 다운로드하여 가져온다.
 *
 * @returns "failed" on error, "done" otherwise. 오류 시 "failed", 그 외에는 "done".
 */
async function handleCharaHubParam(): Promise<"done" | "failed"> {
  const charPath = new URLSearchParams(location.search).get("charahub");
  if (!charPath) return "done";
  try {
    alertWait("Loading from Chub...");
    const url = new URL(location.href);
    url.searchParams.delete("charahub");
    window.history.pushState(null, "", url.toString());
    const chara = await fetch("https://api.chub.ai/api/characters/download", {
      method: "POST",
      body: JSON.stringify({
        format: "tavern",
        fullPath: charPath,
        version: "main",
      }),
      headers: {
        "content-type": "application/json",
      },
    });
    const img = new Uint8Array(await chara.arrayBuffer());
    await importCharacterProcess({
      name: "charahub.png",
      data: img,
    });
    return "done";
  } catch {
    void alertError(m.errors_noData());
    return "failed";
  }
}

/**
 * Fetches and imports the URL carried by an `#import=` hash.
 * `#import=` 해시가 전달하는 URL을 가져와 처리한다.
 *
 * @param hash - Raw location hash. 원본 location 해시.
 * @returns "failed" on error, "done" otherwise. 오류 시 "failed", 그 외에는 "done".
 */
async function handleImportHash(hash: string): Promise<"done" | "failed"> {
  location.hash = "";
  const url = hash.replace("#import=", "");
  try {
    const res = await fetch(url, {
      method: "GET",
    });
    const data = new Uint8Array(await res.arrayBuffer());
    await importFileByName(resolveResponseFileName(res), data);
    await checkCharOrder();
    return "done";
  } catch {
    void alertError(m.errors_noData());
    return "failed";
  }
}

/**
 * Opens the settings menu after a successful module import.
 * 모듈 가져오기 성공 후 설정 메뉴를 연다.
 */
function openModuleSettings(): void {
  alertNormal(m.successImport());
  SettingsMenuIndex.set(14);
  settingsOpen.set(true);
}

/**
 * Installs the module carried by an `#import_module=` hash.
 * `#import_module=` 해시가 전달하는 모듈을 설치한다.
 *
 * @param hash - Raw location hash. 원본 location 해시.
 * @returns "declined" when the user declines, "done" otherwise. 사용자가 거부하면 "declined", 그 외에는 "done".
 */
async function handleImportModuleHash(
  hash: string,
): Promise<"declined" | "done"> {
  const data = hash.replace("#import_module=", "");
  const text = Buffer.from(decodeURIComponent(data), "base64").toString(
    "utf-8",
  );
  const value: unknown = JSON.parse(text);
  const module = toImportModule(value);
  if (!module) {
    void alertError(m.errors_noData());
    return "done";
  }
  if (module.lowLevelAccess) {
    const conf = await alertConfirm(m.lowLevelAccessConfirm());
    if (!conf) return "declined";
  }
  await installModuleToStorage(module);
  openModuleSettings();
  return "done";
}

/**
 * Imports the preset carried by an `#import_preset=` hash.
 * `#import_preset=` 해시가 전달하는 프리셋을 가져온다.
 *
 * @param hash - Raw location hash. 원본 location 해시.
 */
async function handleImportPresetHash(hash: string): Promise<void> {
  const data = hash.replace("#import_preset=", "");
  const importData = Buffer.from(decodeURIComponent(data), "base64");
  await importPreset({
    name: "imported.risupreset",
    data: importData,
  });
  SettingsMenuIndex.set(1);
  settingsOpen.set(true);
}

/**
 * Imports a character shared through the service worker.
 * 서비스 워커를 통해 공유된 캐릭터를 가져온다.
 *
 * @returns True on success. 성공 시 true.
 */
async function handleShareCharacter(): Promise<boolean> {
  const data = await fetch("/sw/share/character");
  if (data.status !== 200) return false;
  const charx = new Uint8Array(await data.arrayBuffer());
  await importCharacterProcess({
    name: "shared.charx",
    data: charx,
  });
  return true;
}

/**
 * Imports a module shared through the service worker.
 * 서비스 워커를 통해 공유된 모듈을 가져온다.
 *
 * @returns True on success. 성공 시 true.
 */
async function handleShareModule(): Promise<boolean> {
  const data = await fetch("/sw/share/module");
  if (data.status !== 200) return false;
  const moduleBytes = new Uint8Array(await data.arrayBuffer());
  const md = await readModule(Buffer.from(moduleBytes));
  if (!md) {
    void alertError(m.errors_noData());
    return false;
  }
  md.id = v4();
  await installModuleToStorage(md);
  openModuleSettings();
  return true;
}

/**
 * Imports a preset shared through the service worker.
 * 서비스 워커를 통해 공유된 프리셋을 가져온다.
 *
 * @returns True on success. 성공 시 true.
 */
async function handleSharePreset(): Promise<boolean> {
  const data = await fetch("/sw/share/preset");
  if (data.status !== 200) return false;
  const preset = new Uint8Array(await data.arrayBuffer());
  await importPreset({
    name: "shared.risup",
    data: preset,
  });
  SettingsMenuIndex.set(1);
  settingsOpen.set(true);
  return true;
}

/**
 * Imports files launched through the PWA launch queue.
 * PWA 실행 큐를 통해 실행된 파일을 가져온다.
 *
 * @param files - Launched file handles. 실행된 파일 핸들.
 */
async function handleLaunchFiles(files: FileSystemFileHandle[]): Promise<void> {
  for (const f of files) {
    const file = await f.getFile();
    const data = new Uint8Array(await file.arrayBuffer());
    await importFileByName(f.name, data);
  }
}

/**
 * Registers the PWA launch queue consumer.
 * PWA 실행 큐 소비자를 등록한다.
 */
function setupLaunchQueue(): void {
  const launchQueue = window.launchQueue;
  if (!launchQueue) return;
  launchQueue.setConsumer((launchParams) => {
    if (launchParams.files && launchParams.files.length) {
      void handleLaunchFiles(launchParams.files);
    }
  });
}

/**
 * Imports files the Tauri shell reports as opened.
 * Tauri 셸이 열렸다고 보고하는 파일을 가져온다.
 */
async function setupTauriOpenedFiles(): Promise<void> {
  const files = window.tauriOpenedFiles;
  if (!files) return;
  for (const file of files) {
    const data = await readFile(file);
    await importFileByName(file, data);
  }
}

/**
 * Registers the Tauri deep-link handler for realm URLs.
 * realm URL에 대한 Tauri 딥 링크 핸들러를 등록한다.
 */
async function setupDeepLink(): Promise<void> {
  if (!isTauri) return;
  await onOpenUrl((urls) => {
    for (const url of urls) {
      const splited = url.split("/");
      const id = splited[splited.length - 1];
      const type = splited[splited.length - 2];
      if (type === "realm") {
        void import("./hub").then(({ downloadRisuHub }) =>
          downloadRisuHub(id),
        );
      }
    }
  });
}

/** Hash dispatch result. 해시 디스패치 결과. */
type HashDispatch = { value: false | null | undefined; stop: boolean };

/**
 * Dispatches the `#import=` family of hashes.
 * `#import=` 계열 해시를 디스패치한다.
 *
 * @param hash - Raw location hash. 원본 location 해시.
 * @returns Dispatch result, null for other hashes. 디스패치 결과, 기타 해시면 null.
 */
async function dispatchImportHash(hash: string): Promise<HashDispatch | null> {
  if (hash.startsWith("#import=")) {
    const failed = (await handleImportHash(hash)) === "failed";
    return failed
      ? { value: null, stop: true }
      : { value: undefined, stop: false };
  }
  if (hash.startsWith("#import_module=")) {
    const declined = (await handleImportModuleHash(hash)) === "declined";
    return declined
      ? { value: false, stop: true }
      : { value: undefined, stop: true };
  }
  if (hash.startsWith("#import_preset=")) {
    await handleImportPresetHash(hash);
    return { value: undefined, stop: true };
  }
  return null;
}

/**
 * Dispatches the `#share_` family of hashes.
 * `#share_` 계열 해시를 디스패치한다.
 *
 * @param hash - Raw location hash. 원본 location 해시.
 * @returns "stop" when the flow must stop, "continue" otherwise. 흐름을 멈춰야 하면 "stop", 그 외에는 "continue".
 */
async function dispatchShareHash(hash: string): Promise<"stop" | "continue"> {
  if (hash.startsWith("#share_character")) {
    return (await handleShareCharacter()) ? "continue" : "stop";
  }
  if (hash.startsWith("#share_module")) {
    return (await handleShareModule()) ? "continue" : "stop";
  }
  if (hash.startsWith("#share_preset")) {
    return (await handleSharePreset()) ? "continue" : "stop";
  }
  return "continue";
}

/**
 * Runs the whole URL/hash driven import flow.
 * URL/해시 기반 가져오기 흐름 전체를 실행한다.
 *
 * @returns `null` or `false` early-exit markers. 조기 종료 마커 `null` 또는 `false`.
 */
export async function runCharacterUrlImport(): Promise<void | false | null> {
  handleRealmParam();
  if ((await handleCharaHubParam()) === "failed") return null;

  const hash = location.hash;
  const importStop = await dispatchImportHash(hash);
  if (importStop && importStop.stop) return importStop.value;
  const shareResult = await dispatchShareHash(hash);
  if (shareResult === "stop") return;

  setupLaunchQueue();
  await setupTauriOpenedFiles();
  await setupDeepLink();
}