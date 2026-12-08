import { activePreset } from "src/ts/storage/sql/presetStorage.svelte";
import { appSettings } from "src/ts/storage/sql/settingsStorage.svelte";
import { activeCharacterState } from "src/ts/storage/sql/activeCharacter.svelte";
import { get } from "svelte/store";
import { parseChatML } from "../parser/chatML";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type {
  customscript,
  groupChat,
} from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";

import {
  defaultTranslatorPrompt,
  getCurrentTranslatorPresetFromState,
} from "./presets";
import type { TranslatorPreset } from "@risuai/protocol/domain/translatorPresets.ts";
import { globalFetch } from "../globalApi.svelte";
import { isTauri, isNodeServer } from "src/ts/platform";
import { alertError } from "../alert";
import { requestChatData } from "../process/request/chatRequestOrchestrator";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import { doingChat } from "../process/chat/runtimeState";
import {
  applyMarkdownToNode,
  risuChatParser,
  type simpleCharacterArgument,
} from "../parser/parser.svelte";
import { selectedCharID } from "../stores.svelte";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import { getModuleRegexScripts } from "../process/modules";
import { getNodetextToSentence, sleep } from "../util";
import { processScriptFull } from "../process/scripts";
import localforage from "localforage";
import sendSound from "../../etc/send.mp3";

const cache = new Map<string, string>();
const maxTranslationCacheEntries = 128;

function cacheTranslation(key: string, value: string) {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > maxTranslationCacheEntries) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
}

let bergamotTranslate:
  | ((
      text: string,
      from: string,
      to: string,
      html?: boolean,
    ) => Promise<string>)
  | null = null;

export const LLMCacheStorage = localforage.createInstance({
  name: "LLMTranslateCache",
});

let waitTrans = 0;

export function getCurrentTranslatorPreset(): TranslatorPreset {
  return getCurrentTranslatorPresetFromState(appSettings);
}

export async function translate(text: string, reverse: boolean) {
  const db = appSettings;
  const modelLanguage = activePreset.aiModel.startsWith("novellist")
    ? "ja"
    : "en";
  const sourceLanguage =
    db.translatorType === "deepl"
      ? "auto"
      : db.translatorType === "google"
        ? db.translatorInputLanguage || "auto"
        : modelLanguage;
  const from = reverse ? db.translator : sourceLanguage;
  const to = reverse ? modelLanguage : db.translator;
  const cacheKey = JSON.stringify([db.translatorType, from, to, text]);
  const cached = cache.get(cacheKey);
  if (cached !== undefined) {
    cacheTranslation(cacheKey, cached);
    return cached;
  }
  return runTranslator(text, from, to);
}

export async function runTranslator(
  text: string,
  from: string,
  to: string,
  exarg?: { translatorNote?: string },
) {
  const arg = {
    from,
    to,

    host: "translate.googleapis.com",

    translatorNote: exarg?.translatorNote,
  };
  const engine = appSettings.translatorType;
  const texts = text.split("\n");
  const chunks: [string, boolean][] = [];

  for (let i = 0; i < texts.length; i++) {
    if (
      texts[i].startsWith("{{img") ||
      texts[i].startsWith("{{raw") ||
      texts[i].startsWith("{{video") ||
      (texts[i].startsWith("{{audio") && texts[i].endsWith("}}")) ||
      texts[i].length === 0
    ) {
      chunks.push([texts[i], false]);
    } else {
      const previousChunk = chunks[chunks.length - 1];
      if (previousChunk?.[1]) previousChunk[0] += "\n" + texts[i];
      else chunks.push([texts[i], true]);
    }
  }

  const fullResult: string[] = [];

  for (const chunk of chunks) {
    if (chunk[1]) {
      const trimed = chunk[0].trim();
      if (trimed.length === 0) {
        fullResult.push(chunk[0]);
        continue;
      }
      const result = await translateMain(trimed, arg);

      if (result.startsWith("ERR::")) {
        alertError(result);
        return text;
      }

      fullResult.push(result.trim());
    } else fullResult.push(chunk[0]);
  }

  const result = fullResult.join("\n").trim();

  if (!arg.translatorNote) {
    cacheTranslation(JSON.stringify([engine, from, to, text]), result);
    if (from !== "auto") {
      cacheTranslation(JSON.stringify([engine, to, from, result]), text);
    }
  }

  return result;
}

async function translateMain(
  text: string,
  arg: { from: string; to: string; host: string; translatorNote?: string },
) {
  const db = appSettings;
  if (db.translatorType === "llm") {
    const tr = arg.to || "en";
    return translateLLM(text, {
      to: tr,
      from: arg.from,
      translatorNote: arg.translatorNote,
    });
  }
  if (db.translatorType === "deepl") {
    const body = {
      text: [text],
      target_lang: arg.to.toLocaleUpperCase(),
      ...(arg.from === "auto"
        ? {}
        : { source_lang: arg.from.toLocaleUpperCase() }),
    };
    const url = db.deeplOptions.freeApi
      ? "https://api-free.deepl.com/v2/translate"
      : "https://api.deepl.com/v2/translate";
    const f = await globalFetch(url, {
      headers: {
        Authorization: "DeepL-Auth-Key " + db.deeplOptions.key,
        "Content-Type": "application/json",
      },
      body: body,
    });

    if (!f.ok) return "ERR::DeepL API Error" + (await f.data);

    return f.data.translations[0].text;
  }
  if (db.translatorType === "deeplX") {
    if (!db.noWaitForTranslate) {
      const now = Date.now();
      const scheduled = Math.max(now, waitTrans);
      waitTrans = scheduled + 3000;
      if (scheduled > now) await sleep(scheduled - now);
    }

    let url = db.deeplXOptions.url ?? "http://localhost:1188";

    if (url.endsWith("/")) url = url.slice(0, -1);

    if (!url.endsWith("/translate")) url += "/translate";

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };

    const body = {
      text: text,
      target_lang: arg.to.toLocaleUpperCase(),
      source_lang: arg.from.toLocaleUpperCase(),
    };

    if (db.deeplXOptions.token.trim() !== "") {
      headers["Authorization"] = "Bearer " + db.deeplXOptions.token;
    }

    //Since the DeepLX API is non-CORS restricted, we can use the plain fetch function
    const f = await globalFetch(url, {
      method: "POST",
      headers: headers,
      body: body,
      plainFetchForce: true,
    });

    if (!f.ok) return "ERR::DeepLX API Error" + (await f.data);

    return f.data.data;
  }
  if (db.translatorType == "bergamot") {
    if (!bergamotTranslate) {
      const bergamotTranslator = await import("./bergamotTranslator");
      bergamotTranslate = bergamotTranslator.bergamotTranslate;
    }

    return bergamotTranslate(text, arg.from, arg.to, false);
  }
  if (db.useExperimentalGoogleTranslator) {
    const hqAvailable = isTauri || isNodeServer || userScriptFetch;

    if (hqAvailable) {
      try {
        const ua = navigator.userAgent;
        const d = await globalFetch(
          `https://translate.google.com/m?tl=${arg.to}&sl=${arg.from}&q=${encodeURIComponent(text)}`,
          {
            headers: {
              "User-Agent": ua,
              Accept: "*/*",
            },
            method: "GET",
          },
        );
        const parser = new DOMParser();
        const dom = parser.parseFromString(d.data, "text/html");
        const result = dom
          .querySelector(".result-container")
          ?.textContent?.trim();
        if (result) return result;
      } catch (error) {}
    }
  }

  const url =
    `https://${arg.host}/translate_a/single?client=gtx&dt=t&sl=${arg.from}&tl=${arg.to}&q=` +
    encodeURIComponent(text);

  const f = await fetch(url, {
    method: "GET",
  });

  const res: Array<Array<[string]>> | string = await f.json();

  if (typeof res === "string") return res;

  if (!res[0] || res[0].length === 0) return text;

  const result = res[0]
    .map((s) => s[0])
    .filter(Boolean)
    .join("")
    .replace(/\* ([^*]+)\*/g, "*$1*")
    .replace(/\*([^*]+) \*/g, "*$1*");
  return result;
}

export async function translateVox(text: string) {
  return jaTrans(text);
}

async function jaTrans(text: string) {
  return await runTranslator(text, "en", "ja");
}

export function isExpTranslator() {
  const db = appSettings;
  return (
    db.translatorType === "llm" ||
    db.translatorType === "deepl" ||
    db.translatorType === "deeplX"
  );
}

export async function translateHTML(
  html: string,
  reverse: boolean,
  charArg: simpleCharacterArgument | string = "",
  chatID: number,
  regenerate = false,
  chatTarget?: ChatExecutionTarget,
): Promise<string> {
  if (!html) return html;

  const targetCharacter =
    chatTarget && activeCharacterState.character?.chaId === chatTarget.characterId
      ? activeCharacterState.character
      : undefined;
  const fallbackSimpleChar: simpleCharacterArgument = {
    type: "simple",
    customscript: [],
    virtualscript: undefined,
    emotionImages: [],
    chaId: "simple",
  };
  let alwaysExistChar:
    | CharacterFields
    | character
    | groupChat
    | simpleCharacterArgument;
  if (charArg !== "") {
    if (typeof charArg === "string") {
      alwaysExistChar =
        targetCharacter ?? activeCharacterState.character ?? fallbackSimpleChar;
    } else alwaysExistChar = charArg;
  } else {
    alwaysExistChar = fallbackSimpleChar;
  }

  const db = appSettings;
  const DoingChat = get(doingChat);
  if (DoingChat) {
    if (isExpTranslator()) {
      if (!(
        db.translatorType === "llm" && (await getLLMCache(html)) !== null
      )) {
        return html;
      }
    }
  }

  if (db.translatorType === "llm") {
    const tr = db.translator || "en";
    const from = db.translatorInputLanguage || "auto";
    const r = await translateLLM(html, { to: tr, from: from, regenerate });
    if (db.playMessageOnTranslateEnd) {
      const audio = new Audio(sendSound);
      audio.play().catch(() => {});
    }

    return applyEdittransRegex(r, charArg, alwaysExistChar, chatID, chatTarget);
  }
  if (db.translatorType == "bergamot" && db.htmlTranslation) {
    const from = activePreset.aiModel.startsWith("novellist")
      ? "ja"
      : "en";
    const to = db.translator || "en";

    if (!bergamotTranslate) {
      const bergamotTranslator = await import("./bergamotTranslator");
      bergamotTranslate = bergamotTranslator.bergamotTranslate;
    }
    const translateNow = bergamotTranslate;

    return applyEdittransRegex(
      await translateNow(html, from, to, true),
      charArg,
      alwaysExistChar,
      chatID,
      chatTarget,
    );
  }
  const dom = new DOMParser().parseFromString(html, "text/html");
  console.log(html);

  let promises: Promise<void>[] = [];
  const superChunked = needSuperChunkedTranslate();
  let translationChunks: { node: Node; text: string }[] = [];
  let translationChunkLength = 0;

  async function translateTranslationChunks(
    force: boolean = false,
    additionalChunkLength = 0,
  ) {
    if (translationChunks.length === 0 || !superChunked) return;

    if (!force && translationChunkLength + additionalChunkLength < 5000) return;

    const currentChunk = translationChunks;
    translationChunks = [];
    translationChunkLength = 0;
    const text = currentChunk.map((chunk) => chunk.text).join("\n■\n");

    const translated = await translate(text, reverse);

    const split = translated.split("■");

    if (split.length !== currentChunk.length) {
      //try translating one by one
      for (const chunk of currentChunk) {
        chunk.node.textContent = await translate(chunk.text, reverse);
      }

      return;
    }

    for (let i = 0; i < split.length; i++) {
      currentChunk[i].node.textContent = split[i];
    }
  }

  async function translateNodeText(
    node: Node,
    reprocessDisplayScript: boolean = false,
  ) {
    const text = node.textContent;
    if (text !== null && text.trim().length !== 0) {
      if (superChunked) {
        await translateTranslationChunks(
          false,
          text.length + (translationChunks.length ? 3 : 0),
        );
        translationChunkLength +=
          text.length + (translationChunks.length ? 3 : 0);
        translationChunks.push({ node, text });
        return;
      }

      const translateChunks = text.split(/\n\n+/g);
      const translatedChunksPromises: Promise<string>[] = [];
      for (const chunk of translateChunks) {
        const translatedPromise = translate(chunk, reverse);
        translatedChunksPromises.push(translatedPromise);
      }

      const translatedChunks = await Promise.all(translatedChunksPromises);
      const translated = translatedChunks.join("\n\n");
      if (!reprocessDisplayScript) {
        node.textContent = translated;
        return;
      }

      const { data: processedTranslated } = await processScriptFull(
        alwaysExistChar,
        translated,
        "editdisplay",
        chatID,
        {},
        chatTarget,
      );
      // If the translation is the same, don't replace the node
      if (translated == processedTranslated) {
        node.textContent = processedTranslated;
        applyMarkdownToNode(node);
        return;
      }

      // Replace the old node with the new one
      const newNode = document.createElement(
        node.nodeType === Node.TEXT_NODE ? "span" : node.nodeName,
      );
      newNode.innerHTML = processedTranslated;
      node.parentNode?.replaceChild(newNode, node);
      applyMarkdownToNode(newNode);
    }
  }

  // Recursive function to translate all text nodes
  async function translateNode(node: Node, parent?: Node): Promise<void> {
    if (node.nodeType === Node.TEXT_NODE) {
      // Translate the text content of the node
      if (node.textContent && parent) {
        const parentName = parent.nodeName.toLowerCase();
        if (parentName === "script" || parentName === "style") return;

        if (promises.length > 10) {
          await Promise.all(promises);
          promises = [];
        }
        if (superChunked) await translateNodeText(node);
        else promises.push(translateNodeText(node));
      }
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      // Translate child nodes
      //skip if it's a script or style tag
      if (
        node.nodeName.toLowerCase() === "script" ||
        node.nodeName.toLowerCase() === "style"
      ) {
        return;
      }

      // combineTranslation feature
      if (
        db.combineTranslation &&
        node.nodeName.toLowerCase() === "p" &&
        node instanceof HTMLElement
      ) {
        const children = Array.from(node.childNodes);
        const blacklist = [
          "img",
          "iframe",
          "script",
          "style",
          "div",
          "button",
          "audio",
          "video",
        ];
        const hasBlacklistChild = children.some((child) =>
          blacklist.includes(child.nodeName.toLowerCase()),
        );
        if (
          !hasBlacklistChild &&
          (node as Element)?.getAttribute("translate") !== "no"
        ) {
          const text = getNodetextToSentence(node);
          const sentences = text.split("\n");
          if (sentences.length > 1) {
            // Multiple sentences seperated by <br> tags
            // reconstruct the p tag
            node.innerHTML = "";
            for (const sentence of sentences) {
              const newNode = document.createElement("span");
              newNode.textContent = sentence;
              node.appendChild(newNode);
              await translateNodeText(newNode, true);
              node.appendChild(document.createElement("br"));
            }
          } else {
            // Single sentence
            node.innerHTML = sentences[0];
            await translateNodeText(node, true);
          }
          return;
        }
      }

      for (const child of Array.from(node.childNodes)) {
        if (
          node.nodeType === Node.ELEMENT_NODE &&
          (node as Element)?.getAttribute("translate") === "no"
        ) {
          continue;
        }

        await translateNode(child, node);
      }
    }
  }

  // Start translation from the body element
  await translateNode(dom.body);

  await translateTranslationChunks(true, 0);

  await Promise.all(promises);
  // Serialize the DOM back to HTML
  const serializer = new XMLSerializer();
  let translatedHTML = serializer.serializeToString(dom);
  // Remove the outer <html|body|head> tags
  translatedHTML = translatedHTML.replace(/<\/?(html|body|head)[^>]*>/g, "");

  translatedHTML = applyEdittransRegex(
    translatedHTML,
    charArg,
    alwaysExistChar,
    chatID,
    chatTarget,
  );

  // console.log(html)
  // console.log(translatedHTML)
  // Return the translated HTML, excluding the outer <body> tags if needed
  return translatedHTML;
}

function needSuperChunkedTranslate() {
  return appSettings.translatorType === "deeplX";
}

//TODO arg.to 와 arg.from는 언어 이름인데 따로 타입으로 정의해야할 듯
async function translateLLM(
  text: string,
  arg: {
    to: string;
    from: string;
    regenerate?: boolean;
    translatorNote?: string;
  },
): Promise<string> {
  if (!arg.regenerate) {
    const cacheMatch = await LLMCacheStorage.getItem<string>(text);
    if (cacheMatch !== null) return cacheMatch as string;
  }

  //TODO 문법 정의하는 곳에 넣기
  const styleDecodeRegex = /\<risu-style\>(.+?)\<\/risu-style\>/gms;
  const styleDecodes: string[] = [];
  text = text.replace(styleDecodeRegex, (match, p1) => {
    styleDecodes.push(p1);
    return `<style-data style-index="${styleDecodes.length - 1}"></style-data>`;
  });

  // const db = appSettings;
  const charIndex = get(selectedCharID);
  const currentChar = charactersState.list[charIndex];
  let translatorNote = "";
  console.log(arg.translatorNote);
  if (arg.translatorNote) translatorNote = arg.translatorNote;
  else if (currentChar?.type === "character") {
    translatorNote = currentChar.translatorNote ?? "";
  } else translatorNote = "";

  console.log(translatorNote);

  let formated: OpenAIChat[] = [];
  const preset = getCurrentTranslatorPreset();
  let prompt = preset.prompt || defaultTranslatorPrompt;
  const parsedPrompt = parseChatML(
    prompt
      .replaceAll("{{slot::from}}", arg.from)
      .replaceAll("{{slot}}", arg.to)
      .replaceAll("{{solt::content}}", text)
      .replaceAll("{{slot::content}}", text)
      .replaceAll("{{slot::tnote}}", translatorNote),
  );
  if (parsedPrompt) formated = parsedPrompt;
  else {
    prompt = prompt
      .replaceAll("{{slot}}", arg.to)
      .replaceAll("{{slot::tnote}}", translatorNote)
      .replaceAll("{{slot::from}}", arg.from);
    formated = [
      {
        role: "system",
        content: prompt,
      },
      {
        role: "user",
        content: text,
      },
    ];
  }
  const rq = await requestChatData(
    {
      formated,
      bias: {},
      useStreaming: false,
      noMultiGen: true,
      maxTokens: preset.maxResponse,
    },
    "translate",
  );

  if (rq.type === "fail") {
    alertError(rq.result);
    return text;
  }
  if (rq.type === "streaming" || rq.type === "multiline") {
    alertError("Unexpected response type");
    return text;
  }
  const result = rq.result
    .replace(/<style-data style-index="(\d+)" ?\/?>/g, (match, p1) => {
      return styleDecodes[parseInt(p1)] ?? "";
    })
    .replace(/<\/style-data>/g, "");
  await LLMCacheStorage.setItem(text, result);
  return result;
}

export async function getLLMCache(text: string): Promise<string | null> {
  return await LLMCacheStorage.getItem(text);
}

export async function searchLLMCache(
  partialKey: string,
): Promise<{ key: string; value: string }[]> {
  const results: { key: string; value: string }[] = [];
  await LLMCacheStorage.iterate<string, void>((value, key) => {
    if (key.includes(partialKey)) results.push({ key, value });
  });
  return results;
}

export async function setLLMCache(key: string, value: string): Promise<void> {
  await LLMCacheStorage.setItem(key, value);
}

export async function exportLLMCacheAsJSON(): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  await LLMCacheStorage.iterate<string, void>((value, key) => {
    result[key] = value;
  });
  return result;
}

export async function importLLMCacheFromJSON(
  data: Record<string, string>,
): Promise<{ count: number; failed: number }> {
  let count = 0;
  let failed = 0;
  for (const [key, value] of Object.entries(data)) {
    try {
      await LLMCacheStorage.setItem(key, value);
      count++;
    } catch {
      failed++;
    }
  }

  return { count, failed };
}

export async function clearLLMCache(): Promise<void> {
  await LLMCacheStorage.clear();
}

interface pEdittransScript {
  script: customscript;
  flag: string;
  order: number;
  actions: string[];
}

export function applyEdittransRegex(
  text: string,
  charArg: simpleCharacterArgument | string,
  alwaysExistChar:
    | CharacterFields
    | character
    | groupChat
    | simpleCharacterArgument,
  chatID = -1,
  chatTarget?: ChatExecutionTarget,
): string {
  if (charArg === "") return text;

  const db = appSettings;
  const targetCharacter =
    chatTarget && activeCharacterState.character?.chaId === chatTarget.characterId
      ? activeCharacterState.character
      : undefined;
  const targetChat =
    chatTarget && activeCharacterState.activeChat?.id === chatTarget.chatId
      ? activeCharacterState.activeChat
      : undefined;
  const moduleCharacter =
    targetCharacter ??
    (alwaysExistChar.type === "simple" ? undefined : alwaysExistChar);
  let scripts: customscript[] = [];
  scripts = (activePreset.regex ?? [])
    .concat(
      getModuleRegexScripts(moduleCharacter, undefined, targetChat) ?? [],
    )
    .concat(alwaysExistChar?.customscript ?? []);

  const parsedScripts: pEdittransScript[] = [];
  let orderChanged = false;

  for (const script of scripts) {
    if (script.type !== "edittrans") continue;

    if (!script.in) continue;

    let flag = "g";
    if (script.ableFlag) flag = script.flag || "g";

    let order = 0;
    const actions: string[] = [];

    //parse custom flags, same as processScriptFull
    flag = flag.replace(/<(.+?)>/g, (v: string, p1: string) => {
      const meta = p1.split(",").map((v) => v.trim());
      for (const m of meta) {
        if (m.startsWith("order ")) {
          order = parseInt(m.substring(6));
          orderChanged = true;
        } else actions.push(m);
      }

      return "";
    });

    if (actions.includes("move_top") || actions.includes("move_bottom")) {
      flag = flag.replace("g", "");
    } //temperary fix

    //remove unsupported flag
    flag = flag.trim().replace(/[^dgimsuvy]/g, "");

    //remove repeated flags
    flag = flag
      .split("")
      .filter((v, i, a) => a.indexOf(v) === i)
      .join("");

    if (flag.length === 0) flag = "u";

    parsedScripts.push({ script, flag, order, actions });
  }

  if (orderChanged) parsedScripts.sort((a, b) => b.order - a.order); //sort by order

  for (const pscript of parsedScripts) {
    try {
      const script = pscript.script;

      let input = script.in;
      if (pscript.actions.includes("cbs")) {
        input = risuChatParser(input, { chatID: chatID });
      }

      const reg = new RegExp(input, pscript.flag);
      const outScript = script.out.replaceAll("$n", "\n");

      if (
        pscript.actions.includes("move_top") ||
        pscript.actions.includes("move_bottom")
      ) {
        const isGlobal = pscript.flag.includes("g");
        const matchAll = isGlobal ? text.matchAll(reg) : [text.match(reg)];
        text = text.replace(reg, "");
        for (const matched of matchAll) {
          if (matched) {
            const inData = matched[0];
            const out = outScript
              .replace(/(?<!\$)\$[0-9]+/g, (v) => {
                const index = parseInt(v.substring(1));
                if (index < matched.length) return matched[index];

                return v;
              })
              .replace(/\$\&/g, inData)
              //kept identical to processScriptFull, where parseInt on a group name never resolves
              .replace(/(?<!\$)\$<([^>]+)>/g, (v) => {
                const groupName = parseInt(v.substring(2, v.length - 1));
                if (matched.groups && matched.groups[groupName]) {
                  return matched.groups[groupName];
                }

                return v;
              });
            if (pscript.actions.includes("move_top")) text = out + "\n" + text;
            else text = text + "\n" + out;
          }
        }
      } else text = text.replace(reg, outScript);
    } catch (error) {
      console.error(error);
    }
  }

  return text;
}
