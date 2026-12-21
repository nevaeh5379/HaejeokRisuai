import type {
  triggerConditionsVar,
  triggerEffectV2,
} from "./triggersAdvanced.ts";

export * from "./triggersAdvanced.ts";

/** Upstream trigger data, `kwaroran/Risuai@39f1ac1472d0ef6907ee933c4cf25182ee2aec9f`. */
export interface triggerscript {
  comment: string;
  type: "start" | "manual" | "output" | "input" | "display" | "request";
  conditions: triggerCondition[];
  effect: triggerEffect[];
  lowLevelAccess?: boolean;
}

export type triggerCondition =
  triggerConditionsVar | triggerConditionsExists | triggerConditionsChatIndex;

export type triggerEffect = triggerEffectV1 | triggerCode | triggerEffectV2;

export type triggerEffectV1 =
  | triggerEffectCutChat
  | triggerEffectModifyChat
  | triggerEffectImgGen
  | triggerEffectRegex
  | triggerEffectRunLLM
  | triggerEffectCheckSimilarity
  | triggerEffectSendAIprompt
  | triggerEffectShowAlert
  | triggerEffectSetvar
  | triggerEffectSystemPrompt
  | triggerEffectImpersonate
  | triggerEffectCommand
  | triggerEffectStop
  | triggerEffectRunTrigger
  | triggerEffectRunAxLLM;

export type triggerCode = {
  type: "triggercode" | "triggerlua";
  code: string;
};

export type triggerConditionsChatIndex = {
  type: "chatindex";
  value: string;
  operator: "=" | "!=" | ">" | "<" | ">=" | "<=" | "null" | "true";
};

export type triggerConditionsExists = {
  type: "exists";
  value: string;
  type2: "strict" | "loose" | "regex";
  depth: number;
};

export interface triggerEffectSetvar {
  type: "setvar";
  operator: "=" | "+=" | "-=" | "*=" | "/=";
  var: string;
  value: string;
}

export interface triggerEffectCutChat {
  type: "cutchat";
  start: string;
  end: string;
}

export interface triggerEffectModifyChat {
  type: "modifychat";
  index: string;
  value: string;
}

export interface triggerEffectSystemPrompt {
  type: "systemprompt";
  location: "start" | "historyend" | "promptend";
  value: string;
}

export interface triggerEffectImpersonate {
  type: "impersonate";
  role: "user" | "char";
  value: string;
}

export interface triggerEffectCommand {
  type: "command";
  value: string;
}

export interface triggerEffectRegex {
  type: "extractRegex";
  value: string;
  regex: string;
  flags: string;
  result: string;
  inputVar: string;
}

export interface triggerEffectShowAlert {
  type: "showAlert";
  alertType: string;
  value: string;
  inputVar: string;
}

export interface triggerEffectRunTrigger {
  type: "runtrigger";
  value: string;
}

export interface triggerEffectStop {
  type: "stop";
}

export interface triggerEffectSendAIprompt {
  type: "sendAIprompt";
}

export interface triggerEffectImgGen {
  type: "runImgGen";
  value: string;
  negValue: string;
  inputVar: string;
}

export interface triggerEffectCheckSimilarity {
  type: "checkSimilarity";
  source: string;
  value: string;
  inputVar: string;
}

export interface triggerEffectRunLLM {
  type: "runLLM";
  value: string;
  inputVar: string;
}

export interface triggerEffectRunAxLLM {
  type: "runAxLLM";
  value: string;
  inputVar: string;
}

export type additonalSysPrompt = {
  start: string;
  historyend: string;
  promptend: string;
};
