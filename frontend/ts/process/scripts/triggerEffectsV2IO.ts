import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import { displayController } from "../../chatRender";
import { alertInput, alertNormal, alertSelect } from "../../gui/alert";
import { parseChatML } from "../../parser/chatML";
import { sleep } from "../../util/util";
import { tokenize } from "../../tokenizer/tokenizer";
import { writeInlayImage } from "../files/inlays";
import { generateAIImage } from "../image/stableDiff";
import { HypaProcesser } from "../memory/hypamemory";
import { requestChatData } from "../request/chatRequestOrchestrator";
import { getMatchGroup, type EffectHandlerEntry } from "./triggerEffectTypes";
import type { TriggerRuntime } from "./triggerRuntime";
import {
  getArrayItem,
  parseJsonChatArrayText,
  type DisplayChatEntry,
} from "./triggerJson";
import type { triggerscript } from "../../../../shared/protocol/domain/triggers.ts";

type EffectLike = Parameters<EffectHandlerEntry[1]>[2];

async function collectStreamingText(
  stream: ReadableStream<{ [key: string]: string }>,
): Promise<string> {
  const reader = stream.getReader();
  let lastChunk = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (value) {
      const firstKey = Object.keys(value)[0];
      if (firstKey) lastChunk = value[firstKey] ?? lastChunk;
    }
    if (done) break;
  }
  return lastChunk;
}

async function handleV2ImgGen(
  runtime: TriggerRuntime,
  trigger: triggerscript,
  effect: EffectLike,
): Promise<void> {
  if (effect.type !== "v2ImgGen") return;
  if (!trigger.lowLevelAccess) return;
  const value = runtime.resolveValue(effect.value, effect.valueType);
  const negValue = runtime.resolveValue(effect.negValue, effect.negValueType);
  const gen = await generateAIImage(value, runtime.char, negValue, "inlay");
  if (!gen) {
    runtime.setVarText(effect.outputVar, "null");
    return;
  }
  const imgHTML = new Image();
  imgHTML.src = gen;
  const inlay = await writeInlayImage(imgHTML);
  runtime.setVarText(effect.outputVar, `{{inlay::${inlay}}}`);
}

async function handleV2CheckSimilarity(
  runtime: TriggerRuntime,
  trigger: triggerscript,
  effect: EffectLike,
): Promise<void> {
  if (effect.type !== "v2CheckSimilarity") return;
  if (!trigger.lowLevelAccess) return;
  const source = runtime.resolveValue(effect.source, effect.sourceType);
  const value = runtime.resolveValue(effect.value, effect.valueType);
  const processer = new HypaProcesser();
  await processer.addText(value.split("§"));
  const val = await processer.similaritySearch(source);
  runtime.setVarText(effect.outputVar, val.join("§"));
}

async function handleV2RunLLM(
  runtime: TriggerRuntime,
  trigger: triggerscript,
  effect: EffectLike,
): Promise<void> {
  if (effect.type !== "v2RunLLM") return;
  if (!trigger.lowLevelAccess) return;
  const value = runtime.resolveValue(effect.value, effect.valueType);
  const promptbody: OpenAIChat[] = parseChatML(value) ?? [
    { role: "user", content: value },
  ];
  const result = await requestChatData(
    {
      formated: promptbody,
      bias: {},
      useStreaming: effect.streaming ?? false,
      noMultiGen: true,
      currentChar: runtime.char,
      triggerTarget: runtime.target,
      staticModel:
        effect.model === "submodel" && runtime.enableModuleSubModel
          ? trigger.subModel
          : undefined,
      sourceModuleId: trigger.sourceModuleId,
      moduleSandboxGroupId: trigger.sandboxGroupId,
    },
    effect.model,
  );
  if (result.type === "fail" || result.type === "multiline") {
    runtime.setVarText(effect.outputVar, "null");
    return;
  }
  if (result.type === "streaming") {
    runtime.setVarText(
      effect.outputVar,
      await collectStreamingText(result.result),
    );
    return;
  }
  runtime.setVarText(effect.outputVar, result.result);
}

function handleV2ShowAlert(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2ShowAlert") return;
  if (runtime.arg.displayMode) {
    runtime.aborted = true;
    return;
  }
  const value = runtime.resolveValue(effect.value, effect.valueType);
  alertNormal(value);
}

function expandRegexResult(
  template: string,
  match: RegExpExecArray,
): string {
  return template
    .replace(/\$[0-9]+/g, (token) => {
      const index = Number(token.slice(1));
      return getMatchGroup(match, index) || "";
    })
    .replace(/\$&/g, getMatchGroup(match, 0))
    .replace(/\$\$/g, "$");
}

function handleV2ExtractRegex(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2ExtractRegex") return;
  const value = runtime.resolveValue(effect.value, effect.valueType);
  const regexValue = runtime.resolveValue(effect.regex, effect.regexType);
  const flagsValue = runtime.resolveValue(effect.flags, effect.flagsType);
  const regex = new RegExp(regexValue, flagsValue);
  const regexResult = regex.exec(value);
  const resultValue = runtime.resolveValue(effect.result, effect.resultType);
  const result =
    regexResult !== null
      ? expandRegexResult(resultValue, regexResult)
      : resultValue
          .replace(/\$[0-9]+/g, "")
          .replace(/\$&/g, "")
          .replace(/\$\$/g, "$");
  runtime.setVarText(effect.outputVar, result);
}

async function handleV2GetAlertInput(
  runtime: TriggerRuntime,
  effect: EffectLike,
): Promise<void> {
  if (effect.type !== "v2GetAlertInput") return;
  if (runtime.arg.displayMode) {
    runtime.aborted = true;
    return;
  }
  const display = runtime.resolveValue(effect.display, effect.displayType);
  const value = await alertInput(display);
  runtime.setVarText(effect.outputVar, value);
}

async function handleV2GetAlertSelect(
  runtime: TriggerRuntime,
  effect: EffectLike,
): Promise<void> {
  if (effect.type !== "v2GetAlertSelect") return;
  if (runtime.arg.displayMode) {
    runtime.aborted = true;
    return;
  }
  const display = runtime.resolveValue(effect.display, effect.displayType);
  const value = runtime.resolveValue(effect.value, effect.valueType);
  const result = await alertSelect(value.split("|"), display);
  runtime.setVarText(effect.outputVar, result);
}

function handleV2GetDisplayState(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2GetDisplayState") return;
  if (!runtime.arg.displayMode) {
    runtime.aborted = true;
    return;
  }
  runtime.setVarText(effect.outputVar, runtime.arg.displayData ?? "null");
}

function handleV2SetDisplayState(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2SetDisplayState") return;
  if (!runtime.arg.displayMode) {
    runtime.aborted = true;
    return;
  }
  runtime.arg.displayData = runtime.resolveValue(
    effect.value,
    effect.valueType,
  );
}

function handleV2UpdateGUI(): void {
  displayController.reload();
}

function handleV2UpdateChatAt(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2UpdateChatAt") return;
  const idx = Number(effect.index);
  if (!Number.isNaN(idx)) displayController.reload();
}

async function handleV2Wait(runtime: TriggerRuntime, effect: EffectLike): Promise<void> {
  if (effect.type !== "v2Wait") return;
  const value = runtime.resolveNumber(effect.value, effect.valueType);
  await sleep(value * 1000);
}

function requireDisplayChats(runtime: TriggerRuntime): DisplayChatEntry[] {
  const text = runtime.arg.displayData;
  if (!runtime.arg.displayMode || !text) {
    runtime.aborted = true;
    return [];
  }
  const json = parseJsonChatArrayText(text);
  if (!json) throw new Error("Invalid request state JSON");
  return json;
}

function formatDisplayContent(
  content: DisplayChatEntry["content"],
): string {
  if (content === undefined) return "null";
  if (typeof content === "string") return content;
  return JSON.stringify(content);
}

function handleV2GetRequestState(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2GetRequestState") return;
  const json = requireDisplayChats(runtime);
  if (runtime.aborted) return;
  const index = runtime.resolveNumber(effect.index, effect.indexType);
  const content = getArrayItem(json, index)?.content;
  runtime.setVarText(effect.outputVar, formatDisplayContent(content));
}

function handleV2SetRequestState(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2SetRequestState") return;
  const json = requireDisplayChats(runtime);
  if (runtime.aborted) return;
  const index = runtime.resolveNumber(effect.index, effect.indexType);
  const value = runtime.resolveValue(effect.value, effect.valueType);
  const entry = getArrayItem(json, index);
  if (entry) entry.content = value;
  runtime.arg.displayData = JSON.stringify(json);
}

function handleV2GetRequestStateRole(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2GetRequestStateRole") return;
  const json = requireDisplayChats(runtime);
  if (runtime.aborted) return;
  const index = runtime.resolveNumber(effect.index, effect.indexType);
  const role = getArrayItem(json, index)?.role;
  runtime.setVarText(effect.outputVar, role ?? "null");
}

function handleV2SetRequestStateRole(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2SetRequestStateRole") return;
  const json = requireDisplayChats(runtime);
  if (runtime.aborted) return;
  const index = runtime.resolveNumber(effect.index, effect.indexType);
  const value = runtime.resolveValue(effect.value, effect.valueType);
  const entry = getArrayItem(json, index);
  if (
    entry &&
    (value === "user" || value === "assistant" || value === "system")
  ) {
    entry.role = value;
  }
  runtime.arg.displayData = JSON.stringify(json);
}

function handleV2GetRequestStateLength(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2GetRequestStateLength") return;
  const json = requireDisplayChats(runtime);
  if (runtime.aborted) return;
  runtime.setVarText(effect.outputVar, json.length.toString());
}

function matchesQuickSearch(
  condition: "loose" | "strict" | "regex",
  haystack: string,
  needle: string,
): boolean {
  if (condition === "strict") return haystack.split(" ").includes(needle);
  if (condition === "loose") {
    return haystack.toLowerCase().includes(needle.toLowerCase());
  }
  return new RegExp(needle).test(haystack);
}

function handleV2QuickSearchChat(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2QuickSearchChat") return;
  const value = runtime.resolveValue(effect.value, effect.valueType);
  const depth = runtime.resolveNumber(effect.depth, effect.depthType);
  if (Number.isNaN(depth)) {
    runtime.setVarText(effect.outputVar, "0");
    return;
  }
  const haystack = runtime.chat.message
    .slice(0 - depth)
    .map((item) => item.data)
    .join(" ");
  const pass = matchesQuickSearch(effect.condition, haystack, value);
  runtime.setVarText(effect.outputVar, pass ? "1" : "0");
}

async function handleV2Tokenize(
  runtime: TriggerRuntime,
  effect: EffectLike,
): Promise<void> {
  if (effect.type !== "v2Tokenize") return;
  const value = runtime.resolveValue(effect.value, effect.valueType);
  const count = await tokenize(value);
  runtime.setVarText(effect.outputVar, count.toString());
}

function handleV2RegexTest(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2RegexTest") return;
  try {
    const value = runtime.resolveValue(effect.value, effect.valueType);
    const regexPattern = runtime.resolveValue(effect.regex, effect.regexType);
    const flags = runtime.resolveValue(effect.flags, effect.flagsType);
    const regex = new RegExp(regexPattern, flags);
    runtime.setVarText(effect.outputVar, regex.test(value) ? "1" : "0");
  } catch {
    runtime.setVarText(effect.outputVar, "0");
  }
}

export const v2IOEffectHandlers: readonly EffectHandlerEntry[] = [
  ["v2ImgGen", (r, t, e) => handleV2ImgGen(r, t, e)],
  ["v2CheckSimilarity", (r, t, e) => handleV2CheckSimilarity(r, t, e)],
  ["v2RunLLM", (r, t, e) => handleV2RunLLM(r, t, e)],
  ["v2ShowAlert", (r, _t, e) => handleV2ShowAlert(r, e)],
  ["v2ExtractRegex", (r, _t, e) => handleV2ExtractRegex(r, e)],
  ["v2GetAlertInput", (r, _t, e) => handleV2GetAlertInput(r, e)],
  ["v2GetAlertSelect", (r, _t, e) => handleV2GetAlertSelect(r, e)],
  ["v2GetDisplayState", (r, _t, e) => handleV2GetDisplayState(r, e)],
  ["v2SetDisplayState", (r, _t, e) => handleV2SetDisplayState(r, e)],
  ["v2UpdateGUI", () => handleV2UpdateGUI()],
  ["v2UpdateChatAt", (r, _t, e) => handleV2UpdateChatAt(r, e)],
  ["v2Wait", (r, _t, e) => handleV2Wait(r, e)],
  ["v2GetRequestState", (r, _t, e) => handleV2GetRequestState(r, e)],
  ["v2SetRequestState", (r, _t, e) => handleV2SetRequestState(r, e)],
  ["v2GetRequestStateRole", (r, _t, e) => handleV2GetRequestStateRole(r, e)],
  ["v2SetRequestStateRole", (r, _t, e) => handleV2SetRequestStateRole(r, e)],
  [
    "v2GetRequestStateLength",
    (r, _t, e) => handleV2GetRequestStateLength(r, e),
  ],
  ["v2QuickSearchChat", (r, _t, e) => handleV2QuickSearchChat(r, e)],
  ["v2Tokenize", (r, _t, e) => handleV2Tokenize(r, e)],
  ["v2RegexTest", (r, _t, e) => handleV2RegexTest(r, e)],
];
