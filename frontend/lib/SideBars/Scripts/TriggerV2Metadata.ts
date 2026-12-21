import * as m from "src/paraglide/messages";
import { displayAllowList, requestAllowList } from "src/ts/process/scripts/triggers";
import type { triggerscript } from "@risuai/protocol/domain/triggers.ts";

const effectCategories = {
    'Special': [
        'v2GetDisplayState',
        'v2SetDisplayState',
        'v2GetRequestState',
        'v2SetRequestState',
        'v2GetRequestStateRole',
        'v2SetRequestStateRole',
        'v2GetRequestStateLength'
    ],
    'Control': [
        'v2SetVar',
        'v2DeclareLocalVar',
        'v2Calculate',
        'v2IfAdvanced',
        'v2LoopNTimes',
        'v2Loop',
        'v2BreakLoop',
        'v2Command',
        'v2ConsoleLog',
        'v2RunTrigger',
        'v2StopTrigger',
        'v2Comment'
    ],
    'Chat': [
        'v2CutChat',
        'v2ModifyChat',
        'v2Impersonate',
        'v2GetLastMessage',
        'v2GetLastUserMessage',
        'v2GetLastCharMessage',
        'v2GetMessageAtIndex',
        'v2GetMessageCount',
        'v2GetFirstMessage',
        'v2QuickSearchChat'
    ],
    'Low Level': [
        'v2SendAIprompt',
        'v2ImgGen',
        'v2CheckSimilarity',
        'v2RunLLM'
    ],
    'Alert': [
        'v2ShowAlert',
        'v2GetAlertInput',
        'v2GetAlertSelect'
    ],
    'Lorebook V2': [
        'v2GetAllLorebooks',
        'v2GetLorebookByName',
        'v2GetLorebookByIndex',
        'v2CreateLorebook',
        'v2ModifyLorebookByIndex',
        'v2DeleteLorebookByIndex',
        'v2GetLorebookCountNew',
        'v2SetLorebookAlwaysActive'
    ],
    'String': [
        'v2RegexTest',
        'v2ExtractRegex',
        'v2GetCharAt',
        'v2GetCharCount',
        'v2ToLowerCase',
        'v2ToUpperCase',
        'v2SetCharAt',
        'v2SplitString',
        'v2ConcatString',
        'v2ReplaceString'
    ],
    'Data': [
        'v2GetCharacterDesc',
        'v2SetCharacterDesc',
        'v2GetPersonaDesc',
        'v2SetPersonaDesc',
        'v2GetReplaceGlobalNote',
        'v2SetReplaceGlobalNote',
        'v2GetAuthorNote',
        'v2SetAuthorNote'
    ],
    'Array': [
        'v2MakeArrayVar',
        'v2GetArrayVarLength',
        'v2GetArrayVar',
        'v2SetArrayVar',
        'v2PushArrayVar',
        'v2PopArrayVar',
        'v2ShiftArrayVar',
        'v2UnshiftArrayVar',
        'v2SpliceArrayVar',
        'v2SliceArrayVar',
        'v2GetIndexOfValueInArrayVar',
        'v2RemoveIndexFromArrayVar',
        'v2JoinArrayVar'
    ],
    'Dictionary': [
        'v2MakeDictVar',
        'v2GetDictVar',
        'v2SetDictVar',
        'v2DeleteDictKey',
        'v2HasDictKey',
        'v2ClearDict',
        'v2GetDictSize',
        'v2GetDictKeys',
        'v2GetDictValues'
    ],
    'Others': [
        'v2Random',
        'v2UpdateGUI',
        'v2SystemPrompt',
        'v2UpdateChatAt',
        'v2Wait',
        'v2StopPromptSending',
        'v2Tokenize'
    ],
    'Deprecated': [
        'v2If',
        'v2ModifyLorebook',
        'v2GetLorebook',
        'v2GetLorebookCount',
        'v2GetLorebookEntry',
        'v2SetLorebookActivation',
        'v2GetLorebookIndexViaName'
    ]
}

const triggerCategoryLabels: Partial<Record<string, () => string>> = {
    Special: m.triggerCategories_Special,
    Control: m.triggerCategories_Control,
    Chat: m.triggerCategories_Chat,
    "Low Level": m["triggerCategories_Low Level"],
    Alert: m.triggerCategories_Alert,
    "Lorebook V2": m["triggerCategories_Lorebook V2"],
    String: m.triggerCategories_String,
    Data: m.triggerCategories_Data,
    Array: m.triggerCategories_Array,
    Others: m.triggerCategories_Others,
    Deprecated: m.triggerCategories_Deprecated
}

const triggerDescriptions: Partial<Record<string, () => string>> = {
    v2Header: m.triggerDesc_v2Header, v2HeaderDesc: m.triggerDesc_v2HeaderDesc,
    v2If: m.triggerDesc_v2If, v2IfDesc: m.triggerDesc_v2IfDesc,
    v2Else: m.triggerDesc_v2Else, v2ElseDesc: m.triggerDesc_v2ElseDesc,
    v2EndIndent: m.triggerDesc_v2EndIndent, v2EndIndentDesc: m.triggerDesc_v2EndIndentDesc,
    v2SetVar: m.triggerDesc_v2SetVar, v2SetVarDesc: m.triggerDesc_v2SetVarDesc,
    v2Loop: m.triggerDesc_v2Loop, v2LoopDesc: m.triggerDesc_v2LoopDesc,
    v2BreakLoop: m.triggerDesc_v2BreakLoop, v2BreakLoopDesc: m.triggerDesc_v2BreakLoopDesc,
    v2RunTrigger: m.triggerDesc_v2RunTrigger, v2RunTriggerDesc: m.triggerDesc_v2RunTriggerDesc,
    v2ConsoleLog: m.triggerDesc_v2ConsoleLog, v2ConsoleLogDesc: m.triggerDesc_v2ConsoleLogDesc,
    v2StopTrigger: m.triggerDesc_v2StopTrigger, v2StopTriggerDesc: m.triggerDesc_v2StopTriggerDesc,
    v2CutChat: m.triggerDesc_v2CutChat, v2CutChatDesc: m.triggerDesc_v2CutChatDesc,
    v2ModifyChat: m.triggerDesc_v2ModifyChat, v2ModifyChatDesc: m.triggerDesc_v2ModifyChatDesc,
    v2SystemPrompt: m.triggerDesc_v2SystemPrompt, v2SystemPromptDesc: m.triggerDesc_v2SystemPromptDesc,
    v2Impersonate: m.triggerDesc_v2Impersonate, v2ImpersonateDesc: m.triggerDesc_v2ImpersonateDesc,
    v2Command: m.triggerDesc_v2Command, v2CommandDesc: m.triggerDesc_v2CommandDesc,
    v2SendAIprompt: m.triggerDesc_v2SendAIprompt, v2SendAIpromptDesc: m.triggerDesc_v2SendAIpromptDesc,
    v2ImgGen: m.triggerDesc_v2ImgGen, v2ImgGenDesc: m.triggerDesc_v2ImgGenDesc,
    v2CheckSimilarity: m.triggerDesc_v2CheckSimilarity, v2CheckSimilarityDesc: m.triggerDesc_v2CheckSimilarityDesc,
    v2RunLLM: m.triggerDesc_v2RunLLM, v2RunLLMDesc: m.triggerDesc_v2RunLLMDesc,
    v2ShowAlert: m.triggerDesc_v2ShowAlert, v2ShowAlertDesc: m.triggerDesc_v2ShowAlertDesc,
    v2ExtractRegex: m.triggerDesc_v2ExtractRegex, v2ExtractRegexDesc: m.triggerDesc_v2ExtractRegexDesc,
    v2RegexTest: m.triggerDesc_v2RegexTest, v2RegexTestDesc: m.triggerDesc_v2RegexTestDesc,
    v2GetLastMessage: m.triggerDesc_v2GetLastMessage, v2GetLastMessageDesc: m.triggerDesc_v2GetLastMessageDesc,
    v2GetMessageAtIndex: m.triggerDesc_v2GetMessageAtIndex, v2GetMessageAtIndexDesc: m.triggerDesc_v2GetMessageAtIndexDesc,
    v2GetMessageCount: m.triggerDesc_v2GetMessageCount, v2GetMessageCountDesc: m.triggerDesc_v2GetMessageCountDesc,
    v2GetLorebook: m.triggerDesc_v2GetLorebook, v2GetLorebookDesc: m.triggerDesc_v2GetLorebookDesc,
    v2GetLorebookCount: m.triggerDesc_v2GetLorebookCount, v2GetLorebookCountDesc: m.triggerDesc_v2GetLorebookCountDesc,
    v2GetLorebookEntry: m.triggerDesc_v2GetLorebookEntry, v2GetLorebookEntryDesc: m.triggerDesc_v2GetLorebookEntryDesc,
    v2SetLorebookActivation: m.triggerDesc_v2SetLorebookActivation, v2SetLorebookActivationDesc: m.triggerDesc_v2SetLorebookActivationDesc,
    v2GetLorebookIndexViaName: m.triggerDesc_v2GetLorebookIndexViaName, v2GetLorebookIndexViaNameDesc: m.triggerDesc_v2GetLorebookIndexViaNameDesc,
    v2ModifyLorebook: m.triggerDesc_v2ModifyLorebook, v2ModifyLorebookDesc: m.triggerDesc_v2ModifyLorebookDesc,
    v2LoopNTimes: m.triggerDesc_v2LoopNTimes, v2LoopNTimesDesc: m.triggerDesc_v2LoopNTimesDesc,
    v2Random: m.triggerDesc_v2Random, v2RandomDesc: m.triggerDesc_v2RandomDesc,
    v2GetCharAt: m.triggerDesc_v2GetCharAt, v2GetCharAtDesc: m.triggerDesc_v2GetCharAtDesc,
    v2GetCharCount: m.triggerDesc_v2GetCharCount, v2GetCharCountDesc: m.triggerDesc_v2GetCharCountDesc,
    v2ToLowerCase: m.triggerDesc_v2ToLowerCase, v2ToLowerCaseDesc: m.triggerDesc_v2ToLowerCaseDesc,
    v2ToUpperCase: m.triggerDesc_v2ToUpperCase, v2ToUpperCaseDesc: m.triggerDesc_v2ToUpperCaseDesc,
    v2SetCharAt: m.triggerDesc_v2SetCharAt, v2SetCharAtDesc: m.triggerDesc_v2SetCharAtDesc,
    v2SplitString: m.triggerDesc_v2SplitString, v2SplitStringDesc: m.triggerDesc_v2SplitStringDesc,
    v2GetCharacterDesc: m.triggerDesc_v2GetCharacterDesc, v2GetCharacterDescDesc: m.triggerDesc_v2GetCharacterDescDesc,
    v2SetCharacterDesc: m.triggerDesc_v2SetCharacterDesc, v2SetCharacterDescDesc: m.triggerDesc_v2SetCharacterDescDesc,
    v2GetPersonaDesc: m.triggerDesc_v2GetPersonaDesc, v2GetPersonaDescDesc: m.triggerDesc_v2GetPersonaDescDesc,
    v2SetPersonaDesc: m.triggerDesc_v2SetPersonaDesc, v2SetPersonaDescDesc: m.triggerDesc_v2SetPersonaDescDesc,
    v2GetReplaceGlobalNote: m.triggerDesc_v2GetReplaceGlobalNote, v2GetReplaceGlobalNoteDesc: m.triggerDesc_v2GetReplaceGlobalNoteDesc,
    v2SetReplaceGlobalNote: m.triggerDesc_v2SetReplaceGlobalNote, v2SetReplaceGlobalNoteDesc: m.triggerDesc_v2SetReplaceGlobalNoteDesc,
    v2GetAuthorNote: m.triggerDesc_v2GetAuthorNote, v2GetAuthorNoteDesc: m.triggerDesc_v2GetAuthorNoteDesc,
    v2SetAuthorNote: m.triggerDesc_v2SetAuthorNote, v2SetAuthorNoteDesc: m.triggerDesc_v2SetAuthorNoteDesc,
    v2Comment: m.triggerDesc_v2Comment, v2CommentDesc: m.triggerDesc_v2CommentDesc,
    v2DeclareLocalVar: m.triggerDesc_v2DeclareLocalVar, v2DeclareLocalVarDesc: m.triggerDesc_v2DeclareLocalVarDesc,
    v2MakeArrayVar: m.triggerDesc_v2MakeArrayVar, v2MakeArrayVarDesc: m.triggerDesc_v2MakeArrayVarDesc,
    v2GetArrayVarLength: m.triggerDesc_v2GetArrayVarLength, v2GetArrayVarLengthDesc: m.triggerDesc_v2GetArrayVarLengthDesc,
    v2GetArrayVar: m.triggerDesc_v2GetArrayVar, v2GetArrayVarDesc: m.triggerDesc_v2GetArrayVarDesc,
    v2SetArrayVar: m.triggerDesc_v2SetArrayVar, v2SetArrayVarDesc: m.triggerDesc_v2SetArrayVarDesc,
    v2PushArrayVar: m.triggerDesc_v2PushArrayVar, v2PushArrayVarDesc: m.triggerDesc_v2PushArrayVarDesc,
    v2PopArrayVar: m.triggerDesc_v2PopArrayVar, v2PopArrayVarDesc: m.triggerDesc_v2PopArrayVarDesc,
    v2ShiftArrayVar: m.triggerDesc_v2ShiftArrayVar, v2ShiftArrayVarDesc: m.triggerDesc_v2ShiftArrayVarDesc,
    v2UnshiftArrayVar: m.triggerDesc_v2UnshiftArrayVar, v2UnshiftArrayVarDesc: m.triggerDesc_v2UnshiftArrayVarDesc,
    v2SpliceArrayVar: m.triggerDesc_v2SpliceArrayVar, v2SpliceArrayVarDesc: m.triggerDesc_v2SpliceArrayVarDesc,
    v2SliceArrayVar: m.triggerDesc_v2SliceArrayVar, v2SliceArrayVarDesc: m.triggerDesc_v2SliceArrayVarDesc,
    v2GetIndexOfValueInArrayVar: m.triggerDesc_v2GetIndexOfValueInArrayVar, v2GetIndexOfValueInArrayVarDesc: m.triggerDesc_v2GetIndexOfValueInArrayVarDesc,
    v2RemoveIndexFromArrayVar: m.triggerDesc_v2RemoveIndexFromArrayVar, v2RemoveIndexFromArrayVarDesc: m.triggerDesc_v2RemoveIndexFromArrayVarDesc,
    v2JoinArrayVar: m.triggerDesc_v2JoinArrayVar, v2JoinArrayVarDesc: m.triggerDesc_v2JoinArrayVarDesc,
    v2MakeDictVar: m.triggerDesc_v2MakeDictVar, v2MakeDictVarDesc: m.triggerDesc_v2MakeDictVarDesc,
    v2GetDictVar: m.triggerDesc_v2GetDictVar, v2GetDictVarDesc: m.triggerDesc_v2GetDictVarDesc,
    v2SetDictVar: m.triggerDesc_v2SetDictVar, v2SetDictVarDesc: m.triggerDesc_v2SetDictVarDesc,
    v2DeleteDictKey: m.triggerDesc_v2DeleteDictKey, v2DeleteDictKeyDesc: m.triggerDesc_v2DeleteDictKeyDesc,
    v2HasDictKey: m.triggerDesc_v2HasDictKey, v2HasDictKeyDesc: m.triggerDesc_v2HasDictKeyDesc,
    v2ClearDict: m.triggerDesc_v2ClearDict, v2ClearDictDesc: m.triggerDesc_v2ClearDictDesc,
    v2GetDictSize: m.triggerDesc_v2GetDictSize, v2GetDictSizeDesc: m.triggerDesc_v2GetDictSizeDesc,
    v2GetDictKeys: m.triggerDesc_v2GetDictKeys, v2GetDictKeysDesc: m.triggerDesc_v2GetDictKeysDesc,
    v2GetDictValues: m.triggerDesc_v2GetDictValues, v2GetDictValuesDesc: m.triggerDesc_v2GetDictValuesDesc,
    v2ConcatString: m.triggerDesc_v2ConcatString, v2ConcatStringDesc: m.triggerDesc_v2ConcatStringDesc,
    v2GetLastUserMessage: m.triggerDesc_v2GetLastUserMessage, v2GetLastUserMessageDesc: m.triggerDesc_v2GetLastUserMessageDesc,
    v2GetLastCharMessage: m.triggerDesc_v2GetLastCharMessage, v2GetLastCharMessageDesc: m.triggerDesc_v2GetLastCharMessageDesc,
    v2GetFirstMessage: m.triggerDesc_v2GetFirstMessage, v2GetFirstMessageDesc: m.triggerDesc_v2GetFirstMessageDesc,
    v2GetAlertInput: m.triggerDesc_v2GetAlertInput, v2GetAlertInputDesc: m.triggerDesc_v2GetAlertInputDesc,
    v2GetAlertSelect: m.triggerDesc_v2GetAlertSelect, v2GetAlertSelectDesc: m.triggerDesc_v2GetAlertSelectDesc,
    v2UnsupportedTrigger: m.triggerDesc_v2UnsupportedTrigger, v2UnsupportedTriggerDesc: m.triggerDesc_v2UnsupportedTriggerDesc,
    v2GetDisplayState: m.triggerDesc_v2GetDisplayState, v2GetDisplayStateDesc: m.triggerDesc_v2GetDisplayStateDesc,
    v2SetDisplayState: m.triggerDesc_v2SetDisplayState, v2SetDisplayStateDesc: m.triggerDesc_v2SetDisplayStateDesc,
    v2UpdateGUI: m.triggerDesc_v2UpdateGUI, v2UpdateGUIDesc: m.triggerDesc_v2UpdateGUIDesc,
    v2UpdateChatAt: m.triggerDesc_v2UpdateChatAt, v2UpdateChatAtDesc: m.triggerDesc_v2UpdateChatAtDesc,
    v2Wait: m.triggerDesc_v2Wait, v2WaitDesc: m.triggerDesc_v2WaitDesc,
    v2GetRequestState: m.triggerDesc_v2GetRequestState, v2GetRequestStateDesc: m.triggerDesc_v2GetRequestStateDesc,
    v2SetRequestState: m.triggerDesc_v2SetRequestState, v2SetRequestStateDesc: m.triggerDesc_v2SetRequestStateDesc,
    v2GetRequestStateRole: m.triggerDesc_v2GetRequestStateRole, v2GetRequestStateRoleDesc: m.triggerDesc_v2GetRequestStateRoleDesc,
    v2SetRequestStateRole: m.triggerDesc_v2SetRequestStateRole, v2SetRequestStateRoleDesc: m.triggerDesc_v2SetRequestStateRoleDesc,
    v2GetRequestStateLength: m.triggerDesc_v2GetRequestStateLength, v2GetRequestStateLengthDesc: m.triggerDesc_v2GetRequestStateLengthDesc,
    v2IfAdvanced: m.triggerDesc_v2IfAdvanced, v2IfAdvancedDesc: m.triggerDesc_v2IfAdvancedDesc,
    v2QuickSearchChat: m.triggerDesc_v2QuickSearchChat, v2QuickSearchChatDesc: m.triggerDesc_v2QuickSearchChatDesc,
    v2StopPromptSending: m.triggerDesc_v2StopPromptSending, v2StopPromptSendingDesc: m.triggerDesc_v2StopPromptSendingDesc,
    v2Tokenize: m.triggerDesc_v2Tokenize, v2TokenizeDesc: m.triggerDesc_v2TokenizeDesc,
    v2GetAllLorebooks: m.triggerDesc_v2GetAllLorebooks, v2GetAllLorebooksDesc: m.triggerDesc_v2GetAllLorebooksDesc,
    v2GetLorebookByName: m.triggerDesc_v2GetLorebookByName, v2GetLorebookByNameDesc: m.triggerDesc_v2GetLorebookByNameDesc,
    v2GetLorebookByIndex: m.triggerDesc_v2GetLorebookByIndex, v2GetLorebookByIndexDesc: m.triggerDesc_v2GetLorebookByIndexDesc,
    v2CreateLorebook: m.triggerDesc_v2CreateLorebook, v2CreateLorebookDesc: m.triggerDesc_v2CreateLorebookDesc,
    v2ModifyLorebookByIndex: m.triggerDesc_v2ModifyLorebookByIndex, v2ModifyLorebookByIndexDesc: m.triggerDesc_v2ModifyLorebookByIndexDesc,
    v2DeleteLorebookByIndex: m.triggerDesc_v2DeleteLorebookByIndex, v2DeleteLorebookByIndexDesc: m.triggerDesc_v2DeleteLorebookByIndexDesc,
    v2GetLorebookCountNew: m.triggerDesc_v2GetLorebookCountNew, v2GetLorebookCountNewDesc: m.triggerDesc_v2GetLorebookCountNewDesc,
    v2SetLorebookAlwaysActive: m.triggerDesc_v2SetLorebookAlwaysActive, v2SetLorebookAlwaysActiveDesc: m.triggerDesc_v2SetLorebookAlwaysActiveDesc,
    v2Calculate: m.triggerDesc_v2Calculate, v2CalculateDesc: m.triggerDesc_v2CalculateDesc,
    v2ReplaceString: m.triggerDesc_v2ReplaceString, v2ReplaceStringDesc: m.triggerDesc_v2ReplaceStringDesc
}

const effectCategoriesByName: Partial<Record<string, string[]>> = effectCategories;

/**
 * Resolves a trigger category key to its localized label via an explicit message map, preserving tree-shaking.
 * 명시적인 메시지 맵을 통해 트리거 카테고리 키를 현지화된 레이블로 변환하여 트리 쉐이킹을 보존합니다.
 *
 * @param key - Trigger category key (e.g. "Special", "Low Level"). / 트리거 카테고리 키 (예: "Special", "Low Level").
 * @returns The localized category label, falling back to the raw key when not found. / 현지화된 카테고리 레이블을 반환하며, 찾을 수 없는 경우 원본 키로 대체합니다.
 */
export function getTriggerCategoryLabel(key: string): string {
    return triggerCategoryLabels[key]?.() ?? key;
}

/**
 * Resolves a trigger description key to its localized text via an explicit message map, preserving tree-shaking.
 * 명시적인 메시지 맵을 통해 트리거 설명 키를 현지화된 텍스트로 변환하여 트리 쉐이킹을 보존합니다.
 *
 * @param key - Trigger description key (e.g. "v2SetVar", "v2SetVarDesc"). / 트리거 설명 키 (예: "v2SetVar", "v2SetVarDesc").
 * @returns The localized description text, falling back to the raw key when not found. / 현지화된 설명 텍스트를 반환하며, 찾을 수 없는 경우 원본 키로 대체합니다.
 */
export function getTriggerDescription(key: string): string {
    return triggerDescriptions[key]?.() ?? key;
}

/**
 * Returns trigger types for a category, excluding deprecated entries when hidden.
 * 카테고리의 트리거 유형을 반환하며, 숨김 설정 시 Deprecated 항목을 제외합니다.
 *
 * @param category - Trigger category key. / 트리거 카테고리 키.
 * @param showDeprecated - Whether deprecated trigger types should be included. / Deprecated 트리거 유형 포함 여부.
 * @returns Trigger type keys belonging to the category. / 카테고리에 속한 트리거 유형 키 목록.
 */
export function getCategoryTriggerTypes(category: string, showDeprecated: boolean): string[] {
    if (!showDeprecated && category === "Deprecated") {
        return [];
    }
    return effectCategoriesByName[category] ?? [];
}

/**
 * Returns the available category keys that contain at least one supported trigger type.
 * 지원되는 트리거 유형이 하나 이상 있는 사용 가능한 카테고리 키를 반환합니다.
 *
 * @param showDeprecated - Whether deprecated categories should be included. / Deprecated 카테고리 포함 여부.
 * @param triggerType - Current trigger activation type. / 현재 트리거 활성화 유형.
 * @param lowLevelAble - Whether low-level trigger types are allowed. / 저수준 트리거 유형 허용 여부.
 * @returns Available category keys. / 사용 가능한 카테고리 키 목록.
 */
export function getAvailableTriggerCategories(
    showDeprecated: boolean,
    triggerType: triggerscript["type"] | undefined,
    lowLevelAble: boolean,
): string[] {
    return Object.keys(effectCategories).filter((category) => {
        const types = getCategoryTriggerTypes(category, showDeprecated);
        return types.some((type) => isTriggerTypeSupported(type, triggerType, lowLevelAble));
    });
}

/**
 * Returns the supported trigger types for the selected category.
 * 선택한 카테고리에 대해 지원되는 트리거 유형을 반환합니다.
 *
 * @param category - Trigger category key. / 트리거 카테고리 키.
 * @param showDeprecated - Whether deprecated trigger types should be included. / Deprecated 트리거 유형 포함 여부.
 * @param triggerType - Current trigger activation type. / 현재 트리거 활성화 유형.
 * @param lowLevelAble - Whether low-level trigger types are allowed. / 저수준 트리거 유형 허용 여부.
 * @returns Supported trigger type keys. / 지원되는 트리거 유형 키 목록.
 */
export function getFilteredTriggerTypes(
    category: string,
    showDeprecated: boolean,
    triggerType: triggerscript["type"] | undefined,
    lowLevelAble: boolean,
): string[] {
    return getCategoryTriggerTypes(category, showDeprecated).filter((type) =>
        isTriggerTypeSupported(type, triggerType, lowLevelAble),
    );
}

/**
 * Checks whether a trigger type is supported for the current trigger activation type.
 * 현재 트리거 활성화 유형에 대해 해당 트리거 유형이 지원되는지 확인합니다.
 *
 * @param type - Trigger type key to check. / 확인할 트리거 유형 키.
 * @param triggerType - Current trigger activation type. / 현재 트리거 활성화 유형.
 * @param lowLevelAble - Whether low-level trigger types are allowed. / 저수준 트리거 유형 허용 여부.
 * @returns True when the trigger type can be used. / 트리거 유형을 사용할 수 있으면 true입니다.
 */
export function isTriggerTypeSupported(
    type: string,
    triggerType: triggerscript["type"] | undefined,
    lowLevelAble: boolean,
): boolean {
    if (!triggerType) {
        return false;
    }
    if (triggerType === "display") {
        return displayAllowList.includes(type);
    }
    if (triggerType === "request") {
        return requestAllowList.includes(type);
    }
    if (effectCategories.Special.includes(type)) {
        return false;
    }
    if (lowLevelAble) {
        return true;
    }
    return !effectCategories["Low Level"].includes(type);
}

/**
 * Checks whether a trigger type belongs to the deprecated category.
 * 트리거 유형이 Deprecated 카테고리에 속하는지 확인합니다.
 *
 * @param type - Trigger type key to check. / 확인할 트리거 유형 키.
 * @returns True when the type is deprecated. / Deprecated 유형이면 true입니다.
 */
export function isDeprecatedTriggerType(type: string): boolean {
    return effectCategories.Deprecated.includes(type);
}
