import { readNote } from "../../chat/authorNote";
import { activeSelection } from "../../storage/sql/activeSelection.svelte";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import { get } from "svelte/store";
import { displayController } from "../../chatRender";
import { CharEmotion } from "../../character/stores.svelte";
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
  assetRegex,
  type CbsConditions,
  risuChatParser as risuChatParserOrg,
  type simpleCharacterArgument,
} from "../../parser/parser.svelte";
import { getModuleAssets, getModuleRegexScripts } from "../modules/modules";
import { HypaProcesser } from "../memory/hypamemory";
import { runLuaEditTrigger } from "../lua";
import { pluginV2 } from "../../plugins/plugins.svelte";
import { runTrigger } from "./triggers";
import { RegexCompileCache } from "./regexCompileCache";

const dreg = /{{data}}/g;
const randomness = /\|\|\|/g;
const ALL_CHARACTER_READ_KEYS = [...CHARACTER_KEYS] as [
  keyof CharacterFields,
  ...(keyof CharacterFields)[],
];
const CHAT_READ_KEYS: [keyof ChatFields, ...(keyof ChatFields)[]] = [
  "id",
  "characterId",
  "position",
  "lastDate",
  "activeBranchId",
  "note",
  "globalAuthorNoteId",
  "name",
  "localLore",
  "sdData",
  "supaMemoryData",
  "hypaV2Data",
  "lastMemory",
  "suggestMessages",
  "isStreaming",
  "activeStreamingDisplayOptimizationMode",
  "scriptstate",
  "modules",
  "bindedPersona",
  "fmIndex",
  "hypaV3Data",
  "folderId",
  "bookmarks",
  "useLocallySetGlobalVariables",
  "GLGlobalVariables",
  "onboardingDone",
  "btwSessions",
  "activeBtwSessionId",
];

export type ScriptMode =
  "editinput" | "editoutput" | "editprocess" | "editdisplay";

type pScript = {
  script: customscript;
  order: number;
  actions: string[];
};

/**
 * Preloaded SQL context shared across repeated `processScript` / `processScriptFull`
 * calls within a single prompt build or streaming turn to avoid redundant RPC round-trips.
 * 단일 프롬프트 생성이나 스트리밍 턴 안에서 반복되는 `processScript` / `processScriptFull`
 * 호출 간에 공유하여 중복 RPC 왕복을 막는 사전 로드 SQL 컨텍스트입니다.
 */
export interface ScriptExecutionContext {
  authorNoteContent?: string;
  moduleCharacter?: Pick<CharacterFields, "modules">;
  moduleChat?: Pick<ChatFields, "modules" | "bindedPersona">;
  presetRegex?: customscript[];
  moduleRegexScripts?: customscript[];
}

/**
 * Loads script execution dependencies once so loops (e.g. history formatting or
 * streaming display ticks) can reuse them without repeating SQL queries.
 * 루프(히스토리 포맷팅, 스트리밍 표시 틱 등)에서 SQL 조회를 반복하지 않도록
 * 스크립트 실행 의존성을 한 번만 로드합니다.
 *
 * @param char - Active character, group, or simple character target. 활성 캐릭터, 그룹 또는 단순 캐릭터 대상입니다.
 * @param chatTarget - Optional chat execution target. 선택적 채팅 실행 대상입니다.
 * @returns Reusable script execution context. 재사용 가능한 스크립트 실행 컨텍스트입니다.
 */
export async function prepareScriptExecutionContext(
  char: CharacterFields | character | groupChat | simpleCharacterArgument,
  chatTarget?: ChatExecutionTarget,
): Promise<ScriptExecutionContext> {
  const selectedChaId = activeSelection.chaId;
  const selectedChatId = activeSelection.chatId;
  const sql = await getSqlStorage();

  const [noteChat, moduleCharacter, moduleChat, activePreset] = await Promise.all([
    selectedChatId &&
    (!chatTarget || selectedChatId === chatTarget.chatId) &&
    chatTarget?.authorNoteContent === undefined
      ? sql.chat
          .read(selectedChatId, "id", "note", "globalAuthorNoteId")
          .catch(() => undefined)
      : Promise.resolve(undefined),
    selectedChaId && selectedChatId
      ? sql.character.read(selectedChaId, "modules").catch(() => undefined)
      : Promise.resolve(undefined),
    selectedChaId && selectedChatId
      ? sql.chat
          .read(selectedChatId, "modules", "bindedPersona")
          .catch(() => undefined)
      : Promise.resolve(undefined),
    sql.preset.active.get().catch(() => null),
  ]);

  const activePresetId =
    activePreset?.id ??
    (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ??
    null;

  const moduleRoom =
    moduleCharacter ?? (char.type === "simple" ? undefined : char);

  const [authorNoteContent, presetFields, moduleRegexScripts] =
    await Promise.all([
      noteChat ? readNote(noteChat) : Promise.resolve(chatTarget?.authorNoteContent),
      activePresetId
        ? sql.preset.read(activePresetId, "regex").catch(() => null)
        : Promise.resolve(null),
      moduleChat
        ? getModuleRegexScripts(moduleRoom, undefined, moduleChat)
        : Promise.resolve<customscript[]>([]),
    ]);

  return {
    authorNoteContent,
    moduleCharacter,
    moduleChat,
    presetRegex: presetFields?.regex ?? [],
    moduleRegexScripts,
  };
}

export async function processScript(
  char: CharacterFields | character | groupChat,
  data: string,
  mode: ScriptMode,
  cbsConditions: CbsConditions = {},
  chatTarget?: ChatExecutionTarget,
  scriptContext?: ScriptExecutionContext,
) {
  return (
    await processScriptFull(
      char,
      data,
      mode,
      -1,
      cbsConditions,
      chatTarget,
      scriptContext,
    )
  ).data;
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
  downloadFile(`regexscript_export.json`, data);
  alertNormal(m.successExport());
}

export async function importRegex(o?: customscript[]): Promise<customscript[]> {
  o = o ?? [];
  const filedata = (await selectSingleFile(["json"]))?.data;
  if (!filedata) return o;

  try {
    const imported = JSON.parse(Buffer.from(filedata).toString("utf-8"));
    if (imported.type === "regex" && imported.data) {
      const datas: customscript[] = imported.data;
      const script = o;
      for (const data of datas) script.push(data);

      return o;
    } else alertError("File invaid or corrupted");
  } catch (error) {
    alertError(error);
  }
  return o;
}

const bestMatchCache = new Map<string, string>();
let processScriptCache = new Map<string, string>();
const SCRIPT_CACHE_MAX_ENTRIES = 128;
const SCRIPT_CACHE_MAX_CHARS = 1024 * 1024;
let processScriptCacheChars = 0;
const compiledRegexCache = new RegexCompileCache(256);

function generateScriptCacheKey(
  scripts: customscript[],
  data: string,
  mode: ScriptMode,
  chatID = -1,
  cbsConditions: CbsConditions = {},
  chatTarget?: ChatExecutionTarget,
) {
  if (
    chatTarget?.authorNoteContent !== undefined &&
    scripts.some(
      (script) =>
        script.type === mode &&
        (script.flag?.includes("<cbs>") ||
          script.ableFlag ||
          /author_?note/i.test(script.in + script.out)),
    )
  ) {
    return "";
  }
  const targetKey = chatTarget
    ? `${chatTarget.characterId}:${chatTarget.chatId}`
    : "selected";
  let hash =
    data +
    "|||" +
    mode +
    "|||" +
    displayController.scriptCacheRevision +
    "|||" +
    targetKey +
    "|||";
  for (const script of scripts) {
    if (script.type !== mode) continue;

    hash += `${script.flag?.includes("<cbs>") ? risuChatParser(script.in, { chatID: chatID, cbsConditions, chatTarget }) : script.in}|||${script.out}${chatID}|||${script.flag ?? ""}|||${script.ableFlag ? 1 : 0}`;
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
    if (!oldest) break;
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
  bestMatchCache.clear();
  compiledRegexCache.clear();
}

export async function processScriptFull(
  char: CharacterFields | character | groupChat | simpleCharacterArgument,
  data: string,
  mode: ScriptMode,
  chatID = -1,
  cbsConditions: CbsConditions = {},
  chatTarget?: ChatVarTarget,
  scriptContext?: ScriptExecutionContext,
) {
  const selectedChaId = activeSelection.chaId;
  const selectedChatId = activeSelection.chatId;
  const sql = await getSqlStorage();
  if (
    selectedChatId &&
    (!chatTarget || selectedChatId === chatTarget.chatId) &&
    chatTarget?.authorNoteContent === undefined
  ) {
    if (scriptContext && scriptContext.authorNoteContent !== undefined) {
      chatTarget = {
        characterId: selectedChaId ?? "",
        chatId: selectedChatId,
        ...chatTarget,
        authorNoteContent: scriptContext.authorNoteContent,
      };
    } else {
      const noteChat = await sql.chat.read(
        selectedChatId,
        "id",
        "note",
        "globalAuthorNoteId",
      );
      const authorNoteContent = await readNote(noteChat);
      chatTarget = {
        characterId: selectedChaId ?? "",
        chatId: noteChat.id,
        ...chatTarget,
        authorNoteContent,
      };
    }
  }

  const effectiveTargetBase: ChatVarTarget | undefined =
    chatTarget ??
    (selectedChaId && selectedChatId
      ? { characterId: selectedChaId, chatId: selectedChatId }
      : undefined);
  if (effectiveTargetBase) {
    const charWithDefaultVars =
      "defaultVariables" in char && typeof char.defaultVariables === "string"
        ? { defaultVariables: char.defaultVariables }
        : undefined;
    chatTarget = await loadChatVarTarget(effectiveTargetBase, {
      character: charWithDefaultVars,
    });
  }

  let emoChanged = false;
  data = await runLuaEditTrigger(
    char,
    mode,
    data,
    { index: chatID },
    chatTarget,
  );

  let selectedModuleCharacter: Pick<CharacterFields, "modules"> | undefined =
    scriptContext?.moduleCharacter;
  let selectedModuleChat:
    | Pick<ChatFields, "modules" | "bindedPersona">
    | undefined = scriptContext?.moduleChat;
  if (!scriptContext && selectedChaId && selectedChatId) {
    try {
      selectedModuleCharacter = await sql.character.read(
        selectedChaId,
        "modules",
      );
    } catch {
      selectedModuleCharacter = undefined;
    }
    try {
      selectedModuleChat = await sql.chat.read(
        selectedChatId,
        "modules",
        "bindedPersona",
      );
    } catch {
      selectedModuleChat = undefined;
    }
  }

  if (mode === "editdisplay" && selectedChaId && selectedChatId) {
    try {
      const perf = performance.now();
      const [displayCharacter, displayChatFields, displayMessages] =
        await Promise.all([
          sql.character.read(selectedChaId, ...ALL_CHARACTER_READ_KEYS),
          sql.chat.read(selectedChatId, ...CHAT_READ_KEYS),
          sql.message.list(selectedChatId),
        ]);
      const displayChat = {
        ...displayChatFields,
        message: displayMessages,
      };
      const d = await runTrigger(displayCharacter, "display", {
        chat: displayChat,
        target: chatTarget,
        displayMode: true,
        displayData: data,
      });

      data = d?.displayData ?? data;
      console.log("Trigger time", performance.now() - perf);
    } catch (e) {
      console.error(e);
    }
  }

  if (pluginV2[mode].size > 0) {
    for (const plugin of pluginV2[mode]) {
      const res = await plugin(data);
      if (res !== null && res !== undefined) data = res;
    }
  }

  data = risuChatParser(data, { chatID: chatID, cbsConditions, chatTarget });
  const moduleRoom =
    selectedModuleCharacter ?? (char.type === "simple" ? undefined : char);
  let presetRegex: customscript[];
  if (scriptContext?.presetRegex !== undefined) {
    presetRegex = scriptContext.presetRegex;
  } else {
    const activePreset = await sql.preset.active.get();
    const activePresetId =
      activePreset?.id ??
      (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ??
      null;
    const presetFields = activePresetId
      ? await sql.preset.read(activePresetId, "regex")
      : null;
    presetRegex = presetFields?.regex ?? [];
  }
  const moduleRegexScripts =
    scriptContext?.moduleRegexScripts !== undefined
      ? scriptContext.moduleRegexScripts
      : selectedModuleChat
        ? await getModuleRegexScripts(
            moduleRoom,
            undefined,
            selectedModuleChat,
          )
        : [];
  const scripts = presetRegex
    .concat(char.customscript ?? [])
    .concat(moduleRegexScripts)
    .filter((script): script is customscript => !!script);
  const hash = generateScriptCacheKey(
    scripts,
    data,
    mode,
    chatID,
    cbsConditions,
    chatTarget,
  );
  const cached = getScriptCache(hash);
  if (cached) return { data: cached, emoChanged: false };

  if (scripts.length === 0) {
    cacheScript(hash, data);
    return { data, emoChanged };
  }
  async function executeScript(pscript: pScript) {
    const script = pscript.script;

    if (script.in === "") return;

    if (script.type === mode) {
      const outScript2 = script.out.replaceAll("$n", "\n");
      let outScript = outScript2.replace(dreg, "$&");
      let flag = "g";
      if (script.ableFlag) flag = script.flag || "g";

      if (
        outScript.startsWith("@@move_top") ||
        outScript.startsWith("@@move_bottom") ||
        pscript.actions.includes("move_top") ||
        pscript.actions.includes("move_bottom")
      ) {
        flag = flag.replace("g", "");
      } //temperary fix

      if (outScript.endsWith(">") && !pscript.actions.includes("no_end_nl")) {
        outScript += "\n";
      }

      //remove unsupported flag
      flag = flag.trim().replace(/[^dgimsuvy]/g, "");

      //remove repeated flags
      flag = flag
        .split("")
        .filter((v, i, a) => a.indexOf(v) === i)
        .join("");

      if (flag.length === 0) flag = "u";

      let input = script.in;
      if (pscript.actions.includes("cbs")) {
        input = risuChatParser(input, {
          chatID: chatID,
          cbsConditions,
          chatTarget,
        });
      }

      const reg = compiledRegexCache.get(input, flag);
      if (outScript.startsWith("@@") || pscript.actions.length > 0) {
        reg.lastIndex = 0;
        if (reg.test(data)) {
          reg.lastIndex = 0;
          if (outScript.startsWith("@@emo ")) {
            const emoName = script.out.substring(6).trim();
            const charemotions = get(CharEmotion);
            let tempEmotion = charemotions[char.chaId];
            if (!tempEmotion) tempEmotion = [];

            if (tempEmotion.length > 4) tempEmotion.splice(0, 1);

            if (char.type !== "simple") {
              for (const emo of char.emotionImages) {
                if (emo[0] === emoName) {
                  const emos: [string, string, number] = [
                    emo[0],
                    emo[1],
                    Date.now(),
                  ];
                  tempEmotion.push(emos);
                  charemotions[char.chaId] = tempEmotion;
                  CharEmotion.set(charemotions);
                  emoChanged = true;
                  break;
                }
              }
            }
          } else if (
            (outScript.startsWith("@@inject") ||
              pscript.actions.includes("inject")) &&
            chatID !== -1
          ) {
            if (selectedChatId) {
              const messages = await sql.message.list(selectedChatId);
              const message = messages[chatID];
              if (message) {
                await sql.message.save(selectedChatId, {
                  ...message,
                  data,
                  position: chatID,
                });
              }
            }
            data = data.replace(reg, "");
          } else if (
            outScript.startsWith("@@move_top") ||
            outScript.startsWith("@@move_bottom") ||
            pscript.actions.includes("move_top") ||
            pscript.actions.includes("move_bottom")
          ) {
            const isGlobal = flag.includes("g");
            reg.lastIndex = 0;
            const matchAll = isGlobal ? data.matchAll(reg) : [data.match(reg)];
            reg.lastIndex = 0;
            data = data.replace(reg, "");
            for (const matched of matchAll) {
              if (matched) {
                const inData = matched[0];
                const out = outScript
                  .replace("@@move_top ", "")
                  .replace("@@move_bottom ", "")
                  .replace(/(?<!\$)\$[0-9]+/g, (v) => {
                    const index = parseInt(v.substring(1));
                    if (index < matched.length) return matched[index];

                    return v;
                  })
                  .replace(/\$\&/g, inData)
                  .replace(/(?<!\$)\$<([^>]+)>/g, (v) => {
                    const groupName = parseInt(v.substring(2, v.length - 1));
                    if (matched.groups && matched.groups[groupName]) {
                      return matched.groups[groupName];
                    }

                    return v;
                  });
                if (
                  outScript.startsWith("@@move_top") ||
                  pscript.actions.includes("move_top")
                ) {
                  data = out + "\n" + data;
                } else data = data + "\n" + out;
              }
            }
          } else {
            data = risuChatParser(data.replace(reg, outScript), {
              chatID: chatID,
              cbsConditions,
              chatTarget,
            });
          }
        } else if (
          (outScript.startsWith("@@repeat_back") ||
            pscript.actions.includes("repeat_back")) &&
          chatID !== -1
        ) {
          const v = outScript.split(" ", 2)[1];
          if (selectedChaId && selectedChatId) {
            const [selchar, chat, messages] = await Promise.all([
              sql.character.read(
                selectedChaId,
                "firstMessage",
                "alternateGreetings",
              ),
              sql.chat.read(selectedChatId, "fmIndex"),
              sql.message.list(selectedChatId),
            ]);
            if (messages[chatID]) {
              const fmIndex = chat.fmIndex ?? -1;
              let lastChat =
                fmIndex === -1
                  ? selchar.firstMessage
                  : (selchar.alternateGreetings[fmIndex] ??
                    selchar.firstMessage);
              let pointer = chatID - 1;
              while (pointer >= 0) {
                if (messages[pointer]?.role === messages[chatID].role) {
                  lastChat = messages[pointer].data;
                  break;
                }
                pointer--;
              }

              reg.lastIndex = 0;
              const r = lastChat.match(reg);
              if (r) {
                if (!v) data = data + r[0];
                else if (r[0]) {
                  switch (v) {
                    case "end":
                      data = data + r[0];
                      break;
                    case "start":
                      data = r[0] + data;
                      break;
                    case "end_nl":
                      data = data + "\n" + r[0];
                      break;
                    case "start_nl":
                      data = r[0] + "\n" + data;
                      break;
                  }
                }
              }
            }
          }
        }
      } else {
        reg.lastIndex = 0;
        data = risuChatParser(data.replace(reg, outScript), {
          chatID: chatID,
          cbsConditions,
          chatTarget,
        });
      }
    }
  }

  const parsedScripts: pScript[] = [];
  let orderChanged = false;
  for (const script of scripts) {
    if (script.ableFlag && script.flag?.includes("<")) {
      const rregex = /<(.+?)>/g;
      const scriptData = safeStructuredClone(script);
      let order = 0;
      const actions: string[] = [];
      scriptData.flag = scriptData.flag?.replace(
        rregex,
        (v: string, p1: string) => {
          const meta = p1.split(",").map((v) => v.trim());
          for (const m of meta) {
            if (m.startsWith("order ")) {
              order = parseInt(m.substring(6));
              orderChanged = true;
            } else actions.push(m);
          }

          return "";
        },
      );
      parsedScripts.push({
        script: scriptData,
        order,
        actions,
      });
      continue;
    }
    parsedScripts.push({
      script,
      order: 0,
      actions: [],
    });
  }

  if (orderChanged) parsedScripts.sort((a, b) => b.order - a.order); //sort by order

  for (const script of parsedScripts) {
    try {
      await executeScript(script);
    } catch (error) {
      console.error(error);
    }
  }

  const additionalAssets = char.additionalAssets;
  if (
    (char.type === "simple" || char.type === "character") &&
    additionalAssets &&
    additionalAssets.length > 0
  ) {
    const dynamicSettings = await sql.setting.getMany([
      "dynamicAssets",
      "dynamicAssetsEditDisplay",
    ]);
    if (dynamicSettings.dynamicAssets) {
      if (
        (!dynamicSettings.dynamicAssetsEditDisplay && mode === "editdisplay") ||
        mode === "editinput" ||
        mode === "editprocess"
      ) {
        cacheScript(hash, data);
        return { data, emoChanged };
      }
      const assetNames = additionalAssets.map((v) => v[0]);

      const moduleAssets = selectedModuleChat
        ? await getModuleAssets(moduleRoom, undefined, selectedModuleChat)
        : [];
      if (moduleAssets.length > 0) {
        for (const asset of moduleAssets) assetNames.push(asset[0]);
      }

      const assetNameSet = new Set(assetNames);
      let processer: HypaProcesser | null = null;
      const getAssetProcesser = async () => {
        if (processer) return processer;
        processer = new HypaProcesser(
          "auto",
          undefined,
          char.chaId ? `dynamic-assets:${char.chaId}` : undefined,
        );
        const serverReady = await processer.prepareServerTextIndex(assetNames);
        if (!serverReady) await processer.addText(assetNames);

        return processer;
      };
      const matches = data.matchAll(assetRegex);

      for (const match of matches) {
        const type = match[1];
        const assetName = match[2];
        const cacheKey = char.chaId + "::" + assetName;
        if (type !== "emotion" && type !== "source") {
          if (bestMatchCache.has(cacheKey)) {
            data = data.replaceAll(
              match[0],
              `{{${type}::${bestMatchCache.get(cacheKey)}}}`,
            );
          } else if (!assetNameSet.has(assetName)) {
            const searched = await (
              await getAssetProcesser()
            ).similaritySearch(assetName, 1);
            const bestMatch = searched[0];
            if (bestMatch) {
              data = data.replaceAll(match[0], `{{${type}::${bestMatch}}}`);
              bestMatchCache.set(cacheKey, bestMatch);
              if (bestMatchCache.size > 128) {
                bestMatchCache.delete(bestMatchCache.keys().next().value!);
              }
            }
          }
        }
      }
    }
  }

  cacheScript(hash, data);

  return { data, emoChanged };
}

const rgx = /(?:{{|<)(.+?)(?:}}|>)/gm;
export const risuChatParser = risuChatParserOrg;
