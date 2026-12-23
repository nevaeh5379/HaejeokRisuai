import type {
  triggerConditionsVar,
  triggerEffectV2,
} from "./triggersAdvanced.ts";

export * from "./triggersAdvanced.ts";

export type triggerscript = {
  comment: string;
  type: "start" | "manual" | "output" | "input" | "display" | "request";
  conditions: triggerCondition[];
  effect: triggerEffect[];
  lowLevelAccess?: boolean;
  subModel?: string;
  /** Runtime provenance attached by getModuleTriggers. */
  sourceModuleId?: string;
  /** Runtime-only owners that execute this module trigger in isolated Lua sandboxes. */
  sandboxOwnerModuleIds?: string[];
  /** First-class sandbox provenance. Never persisted with the module definition. */
  sandboxGroupId?: string;
  sandboxGroupName?: string;
  sandboxInstanceId?: string;
  sandboxModuleIds?: string[];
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

export type triggerEffectSetvar = {
  type: "setvar";
  operator: "=" | "+=" | "-=" | "*=" | "/=";
  var: string;
  value: string;
}

export type triggerEffectCutChat = {
  type: "cutchat";
  start: string;
  end: string;
}

export type triggerEffectModifyChat = {
  type: "modifychat";
  index: string;
  value: string;
}

export type triggerEffectSystemPrompt = {
  type: "systemprompt";
  location: "start" | "historyend" | "promptend";
  value: string;
}

export type triggerEffectImpersonate = {
  type: "impersonate";
  role: "user" | "char";
  value: string;
}

export type triggerMode =
  "start" | "manual" | "output" | "input" | "display" | "request";

export type triggerEffectCommand = {
  type: "command";
  value: string;
}

export type triggerEffectRegex = {
  type: "extractRegex";
  value: string;
  regex: string;
  flags: string;
  result: string;
  inputVar: string;
}

export type triggerEffectShowAlert = {
  type: "showAlert";
  alertType: string;
  value: string;
  inputVar: string;
}

export type triggerEffectRunTrigger = {
  type: "runtrigger";
  value: string;
}

export type triggerEffectStop = {
  type: "stop";
}

export type triggerEffectSendAIprompt = {
  type: "sendAIprompt";
}

export type triggerEffectImgGen = {
  type: "runImgGen";
  value: string;
  negValue: string;
  inputVar: string;
}

export type triggerEffectCheckSimilarity = {
  type: "checkSimilarity";
  source: string;
  value: string;
  inputVar: string;
}

export type triggerEffectRunLLM = {
  type: "runLLM";
  value: string;
  inputVar: string;
}

export type triggerEffectRunAxLLM = {
  type: "runAxLLM";
  value: string;
  inputVar: string;
}

export type additonalSysPrompt = {
  start: string;
  historyend: string;
  promptend: string;
};
