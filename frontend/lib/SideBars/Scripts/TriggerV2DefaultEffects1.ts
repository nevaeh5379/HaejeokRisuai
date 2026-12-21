import type { triggerEffectV2 } from "@risuai/protocol/domain/triggers.ts";

/**
 * Default effect factories chunk 1 for the Trigger V2 editor.
 * Trigger V2 에디터를 위한 기본 이펙트 팩토리 1번째 묶음입니다.
 */
export const triggerV2DefaultEffects1: Record<string, () => triggerEffectV2> = {
    'v2SetVar': () => (
        {
                            type: 'v2SetVar',
                            operator: '=',
                            var: '',
                            value: '',
                            valueType: 'value',
                            indent: 0
                        }
    ),
    'v2If': () => (
        {
                            type: 'v2If',
                            indent: 0,
                            condition: '=',
                            targetType: 'value',
                            target: '',
                            source: ''
                        }
    ),
    'v2IfAdvanced': () => (
        {
                            type: 'v2IfAdvanced',
                            indent: 0,
                            condition: '=',
                            targetType: 'value',
                            target: '',
                            sourceType: 'value',
                            source: '',
                        }
    ),
    'v2Else': () => (
        {
                            type: 'v2Else',
                            indent: 0
                        }
    ),
    'v2Loop': () => (
        {
                            type: 'v2Loop',
                            indent: 0,
                        }
    ),
    'v2LoopNTimes': () => (
        {
                            type: 'v2LoopNTimes',
                            indent: 0,
                            value: '',
                            valueType: 'value'
                        }
    ),
    'v2BreakLoop': () => (
        {
                            type: 'v2BreakLoop',
                            indent: 0
                        }
    ),
    'v2RunTrigger': () => (
        {
                            type: 'v2RunTrigger',
                            indent: 0,
                            target: ''
                        }
    ),
    'v2ConsoleLog': () => (
        {
                            type: 'v2ConsoleLog',
                            indent: 0,
                            sourceType: 'value',
                            source: ''
                        }
    ),
    'v2StopTrigger': () => (
        {
                            type: 'v2StopTrigger',
                            indent: 0
                        }
    ),
    'v2CutChat': () => (
        {
                            type: 'v2CutChat',
                            indent: 0,
                            start: '0',
                            end: '0',
                            startType: 'value',
                            endType: 'value'
                        }
    ),
    'v2ModifyChat': () => (
        {
                            type: 'v2ModifyChat',
                            index: '',
                            indexType: 'value',
                            value: '',
                            valueType: 'value',
                            indent: 0
                        }
    ),
    'v2SystemPrompt': () => (
        {
                            type: 'v2SystemPrompt',
                            location: 'start',
                            value: '',
                            valueType: 'value',
                            indent: 0
                        }
    ),
    'v2Impersonate': () => (
        {
                            type: 'v2Impersonate',
                            role: 'user',
                            value: '',
                            valueType: 'value',
                            indent: 0
                        }
    ),
    'v2Command': () => (
        {
                            type: 'v2Command',
                            value: '',
                            valueType: 'value',
                            indent: 0
                        }
    ),
    'v2SendAIprompt': () => (
        {
                            type: 'v2SendAIprompt',
                            indent: 0
                        }
    ),
    'v2ImgGen': () => (
        {
                            type: 'v2ImgGen',
                            value: '',
                            valueType: 'value',
                            negValue: '',
                            negValueType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2CheckSimilarity': () => (
        {
                            type: 'v2CheckSimilarity',
                            source: '',
                            sourceType: 'value',
                            value: '',
                            valueType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2RunLLM': () => (
        {
                            type: 'v2RunLLM',
                            value: '',
                            valueType: 'value',
                            outputVar: '',
                            indent: 0,
                            model: 'model',
                            streaming: false
                        }
    ),
    'v2ShowAlert': () => (
        {
                            type: 'v2ShowAlert',
                            value: '',
                            valueType: 'value',
                            indent: 0
                        }
    ),
    'v2ExtractRegex': () => (
        {
                            type: 'v2ExtractRegex',
                            value: '',
                            valueType: 'value',
                            regex: '',
                            regexType: 'value',
                            flags: '',
                            flagsType: 'value',
                            result: '',
                            resultType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2GetLastMessage': () => (
        {
                            type: 'v2GetLastMessage',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2GetMessageAtIndex': () => (
        {
                            type: 'v2GetMessageAtIndex',
                            index: '',
                            indexType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2GetMessageCount': () => (
        {
                            type: 'v2GetMessageCount',
                            outputVar: '',
                            indent: 0
                        }
    ),
};
