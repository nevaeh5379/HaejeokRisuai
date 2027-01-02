import { alertError, alertInput, alertNormal, alertSelect } from "../../gui/alert";
import { parseChatML } from "../../parser/chatML";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import { generateAIImage } from "../image/stableDiff";
import { writeInlayImage } from "../files/inlays";
import { runScripted } from "../lua";
import { HypaProcesser } from "../memory/hypamemory";
import { requestChatData } from "../request/chatRequestOrchestrator";
import { processMultiCommand } from "../chat/command";
import {
  applyVarOperator,
  getMatchGroup,
  parseNumericVar,
  type EffectHandlerEntry,
} from "./triggerEffectTypes";
import type { TriggerRuntime } from "./triggerRuntime";
import type { triggerscript } from "../../../../shared/protocol/domain/triggers.ts";
import { getArrayItem } from "./triggerJson";

function updateNestedTrigger(
  runtime: TriggerRuntime,
  result: Awaited<ReturnType<TriggerRuntime["runNested"]>>,
): void {
  if (!result) return;
  runtime.additonalSysPrompt = result.additonalSysPrompt;
  runtime.chat = result.chat;
  runtime.stopSending = result.stopSending;
}

function handleSetVar(
  runtime: TriggerRuntime,
  _trigger: triggerscript,
  effect: Parameters<EffectHandlerEntry[1]>[2],
): void {
  if (effect.type !== "setvar") return;
  const effectValue = runtime.parseText(effect.value);
  const varKey = runtime.parseText(effect.var);
  const originalVar = parseNumericVar(runtime.getVar(varKey));
  const resultValue = applyVarOperator(
    originalVar,
    effectValue,
    effect.operator,
  );
  runtime.setVar(varKey, resultValue);
}

function handleSystemPrompt(
  runtime: TriggerRuntime,
  _trigger: triggerscript,
  effect: Parameters<EffectHandlerEntry[1]>[2],
): void {
  if (effect.type !== "systemprompt") return;
  const effectValue = runtime.parseText(effect.value);
  runtime.additonalSysPrompt[effect.location] += effectValue + "\n\n";
}

function handleImpersonate(
  runtime: TriggerRuntime,
  _trigger: triggerscript,
  effect: Parameters<EffectHandlerEntry[1]>[2],
): void {
  if (effect.type !== "impersonate") return;
  const effectValue = runtime.parseText(effect.value);
  const role: "user" | "char" = effect.role === "user" ? "user" : "char";
  runtime.chat.message.push({
    chatId: crypto.randomUUID(),
    illustrations: [],
    role,
    data: effectValue,
    saying: "",
    time: Date.now(),
    generationInfo: {},
    promptInfo: {},
    name: "",
    otherUser: false,
    disabled: false,
    isComment: false,
  });
}

async function handleCommand(
  runtime: TriggerRuntime,
  _trigger: triggerscript,
  effect: Parameters<EffectHandlerEntry[1]>[2],
): Promise<void> {
  if (effect.type !== "command") return;
  const effectValue = runtime.parseText(effect.value);
  await processMultiCommand(effectValue);
}

function handleStop(
  runtime: TriggerRuntime,
  _trigger: triggerscript,
  effect: Parameters<EffectHandlerEntry[1]>[2],
): void {
  if (effect.type !== "stop" && effect.type !== "v2StopPromptSending") return;
  runtime.stopSending = true;
}

async function handleRunTrigger(
  runtime: TriggerRuntime,
  trigger: triggerscript,
  effect: Parameters<EffectHandlerEntry[1]>[2],
): Promise<void> {
  if (effect.type !== "runtrigger") return;
  if (runtime.recursiveCount >= 10 && !trigger.lowLevelAccess) return;
  runtime.recursiveCount++;
  runtime.arg.recursiveCount = runtime.recursiveCount;
  const result = await runtime.runNested(runtime.char, "manual", {
    chat: runtime.chat,
    target: runtime.target,
    recursiveCount: runtime.recursiveCount,
    additonalSysPrompt: runtime.additonalSysPrompt,
    stopSending: runtime.stopSending,
    manualName: effect.value,
    triggerId: runtime.arg.triggerId,
  });
  updateNestedTrigger(runtime, result);
}

function handleCutChat(
  runtime: TriggerRuntime,
  _trigger: triggerscript,
  effect: Parameters<EffectHandlerEntry[1]>[2],
): void {
  if (effect.type !== "cutchat") return;
  const start = Number(runtime.parseText(effect.start));
  const end = Number(runtime.parseText(effect.end));
  runtime.chat.message = runtime.chat.message.slice(start, end);
}

function handleModifyChat(
  runtime: TriggerRuntime,
  _trigger: triggerscript,
  effect: Parameters<EffectHandlerEntry[1]>[2],
): void {
  if (effect.type !== "modifychat") return;
  const index = Number(runtime.parseText(effect.index));
  const value = runtime.parseText(effect.value);
  const message = getArrayItem(runtime.chat.message, index);
  if (message) message.data = value;
}

async function handleAlertChoice(
  runtime: TriggerRuntime,
  alertType: string,
  effectValue: string,
  inputVar: string,
): Promise<void> {
  if (alertType === "normal") {
    alertNormal(effectValue);
    return;
  }
  if (alertType === "error") {
    void alertError(effectValue);
    return;
  }
  if (alertType === "input") {
    const val = await alertInput(effectValue);
    runtime.setVar(inputVar, val);
    return;
  }
  if (alertType === "select") {
    const val = await alertSelect(effectValue.split("§"));
    runtime.setVar(inputVar, val);
  }
}

async function handleShowAlert(
  runtime: TriggerRuntime,
  trigger: triggerscript,
  effect: Parameters<EffectHandlerEntry[1]>[2],
): Promise<void> {
  if (effect.type !== "showAlert") return;
  if (!trigger.lowLevelAccess) return;
  if (runtime.arg.displayMode) {
    runtime.aborted = true;
    return;
  }
  const effectValue = runtime.parseText(effect.value);
  const inputVar = runtime.parseText(effect.inputVar);
  await handleAlertChoice(runtime, effect.alertType, effectValue, inputVar);
}

function handleSendAIprompt(
  runtime: TriggerRuntime,
  trigger: triggerscript,
  effect: Parameters<EffectHandlerEntry[1]>[2],
): void {
  if (effect.type !== "sendAIprompt") return;
  if (!trigger.lowLevelAccess) return;
  runtime.sendAIprompt = true;
}

function resolveLlmOutput(
  result: Awaited<ReturnType<typeof requestChatData>>,
): string {
  if (
    result.type === "fail" ||
    result.type === "streaming" ||
    result.type === "multiline"
  ) {
    return "Error: " + (result.type === "fail" ? result.result : result.type);
  }
  return result.result;
}

async function handleRunLLM(
  runtime: TriggerRuntime,
  trigger: triggerscript,
  effect: Parameters<EffectHandlerEntry[1]>[2],
): Promise<void> {
  if (effect.type !== "runLLM") return;
  if (!trigger.lowLevelAccess) return;
  const effectValue = runtime.parseText(effect.value);
  const promptbody: OpenAIChat[] = parseChatML(effectValue) ?? [
    { role: "user", content: effectValue },
  ];
  const result = await requestChatData(
    {
      formated: promptbody,
      bias: {},
      useStreaming: false,
      noMultiGen: true,
      currentChar: runtime.char,
      triggerTarget: runtime.target,
    },
    "model",
  );
  runtime.setVar(effect.inputVar, resolveLlmOutput(result));
}

async function handleRunAxLLM(
  runtime: TriggerRuntime,
  trigger: triggerscript,
  effect: Parameters<EffectHandlerEntry[1]>[2],
): Promise<void> {
  if (effect.type !== "runAxLLM") return;
  if (!trigger.lowLevelAccess) return;
  const effectValue = runtime.parseText(effect.value);
  const promptbody: OpenAIChat[] = parseChatML(effectValue) ?? [
    { role: "user", content: effectValue },
  ];
  const result = await requestChatData(
    {
      formated: promptbody,
      bias: {},
      useStreaming: false,
      noMultiGen: true,
      currentChar: runtime.char,
      triggerTarget: runtime.target,
      staticModel: runtime.enableModuleSubModel ? trigger.subModel : undefined,
      sourceModuleId: trigger.sourceModuleId,
      moduleSandboxGroupId: trigger.sandboxGroupId,
    },
    "submodel",
  );
  runtime.setVar(effect.inputVar, resolveLlmOutput(result));
}

async function handleCheckSimilarity(
  runtime: TriggerRuntime,
  trigger: triggerscript,
  effect: Parameters<EffectHandlerEntry[1]>[2],
): Promise<void> {
  if (effect.type !== "checkSimilarity") return;
  if (!trigger.lowLevelAccess) return;
  const processer = new HypaProcesser();
  const effectValue = runtime.parseText(effect.value);
  const source = runtime.parseText(effect.source);
  await processer.addText(effectValue.split("§"));
  const val = await processer.similaritySearch(source);
  runtime.setVar(effect.inputVar, val.join("§"));
}

function replaceRegexMatch(
  template: string,
  match: RegExpExecArray,
): string {
  return template
    .replace(/\$[0-9]+/g, (token) => {
      const index = Number(token.slice(1));
      return getMatchGroup(match, index);
    })
    .replace(/\$&/g, match[0])
    .replace(/\$\$/g, "$");
}

function handleExtractRegex(
  runtime: TriggerRuntime,
  trigger: triggerscript,
  effect: Parameters<EffectHandlerEntry[1]>[2],
): void {
  if (effect.type !== "extractRegex") return;
  if (!trigger.lowLevelAccess) return;
  const effectValue = runtime.parseText(effect.value);
  const regex = new RegExp(effect.regex, effect.flags);
  const regexResult = regex.exec(effectValue);
  const result = regexResult
    ? replaceRegexMatch(effect.result, regexResult)
    : "";
  runtime.setVar(effect.inputVar, result);
}

async function handleRunImgGen(
  runtime: TriggerRuntime,
  trigger: triggerscript,
  effect: Parameters<EffectHandlerEntry[1]>[2],
): Promise<void> {
  if (effect.type !== "runImgGen") return;
  if (!trigger.lowLevelAccess) return;
  const effectValue = runtime.parseText(effect.value);
  const negValue = runtime.parseText(effect.negValue);
  const gen = await generateAIImage(effectValue, runtime.char, negValue, "inlay");
  if (!gen) {
    runtime.setVar(effect.inputVar, "Error: Image generation failed");
    return;
  }
  const imgHTML = new Image();
  imgHTML.src = gen;
  const inlay = await writeInlayImage(imgHTML);
  runtime.setVar(effect.inputVar, `{{inlay::${inlay}}}`);
}

async function handleTriggerLua(
  runtime: TriggerRuntime,
  trigger: triggerscript,
  effect: Parameters<EffectHandlerEntry[1]>[2],
): Promise<void> {
  if (effect.type !== "triggerlua") return;
  const sandboxOwners = trigger.sandboxOwnerModuleIds?.length
    ? trigger.sandboxOwnerModuleIds
    : [undefined];
  for (const sandboxOwnerModuleId of sandboxOwners) {
    const triggerCodeResult = await runScripted(effect.code, {
      lowLevelAccess: trigger.lowLevelAccess,
      mode: runtime.mode === "manual" ? runtime.arg.manualName : runtime.mode,
      setVar: (key, value) => runtime.setVar(key, value),
      getVar: (key) => runtime.getVar(key),
      char: runtime.char,
      chat: runtime.chat,
      chatTarget: runtime.target,
      triggerId: runtime.arg.triggerId,
      subModel: runtime.enableModuleSubModel ? trigger.subModel : undefined,
      sourceModuleId: trigger.sourceModuleId,
      sandboxOwnerModuleId,
      sandboxGroupId: trigger.sandboxGroupId,
      sandboxInstanceId: trigger.sandboxInstanceId,
      sandboxModuleIds: trigger.sandboxModuleIds,
    });
    if (triggerCodeResult.stopSending) runtime.stopSending = true;
    if (triggerCodeResult.chat) runtime.chat = triggerCodeResult.chat;
  }
}

export const v1EffectHandlers: readonly EffectHandlerEntry[] = [
  ["setvar", handleSetVar],
  ["systemprompt", handleSystemPrompt],
  ["impersonate", handleImpersonate],
  ["command", handleCommand],
  ["stop", handleStop],
  ["v2StopPromptSending", handleStop],
  ["runtrigger", handleRunTrigger],
  ["cutchat", handleCutChat],
  ["modifychat", handleModifyChat],
  ["showAlert", handleShowAlert],
  ["sendAIprompt", handleSendAIprompt],
  ["runLLM", handleRunLLM],
  ["runAxLLM", handleRunAxLLM],
  ["checkSimilarity", handleCheckSimilarity],
  ["extractRegex", handleExtractRegex],
  ["runImgGen", handleRunImgGen],
  ["triggerlua", handleTriggerLua],
];
