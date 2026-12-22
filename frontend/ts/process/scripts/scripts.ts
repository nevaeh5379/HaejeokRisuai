import { z } from "zod";
import { readNote } from "../../chat/authorNote";
import { activeSelection } from "../../storage/sql/activeSelection.svelte";
import { InFlightGroup } from "../../storage/sql/inFlight";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import { onStorageChanged } from "../../storage/sql/storageEvents.svelte";
import { displayController } from "../../chatRender";
import type { RisuModule } from "../../../../shared/protocol/domain/modules.ts";
import {
  CHARACTER_KEYS,
  type CharacterFields,
} from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type {
  customscript,
  groupChat,
} from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";

import { downloadFile } from "../../core/globalApi.svelte";
import { alertError, alertNormal } from "../../gui/alert";
import * as m from "src/paraglide/messages";
import { selectSingleFile } from "../../util/util";
import {
  loadChatVarTarget,
  type ChatVarTarget,
} from "../../parser/chatVar.svelte";
import {
  type CbsConditions,
  risuChatParser as risuChatParserOrg,
  type simpleCharacterArgument,
} from "../../parser/parser.svelte";
import {
  collectModuleAssets,
  collectModuleRegexScripts,
  getModuleRegexScripts,
  getModules,
} from "../modules/modules";
import { parseCustomScriptArray } from "../modules/moduleParsing";
import { runLuaEditTrigger } from "../lua";
import { pluginV2 } from "../../plugins/plugins.svelte";
import { displayAllowList } from "./triggerAllowLists";
import { runTrigger } from "./triggers";
import { RegexCompileCache } from "./regexCompileCache";
import {
  executeScript,
  parseScripts,
  type ScriptMode,
  type ScriptRunState,
} from "./scriptExecution";
import {
  applyDynamicAssetStage,
  clearBestMatchCache,
  type ModuleRoom,
} from "./scriptAssets";

export type { ScriptMode } from "./scriptExecution";

type ScriptStorage = Awaited<ReturnType<typeof getSqlStorage>>;

function makeReadKeys<K extends string>(
  first: K,
  rest: readonly K[],
): [K, ...K[]] {
  return [first, ...rest];
}

const ALL_CHARACTER_READ_KEYS = makeReadKeys<keyof CharacterFields>(
  "type",
  CHARACTER_KEYS,
);
const CHAT_READ_KEYS: [keyof ChatFields, ...(keyof ChatFields)[]] = [
  "id", "characterId", "position", "lastDate", "activeBranchId", "note",
  "globalAuthorNoteId", "name", "localLore", "sdData", "supaMemoryData",
  "hypaV2Data", "lastMemory", "suggestMessages", "isStreaming",
  "activeStreamingDisplayOptimizationMode", "scriptstate", "modules",
  "bindedPersona", "fmIndex", "hypaV3Data", "folderId", "bookmarks",
  "useLocallySetGlobalVariables", "GLGlobalVariables", "onboardingDone",
  "btwSessions", "activeBtwSessionId",
];

/**
 * Preloaded SQL context shared across repeated `processScript` / `processScriptFull`
 * calls within a single prompt build or streaming turn to avoid redundant RPC round-trips.
 * 단일 프롬프트 생성이나 스트리밍 턴 안에서 반복되는 `processScript` / `processScriptFull`
 * 호출 간에 공유하여 중복 RPC 왕복을 막는 사전 로드 SQL 컨텍스트.
 */
export interface ScriptExecutionContext {
  authorNoteContent?: string;
  moduleCharacter?: Pick<CharacterFields, "modules">;
  moduleChat?: Pick<ChatFields, "modules" | "bindedPersona">;
  presetRegex?: customscript[];
  preloadedModules?: RisuModule[];
  moduleRegexScripts?: customscript[];
  moduleAssets?: [string, string, string][];
}

function loadSelectedNoteChat(
  sql: ScriptStorage,
  selectedChatId: string | undefined,
  chatTarget: ChatExecutionTarget | undefined,
) {
  if (!selectedChatId) return Promise.resolve(undefined);
  if (chatTarget && selectedChatId !== chatTarget.chatId) {
    return Promise.resolve(undefined);
  }
  if (chatTarget?.authorNoteContent !== undefined) {
    return Promise.resolve(undefined);
  }
  return sql.chat
    .read(selectedChatId, "id", "note", "globalAuthorNoteId")
    .catch(() => undefined);
}

function loadSelectedModuleCharacter(
  sql: ScriptStorage,
  selectedChaId: string | undefined,
  selectedChatId: string | undefined,
) {
  if (!selectedChaId || !selectedChatId) return Promise.resolve(undefined);
  return sql.character.read(selectedChaId, "modules").catch(() => undefined);
}

function loadSelectedModuleChat(
  sql: ScriptStorage,
  selectedChaId: string | undefined,
  selectedChatId: string | undefined,
) {
  if (!selectedChaId || !selectedChatId) return Promise.resolve(undefined);
  return sql.chat
    .read(selectedChatId, "modules", "bindedPersona")
    .catch(() => undefined);
}

async function resolveActivePresetId(
  sql: ScriptStorage,
  activePreset: Awaited<ReturnType<ScriptStorage["preset"]["active"]["get"]>>,
): Promise<string | null> {
  if (activePreset) return activePreset.id;
  const list = await sql.preset.list({ offset: 0, limit: 1 });
  const first = list.at(0);
  return first ? first.id : null;
}

function resolveModuleRoomForScripts(
  char: CharacterFields | character | groupChat | simpleCharacterArgument,
  moduleCharacter: Pick<CharacterFields, "modules"> | undefined,
) {
  return moduleCharacter ?? (char.type === "simple" ? undefined : char);
}

/**
 * Loads script execution dependencies once so loops (e.g. history formatting or
 * streaming display ticks) can reuse them without repeating SQL queries.
 * 루프(히스토리 포맷팅, 스트리밍 표시 틱 등)에서 SQL 조회를 반복하지 않도록
 * 스크립트 실행 의존성을 한 번만 로드함.
 *
 * @param char - Active character, group, or simple character target. 활성 캐릭터, 그룹 또는 단순 캐릭터 대상.
 * @param chatTarget - Optional chat execution target. 선택적 채팅 실행 대상.
 * @returns Reusable script execution context. 재사용 가능한 스크립트 실행 컨텍스트.
 */
export async function prepareScriptExecutionContext(
  char: CharacterFields | character | groupChat | simpleCharacterArgument,
  chatTarget?: ChatExecutionTarget,
): Promise<ScriptExecutionContext> {
  const selectedChaId = activeSelection.chaId ?? undefined;
  const selectedChatId = activeSelection.chatId ?? undefined;
  const sql = await getSqlStorage();

  const [noteChat, moduleCharacter, moduleChat, activePreset] =
    await Promise.all([
      loadSelectedNoteChat(sql, selectedChatId, chatTarget),
      loadSelectedModuleCharacter(sql, selectedChaId, selectedChatId),
      loadSelectedModuleChat(sql, selectedChaId, selectedChatId),
      sql.preset.active.get().catch(() => null),
    ]);

  const activePresetId = await resolveActivePresetId(sql, activePreset);
  const moduleRoom = resolveModuleRoomForScripts(char, moduleCharacter);

  const [authorNoteContent, presetFields, preloadedModules] =
    await Promise.all([
      noteChat
        ? readNote(noteChat)
        : Promise.resolve(chatTarget?.authorNoteContent),
      activePresetId
        ? sql.preset.read(activePresetId, "regex").catch(() => null)
        : Promise.resolve(null),
      moduleChat
        ? getModules(moduleRoom, undefined, moduleChat)
        : Promise.resolve<RisuModule[]>([]),
    ]);

  return {
    authorNoteContent,
    moduleCharacter,
    moduleChat,
    presetRegex: presetFields?.regex ?? [],
    preloadedModules,
    moduleRegexScripts: collectModuleRegexScripts(preloadedModules),
    moduleAssets: collectModuleAssets(preloadedModules),
  };
}

export async function processScript(
  ...args: [
    char: CharacterFields | character | groupChat,
    data: string,
    mode: ScriptMode,
    cbsConditions?: CbsConditions,
    chatTarget?: ChatExecutionTarget,
    scriptContext?: ScriptExecutionContext,
  ]
): Promise<string> {
  const [char, data, mode, cbsConditions = {}, chatTarget, scriptContext] =
    args;
  const result = await processScriptFull(
    char,
    data,
    mode,
    -1,
    cbsConditions,
    chatTarget,
    scriptContext,
  );
  return result.data;
}

export async function exportRegex(s?: customscript[]) {
  const sql = await getSqlStorage();
  const script = s ?? (await sql.setting.get("globalscript")) ?? [];
  const data = Buffer.from(
    JSON.stringify({
      type: "regex",
      data: script,
    }),
    "utf-8",
  );
  void downloadFile(`regexscript_export.json`, data);
  alertNormal(m.successExport());
}

function appendScripts(target: customscript[], scripts: customscript[]) {
  for (const script of scripts) target.push(script);
}

const importedRegexSchema = z.object({
  type: z.literal("regex"),
  data: z.unknown(),
});

export async function importRegex(
  scripts?: customscript[],
): Promise<customscript[]> {
  const target = scripts ?? [];
  const filedata = (await selectSingleFile(["json"]))?.data;
  if (!filedata) return target;

  try {
    const raw: unknown = JSON.parse(Buffer.from(filedata).toString("utf-8"));
    const imported = importedRegexSchema.safeParse(raw);
    const parsed =
      imported.success && imported.data.data
        ? parseCustomScriptArray(imported.data.data)
        : null;
    if (parsed !== null) {
      appendScripts(target, parsed);
      return target;
    }
    void alertError("File invaid or corrupted");
  } catch (error) {
    void alertError(error);
  }
  return target;
}

let processScriptCache = new Map<string, string>();
const SCRIPT_CACHE_MAX_ENTRIES = 128;
const SCRIPT_CACHE_MAX_CHARS = 1024 * 1024;
let processScriptCacheChars = 0;
const compiledRegexCache = new RegexCompileCache(256);

type ScriptCacheKeyInput = {
  scripts: customscript[];
  data: string;
  mode: ScriptMode;
  chatID: number;
  cbsConditions: CbsConditions;
  chatTarget?: ChatVarTarget;
};

function scriptUsesAuthorNote(script: customscript, mode: ScriptMode): boolean {
  if (script.type !== mode) return false;
  return Boolean(
    script.flag?.includes("<cbs>") ||
      script.ableFlag ||
      /author_?note/i.test(script.in + script.out),
  );
}

function hasAuthorNoteSensitiveScript(input: ScriptCacheKeyInput): boolean {
  if (input.chatTarget?.authorNoteContent === undefined) return false;
  for (const script of input.scripts) {
    if (scriptUsesAuthorNote(script, input.mode)) return true;
  }
  return false;
}

function scriptCacheHashSegment(
  script: customscript,
  input: ScriptCacheKeyInput,
): string {
  const inputText = script.flag?.includes("<cbs>")
    ? risuChatParserOrg(script.in, {
        chatID: input.chatID,
        cbsConditions: input.cbsConditions,
        chatTarget: input.chatTarget,
      })
    : script.in;
  return `${inputText}|||${script.out}${input.chatID}|||${script.flag ?? ""}|||${script.ableFlag ? 1 : 0}`;
}

function generateScriptCacheKey(input: ScriptCacheKeyInput): string {
  if (hasAuthorNoteSensitiveScript(input)) return "";
  const targetKey = input.chatTarget
    ? `${input.chatTarget.characterId}:${input.chatTarget.chatId}`
    : "selected";
  let hash =
    input.data +
    "|||" +
    input.mode +
    "|||" +
    displayController.scriptCacheRevision +
    "|||" +
    targetKey +
    "|||";
  for (const script of input.scripts) {
    if (script.type !== input.mode) continue;
    hash += scriptCacheHashSegment(script, input);
  }
  return hash;
}

function cacheScript(hash: string, result: string) {
  if (!hash) return;
  const previous = processScriptCache.get(hash);
  if (previous) processScriptCacheChars -= hash.length + previous.length;
  processScriptCache.set(hash, result);
  processScriptCacheChars += hash.length + result.length;

  while (
    processScriptCache.size > SCRIPT_CACHE_MAX_ENTRIES ||
    processScriptCacheChars > SCRIPT_CACHE_MAX_CHARS
  ) {
    const oldest = processScriptCache.keys().next().value;
    if (oldest === undefined) break;
    const value = processScriptCache.get(oldest) ?? "";
    processScriptCacheChars -= oldest.length + value.length;
    processScriptCache.delete(oldest);
  }
}

function getScriptCache(hash: string) {
  return processScriptCache.get(hash);
}

export function resetScriptCache() {
  processScriptCache = new Map();
  processScriptCacheChars = 0;
  clearBestMatchCache();
  compiledRegexCache.clear();
}

type ProcessTargetInput = {
  target?: ChatVarTarget;
  sql: ScriptStorage;
  selectedChaId?: string;
  selectedChatId?: string;
  scriptContext?: ScriptExecutionContext;
};

async function attachAuthorNoteTarget(
  input: ProcessTargetInput & { selectedChatId: string },
): Promise<ChatVarTarget> {
  const authorNoteContent = input.scriptContext?.authorNoteContent;
  if (authorNoteContent !== undefined) {
    return {
      characterId: input.selectedChaId ?? "",
      chatId: input.selectedChatId,
      ...input.target,
      authorNoteContent,
    };
  }
  const noteChat = await input.sql.chat.read(
    input.selectedChatId,
    "id",
    "note",
    "globalAuthorNoteId",
  );
  return {
    characterId: input.selectedChaId ?? "",
    chatId: noteChat.id,
    ...input.target,
    authorNoteContent: await readNote(noteChat),
  };
}

function readDefaultVariablesForTarget(
  char: CharacterFields | character | groupChat | simpleCharacterArgument,
): { defaultVariables: string } | undefined {
  if ("defaultVariables" in char && typeof char.defaultVariables === "string") {
    return { defaultVariables: char.defaultVariables };
  }
  return undefined;
}

function shouldLoadAuthorNote(
  target: ChatVarTarget | undefined,
  selectedChatId: string | undefined,
): boolean {
  if (!selectedChatId) return false;
  if (target && selectedChatId !== target.chatId) return false;
  return target?.authorNoteContent === undefined;
}

function resolveBaseTarget(
  input: ProcessTargetInput,
  target: ChatVarTarget | undefined,
): ChatVarTarget | undefined {
  if (target) return target;
  if (!input.selectedChaId || !input.selectedChatId) return undefined;
  return {
    characterId: input.selectedChaId,
    chatId: input.selectedChatId,
  };
}

async function resolveProcessTarget(
  char: CharacterFields | character | groupChat | simpleCharacterArgument,
  input: ProcessTargetInput,
): Promise<ChatVarTarget | undefined> {
  let target = input.target;
  const selectedChatId = input.selectedChatId;
  if (selectedChatId && shouldLoadAuthorNote(target, selectedChatId)) {
    target = await attachAuthorNoteTarget({
      ...input,
      selectedChatId,
      target,
    });
  }
  const base = resolveBaseTarget(input, target);
  if (!base) return target;
  return await loadChatVarTarget(base, {
    character: readDefaultVariablesForTarget(char),
  });
}

type ModuleSelections = {
  character?: Pick<CharacterFields, "modules">;
  chat?: Pick<ChatFields, "modules" | "bindedPersona">;
};

async function loadModuleSelections(
  input: ProcessTargetInput,
): Promise<ModuleSelections> {
  if (input.scriptContext) {
    return {
      character: input.scriptContext.moduleCharacter,
      chat: input.scriptContext.moduleChat,
    };
  }
  if (!input.selectedChaId || !input.selectedChatId) return {};
  const [moduleCharacter, moduleChat] = await Promise.all([
    input.sql.character
      .read(input.selectedChaId, "modules")
      .catch(() => undefined),
    input.sql.chat
      .read(input.selectedChatId, "modules", "bindedPersona")
      .catch(() => undefined),
  ]);
  return { character: moduleCharacter, chat: moduleChat };
}

const displayTriggerCandidateSchema = z.looseObject({
  type: z.string().optional(),
  effect: z.array(z.looseObject({ type: z.string().optional() })).optional(),
});

/**
 * Checks whether a single raw trigger definition is runnable in `"display"` mode.
 * 단일 원본 트리거 정의가 `"display"` 모드에서 실행 가능한지 확인한다.
 *
 * @param raw - Raw trigger object or JSON string. 원본 트리거 객체 또는 JSON 문자열.
 * @returns `true` if the trigger is a `"display"` trigger with an allowed effect. 허용된 효과를 가진 `"display"` 트리거면 `true`.
 */
function isRunnableDisplayTriggerEntry(raw: unknown): boolean {
  let value: unknown = raw;
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      value = parsed;
    } catch {
      return false;
    }
  }
  const parsed = displayTriggerCandidateSchema.safeParse(value);
  if (!parsed.success || parsed.data.type !== "display") return false;
  return Boolean(
    parsed.data.effect?.some(
      (effect) =>
        typeof effect.type === "string" &&
        displayAllowList.includes(effect.type),
    ),
  );
}

/**
 * Checks whether a character or its preloaded modules contain any display trigger
 * worth loading full character/chat/message history for.
 * 전체 캐릭터·채팅·메시지 이력을 로드할 가치가 있는 display 트리거가
 * 캐릭터 또는 사전 로드된 모듈에 존재하는지 확인한다.
 *
 * @param char - Active character or group. 활성 캐릭터 또는 그룹.
 * @param preloadedModules - Active modules already loaded for rendering. 렌더링을 위해 이미 로드된 활성 모듈 목록.
 * @returns `true` if a display trigger might execute. display 트리거가 실행될 가능성이 있으면 `true`.
 */
function hasRunnableDisplayTrigger(
  char: CharacterFields | character | groupChat | simpleCharacterArgument,
  preloadedModules: readonly RisuModule[],
): boolean {
  if (char.type !== "group") {
    if (char.type === "simple" && char.triggerscript === undefined) {
      return true;
    }
    if (
      char.triggerscript?.some((entry) => isRunnableDisplayTriggerEntry(entry))
    ) {
      return true;
    }
  }
  for (const mod of preloadedModules) {
    if (mod.trigger?.some((entry) => isRunnableDisplayTriggerEntry(entry))) {
      return true;
    }
  }
  return false;
}

type DisplayTriggerInput = {
  sql: ScriptStorage;
  selectedChaId: string;
  selectedChatId: string;
  chatTarget?: ChatVarTarget;
  data: string;
  preloadedModules: RisuModule[];
};

async function runDisplayTrigger(input: DisplayTriggerInput): Promise<string> {
  try {
    const perf = performance.now();
    const [displayCharacter, displayChatFields, displayMessages] =
      await Promise.all([
        input.sql.character.read(
          input.selectedChaId,
          ...ALL_CHARACTER_READ_KEYS,
        ),
        input.sql.chat.read(input.selectedChatId, ...CHAT_READ_KEYS),
        input.sql.message.list(input.selectedChatId),
      ]);
    const displayChat = {
      ...displayChatFields,
      message: displayMessages,
    };
    const result = await runTrigger(displayCharacter, "display", {
      chat: displayChat,
      target: input.chatTarget,
      displayMode: true,
      displayData: input.data,
      preloadedModules: input.preloadedModules,
    });
    console.log("Trigger time", performance.now() - perf);
    return result?.displayData ?? input.data;
  } catch (error) {
    console.error(error);
    return input.data;
  }
}

async function runPluginScripts(
  mode: ScriptMode,
  data: string,
): Promise<string> {
  const plugins = pluginV2[mode];
  if (plugins.size === 0) return data;
  let result = data;
  for (const plugin of plugins) {
    const res = await plugin(result);
    if (res !== null && res !== undefined) result = res;
  }
  return result;
}

const presetRegexInFlight = new InFlightGroup<string, customscript[]>();

onStorageChanged("preset", () => {
  presetRegexInFlight.clear();
});

async function loadPresetRegex(sql: ScriptStorage): Promise<customscript[]> {
  return presetRegexInFlight.run("active-preset-regex", async () => {
    const activePreset = await sql.preset.active.get();
    let activePresetId: string | null = null;
    if (activePreset) activePresetId = activePreset.id;
    else {
      const list = await sql.preset.list({ offset: 0, limit: 1 });
      const first = list.at(0);
      if (first) activePresetId = first.id;
    }
    if (!activePresetId) return [];
    const fields = await sql.preset.read(activePresetId, "regex");
    return fields.regex;
  });
}

type RegexScriptsInput = {
  char: CharacterFields | character | groupChat | simpleCharacterArgument;
  sql: ScriptStorage;
  scriptContext?: ScriptExecutionContext;
  preloadedModules?: RisuModule[];
  moduleRoom:
    | Pick<CharacterFields, "modules">
    | character
    | groupChat
    | undefined;
  selectedModuleChat?: Pick<ChatFields, "modules" | "bindedPersona">;
};

async function resolveRegexScripts(
  input: RegexScriptsInput,
): Promise<customscript[]> {
  let presetRegex: customscript[];
  if (input.scriptContext?.presetRegex !== undefined) {
    presetRegex = input.scriptContext.presetRegex;
  } else {
    presetRegex = await loadPresetRegex(input.sql);
  }
  let moduleRegexScripts: customscript[];
  if (input.scriptContext?.moduleRegexScripts !== undefined) {
    moduleRegexScripts = input.scriptContext.moduleRegexScripts;
  } else if (input.preloadedModules !== undefined) {
    moduleRegexScripts = collectModuleRegexScripts(input.preloadedModules);
  } else if (input.selectedModuleChat) {
    moduleRegexScripts = await getModuleRegexScripts(
      input.moduleRoom,
      undefined,
      input.selectedModuleChat,
    );
  } else {
    moduleRegexScripts = [];
  }
  return presetRegex
    .concat(input.char.customscript)
    .concat(moduleRegexScripts)
    .filter((script) => Boolean(script));
}

type ProcessArguments = {
  char: CharacterFields | character | groupChat | simpleCharacterArgument;
  initialData: string;
  mode: ScriptMode;
  chatID: number;
  cbsConditions: CbsConditions;
  chatTarget?: ChatVarTarget;
  scriptContext?: ScriptExecutionContext;
};

type ProcessSession = {
  char: CharacterFields | character | groupChat | simpleCharacterArgument;
  mode: ScriptMode;
  chatID: number;
  cbsConditions: CbsConditions;
  sql: ScriptStorage;
  selectedChaId?: string;
  selectedChatId?: string;
  chatTarget?: ChatVarTarget;
  scriptContext?: ScriptExecutionContext;
  targetInput: ProcessTargetInput;
  selections: ModuleSelections;
  preloadedModules?: RisuModule[];
  data: string;
};

async function createProcessSession(
  args: ProcessArguments,
): Promise<ProcessSession> {
  const selectedChaId = activeSelection.chaId ?? undefined;
  const selectedChatId = activeSelection.chatId ?? undefined;
  const sql = await getSqlStorage();
  const targetInput: ProcessTargetInput = {
    target: args.chatTarget,
    sql,
    selectedChaId,
    selectedChatId,
    scriptContext: args.scriptContext,
  };
  const chatTarget = await resolveProcessTarget(args.char, targetInput);
  const selections = await loadModuleSelections(targetInput);
  return {
    char: args.char,
    mode: args.mode,
    chatID: args.chatID,
    cbsConditions: args.cbsConditions,
    sql,
    selectedChaId,
    selectedChatId,
    chatTarget,
    scriptContext: args.scriptContext,
    targetInput,
    selections,
    preloadedModules: args.scriptContext?.preloadedModules,
    data: args.initialData,
  };
}

async function prepareInitialData(session: ProcessSession): Promise<string> {
  let data = await runLuaEditTrigger(
    session.char,
    session.mode,
    session.data,
    { index: session.chatID },
    session.chatTarget,
    session.preloadedModules,
  );
  const { selectedChaId, selectedChatId, sql, chatTarget, mode } = session;
  if (mode === "editdisplay" && selectedChaId && selectedChatId) {
    const modules =
      session.preloadedModules ??
      (await getModules(getModuleRoom(session), undefined, session.selections.chat));
    session.preloadedModules = modules;
    if (hasRunnableDisplayTrigger(session.char, modules)) {
      data = await runDisplayTrigger({
        sql,
        selectedChaId,
        selectedChatId,
        chatTarget,
        data,
        preloadedModules: modules,
      });
    }
  }
  data = await runPluginScripts(mode, data);
  return risuChatParserOrg(data, {
    chatID: session.chatID,
    cbsConditions: session.cbsConditions,
    chatTarget,
  });
}

function getModuleRoom(session: ProcessSession) {
  return (
    session.selections.character ??
    (session.char.type === "simple" ? undefined : session.char)
  );
}

async function executeScriptList(
  scripts: customscript[],
  runState: ScriptRunState,
): Promise<void> {
  for (const pscript of parseScripts(scripts)) {
    try {
      await executeScript(pscript, runState);
    } catch (error) {
      console.error(error);
    }
  }
}

type ScriptStage = {
  moduleRoom: ModuleRoom;
  scripts: customscript[];
  hash: string;
};

async function prepareScriptStage(
  session: ProcessSession,
): Promise<ScriptStage> {
  const moduleRoom = getModuleRoom(session);
  const scripts = await resolveRegexScripts({
    char: session.char,
    sql: session.sql,
    scriptContext: session.scriptContext,
    preloadedModules: session.preloadedModules,
    moduleRoom,
    selectedModuleChat: session.selections.chat,
  });
  const hash = generateScriptCacheKey({
    scripts,
    data: session.data,
    mode: session.mode,
    chatID: session.chatID,
    cbsConditions: session.cbsConditions,
    chatTarget: session.chatTarget,
  });
  return { moduleRoom, scripts, hash };
}

function buildRunState(session: ProcessSession): ScriptRunState {
  return {
    char: session.char,
    data: session.data,
    mode: session.mode,
    chatID: session.chatID,
    cbsConditions: session.cbsConditions,
    chatTarget: session.chatTarget,
    selectedChaId: session.selectedChaId,
    selectedChatId: session.selectedChatId,
    sql: session.sql,
    emoChanged: false,
    compiledRegexCache,
  };
}

export async function processScriptFull(
  ...args: [
    char: CharacterFields | character | groupChat | simpleCharacterArgument,
    data: string,
    mode: ScriptMode,
    chatID?: number,
    cbsConditions?: CbsConditions,
    chatTarget?: ChatVarTarget,
    scriptContext?: ScriptExecutionContext,
  ]
): Promise<{ data: string; emoChanged: boolean }> {
  const [
    char,
    initialData,
    mode,
    chatID = -1,
    cbsConditions = {},
    inputChatTarget,
    scriptContext,
  ] = args;
  const session = await createProcessSession({
    char,
    initialData,
    mode,
    chatID,
    cbsConditions,
    chatTarget: inputChatTarget,
    scriptContext,
  });
  session.data = await prepareInitialData(session);

  const stage = await prepareScriptStage(session);
  const cached = getScriptCache(stage.hash);
  if (cached) return { data: cached, emoChanged: false };
  if (stage.scripts.length === 0) {
    cacheScript(stage.hash, session.data);
    return { data: session.data, emoChanged: false };
  }

  const runState = buildRunState(session);
  await executeScriptList(stage.scripts, runState);
  const processed = await applyDynamicAssetStage({
    char: session.char,
    state: runState,
    mode: session.mode,
    moduleRoom: stage.moduleRoom,
    moduleChat: session.selections.chat,
    preloadedModuleAssets:
      session.scriptContext?.moduleAssets ??
      (session.preloadedModules
        ? collectModuleAssets(session.preloadedModules)
        : undefined),
    sql: session.sql,
  });
  cacheScript(stage.hash, processed.data);
  return { data: processed.data, emoChanged: runState.emoChanged };
}

export const risuChatParser = risuChatParserOrg;
