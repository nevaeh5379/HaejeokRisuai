import { z } from "zod";

/**
 * Zod schema for trigger conditions, mirrored from the protocol trigger types.
 * 프로토콜 트리거 타입에서 미러한 트리거 조건 Zod 스키마.
 */
export const triggerConditionSchema = z.union([
  z.strictObject({ type: z.enum(["var", "value"]), var: z.string(), value: z.string(), operator: z.enum(["=", "!=", ">", "<", ">=", "<=", "null", "true"]), }),
  z.strictObject({ type: z.literal("exists"), value: z.string(), type2: z.enum(["strict", "loose", "regex"]), depth: z.number(), }),
  z.strictObject({ type: z.literal("chatindex"), value: z.string(), operator: z.enum(["=", "!=", ">", "<", ">=", "<=", "null", "true"]), }),
]);

/**
 * Zod schema for trigger effects, mirrored from the protocol trigger types.
 * 프로토콜 트리거 타입에서 미러한 트리거 이펙트 Zod 스키마.
 */
export const triggerEffectSchema = z.union([
  z.strictObject({ type: z.literal("cutchat"), start: z.string(), end: z.string(), }),
  z.strictObject({ type: z.literal("modifychat"), index: z.string(), value: z.string(), }),
  z.strictObject({ type: z.literal("runImgGen"), value: z.string(), negValue: z.string(), inputVar: z.string(), }),
  z.strictObject({ type: z.literal("extractRegex"), value: z.string(), regex: z.string(), flags: z.string(), result: z.string(), inputVar: z.string(), }),
  z.strictObject({ type: z.literal("runLLM"), value: z.string(), inputVar: z.string(), }),
  z.strictObject({ type: z.literal("checkSimilarity"), source: z.string(), value: z.string(), inputVar: z.string(), }),
  z.strictObject({ type: z.literal("sendAIprompt"), }),
  z.strictObject({ type: z.literal("showAlert"), alertType: z.string(), value: z.string(), inputVar: z.string(), }),
  z.strictObject({ type: z.literal("setvar"), operator: z.enum(["=", "+=", "-=", "*=", "/="]), var: z.string(), value: z.string(), }),
  z.strictObject({ type: z.literal("systemprompt"), location: z.enum(["start", "historyend", "promptend"]), value: z.string(), }),
  z.strictObject({ type: z.literal("impersonate"), role: z.enum(["user", "char"]), value: z.string(), }),
  z.strictObject({ type: z.literal("command"), value: z.string(), }),
  z.strictObject({ type: z.literal("stop"), }),
  z.strictObject({ type: z.literal("runtrigger"), value: z.string(), }),
  z.strictObject({ type: z.literal("runAxLLM"), value: z.string(), inputVar: z.string(), }),
  z.strictObject({ type: z.enum(["triggercode", "triggerlua"]), code: z.string(), }),
  z.strictObject({ type: z.literal("v2Header"), code: z.optional(z.string()), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2If"), condition: z.enum(["=", "!=", ">", "<", ">=", "<="]), targetType: z.enum(["var", "value"]), target: z.string(), source: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2Else"), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2EndIndent"), endOfLoop: z.optional(z.boolean()), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2SetVar"), operator: z.enum(["=", "+=", "-=", "*=", "/=", "%="]), var: z.string(), valueType: z.enum(["var", "value"]), value: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2Loop"), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2BreakLoop"), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2RunTrigger"), target: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2ConsoleLog"), sourceType: z.enum(["var", "value"]), source: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2StopTrigger"), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2CutChat"), start: z.string(), startType: z.enum(["var", "value"]), end: z.string(), endType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2ModifyChat"), index: z.string(), indexType: z.enum(["var", "value"]), value: z.string(), valueType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2SystemPrompt"), location: z.enum(["start", "historyend", "promptend"]), value: z.string(), valueType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2Impersonate"), role: z.enum(["user", "char"]), value: z.string(), valueType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2Command"), value: z.string(), valueType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2SendAIprompt"), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2ImgGen"), value: z.string(), valueType: z.enum(["var", "value"]), negValue: z.string(), negValueType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2CheckSimilarity"), source: z.string(), sourceType: z.enum(["var", "value"]), value: z.string(), valueType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2RunLLM"), value: z.string(), valueType: z.enum(["var", "value"]), model: z.enum(["model", "submodel"]), streaming: z.optional(z.boolean()), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2ShowAlert"), value: z.string(), valueType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2ExtractRegex"), value: z.string(), valueType: z.enum(["var", "value"]), regex: z.string(), regexType: z.enum(["var", "value"]), flags: z.string(), flagsType: z.enum(["var", "value"]), result: z.string(), resultType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetLastMessage"), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetMessageAtIndex"), index: z.string(), indexType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetMessageCount"), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2ModifyLorebook"), target: z.string(), targetType: z.enum(["var", "value"]), value: z.string(), valueType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetLorebook"), target: z.string(), targetType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetLorebookCount"), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetLorebookEntry"), index: z.string(), indexType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2SetLorebookActivation"), index: z.string(), indexType: z.enum(["var", "value"]), value: z.boolean(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetLorebookIndexViaName"), name: z.string(), nameType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2LoopNTimes"), value: z.string(), valueType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2Random"), min: z.string(), minType: z.enum(["var", "value"]), max: z.string(), maxType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetCharAt"), source: z.string(), sourceType: z.enum(["var", "value"]), index: z.string(), indexType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetCharCount"), source: z.string(), sourceType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2ToLowerCase"), source: z.string(), sourceType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2ToUpperCase"), source: z.string(), sourceType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2SetCharAt"), source: z.string(), sourceType: z.enum(["var", "value"]), index: z.string(), indexType: z.enum(["var", "value"]), value: z.string(), valueType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2SplitString"), source: z.string(), sourceType: z.enum(["var", "value"]), delimiter: z.string(), delimiterType: z.enum(["var", "value", "regex"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2JoinArrayVar"), var: z.string(), varType: z.enum(["var", "value"]), delimiter: z.string(), delimiterType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetCharacterDesc"), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2SetCharacterDesc"), value: z.string(), valueType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetPersonaDesc"), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2SetPersonaDesc"), value: z.string(), valueType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2MakeArrayVar"), var: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetArrayVarLength"), var: z.string(), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetArrayVar"), var: z.string(), index: z.string(), indexType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2SetArrayVar"), var: z.string(), index: z.string(), indexType: z.enum(["var", "value"]), value: z.string(), valueType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2PushArrayVar"), var: z.string(), value: z.string(), valueType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2PopArrayVar"), var: z.string(), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2ShiftArrayVar"), var: z.string(), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2UnshiftArrayVar"), var: z.string(), value: z.string(), valueType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2SpliceArrayVar"), var: z.string(), start: z.string(), startType: z.enum(["var", "value"]), item: z.string(), itemType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetFirstMessage"), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2SliceArrayVar"), var: z.string(), start: z.string(), startType: z.enum(["var", "value"]), end: z.string(), endType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetIndexOfValueInArrayVar"), var: z.string(), value: z.string(), valueType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2RemoveIndexFromArrayVar"), var: z.string(), index: z.string(), indexType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2ConcatString"), source1: z.string(), source1Type: z.enum(["var", "value"]), source2: z.string(), source2Type: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetLastUserMessage"), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetLastCharMessage"), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetAlertInput"), display: z.string(), displayType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetAlertSelect"), display: z.string(), displayType: z.enum(["var", "value"]), value: z.string(), valueType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetDisplayState"), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2SetDisplayState"), value: z.string(), valueType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2UpdateGUI"), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2UpdateChatAt"), index: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2Wait"), value: z.string(), valueType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetRequestState"), outputVar: z.string(), index: z.string(), indexType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2SetRequestState"), value: z.string(), valueType: z.enum(["var", "value"]), index: z.string(), indexType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetRequestStateRole"), outputVar: z.string(), index: z.string(), indexType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2SetRequestStateRole"), value: z.string(), valueType: z.enum(["var", "value"]), index: z.string(), indexType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetRequestStateLength"), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2IfAdvanced"), condition: z.enum(["=", "!=", ">", "<", ">=", "<=", "≒", "∋", "∈", "∌", "∉", "≡"]), targetType: z.enum(["var", "value"]), target: z.string(), sourceType: z.enum(["var", "value"]), source: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2QuickSearchChat"), value: z.string(), valueType: z.enum(["var", "value"]), condition: z.enum(["loose", "strict", "regex"]), depth: z.string(), depthType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2StopPromptSending"), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2Tokenize"), indent: z.number(), value: z.string(), valueType: z.enum(["var", "value"]), outputVar: z.string(), }),
  z.strictObject({ type: z.literal("v2GetAllLorebooks"), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetLorebookByName"), name: z.string(), nameType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetLorebookByIndex"), index: z.string(), indexType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2CreateLorebook"), name: z.string(), nameType: z.enum(["var", "value"]), key: z.string(), keyType: z.enum(["var", "value"]), content: z.string(), contentType: z.enum(["var", "value"]), insertOrder: z.string(), insertOrderType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2ModifyLorebookByIndex"), index: z.string(), indexType: z.enum(["var", "value"]), name: z.string(), nameType: z.enum(["var", "value"]), key: z.string(), keyType: z.enum(["var", "value"]), content: z.string(), contentType: z.enum(["var", "value"]), insertOrder: z.string(), insertOrderType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2DeleteLorebookByIndex"), index: z.string(), indexType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetLorebookCountNew"), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2SetLorebookAlwaysActive"), index: z.string(), indexType: z.enum(["var", "value"]), value: z.boolean(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2RegexTest"), value: z.string(), valueType: z.enum(["var", "value"]), regex: z.string(), regexType: z.enum(["var", "value"]), flags: z.string(), flagsType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetReplaceGlobalNote"), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2SetReplaceGlobalNote"), value: z.string(), valueType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetAuthorNote"), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2SetAuthorNote"), value: z.string(), valueType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2MakeDictVar"), var: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetDictVar"), var: z.string(), varType: z.enum(["var", "value"]), key: z.string(), keyType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2SetDictVar"), var: z.string(), varType: z.enum(["var", "value"]), key: z.string(), keyType: z.enum(["var", "value"]), value: z.string(), valueType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2DeleteDictKey"), var: z.string(), varType: z.enum(["var", "value"]), key: z.string(), keyType: z.enum(["var", "value"]), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2HasDictKey"), var: z.string(), varType: z.enum(["var", "value"]), key: z.string(), keyType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2ClearDict"), var: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetDictSize"), var: z.string(), varType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetDictKeys"), var: z.string(), varType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2GetDictValues"), var: z.string(), varType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2Calculate"), expression: z.string(), expressionType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2ReplaceString"), source: z.string(), sourceType: z.enum(["var", "value"]), regex: z.string(), regexType: z.enum(["var", "value"]), result: z.string(), resultType: z.enum(["var", "value"]), replacement: z.string(), replacementType: z.enum(["var", "value"]), flags: z.string(), flagsType: z.enum(["var", "value"]), outputVar: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2Comment"), value: z.string(), indent: z.number(), }),
  z.strictObject({ type: z.literal("v2DeclareLocalVar"), var: z.string(), value: z.string(), valueType: z.enum(["var", "value"]), indent: z.number(), }),
]);

/**
 * Zod schema for a raw trigger effect entry used before full trigger normalization.
 * 전체 트리거 정규화 전에 사용하는 원시 트리거 이펙트 엔트리의 Zod 스키마.
 */
export const rawTriggerEffectSchema = z.object({
  type: z.string(),
  code: z.string().optional(),
});

/**
 * Zod schema for a raw trigger script entry parsed from external JSON or persistence.
 * 외부 JSON 또는 저장소에서 파싱하는 원시 트리거 스크립트 엔트리의 Zod 스키마.
 */
export const rawTriggerScriptSchema = z.object({
  comment: z.string().optional(),
  type: z.string().optional(),
  conditions: z.array(triggerConditionSchema).optional(),
  effect: z.array(rawTriggerEffectSchema).optional(),
  lowLevelAccess: z.boolean().optional(),
  subModel: z.string().optional(),
  sourceModuleId: z.string().optional(),
  sandboxGroupId: z.string().optional(),
  sandboxGroupName: z.string().optional(),
  sandboxInstanceId: z.string().optional(),
  sandboxOwnerModuleIds: z.array(z.string()).optional(),
  sandboxModuleIds: z.array(z.string()).optional(),
});

/**
 * Zod schema for one trigger script entry.
 * 트리거 스크립트 엔트리 하나의 Zod 스키마.
 */
export const triggerscriptSchema = z.strictObject({
  comment: z.string(),
  type: z.enum(["start", "manual", "output", "input", "display", "request"]),
  lowLevelAccess: z.optional(z.boolean()),
  subModel: z.optional(z.string()),
  conditions: z.array(triggerConditionSchema),
  effect: z.array(triggerEffectSchema),
  sourceModuleId: z.string().optional(),
  sandboxGroupId: z.string().optional(),
  sandboxGroupName: z.string().optional(),
  sandboxInstanceId: z.string().optional(),
  sandboxOwnerModuleIds: z.array(z.string()).optional(),
  sandboxModuleIds: z.array(z.string()).optional(),
});
