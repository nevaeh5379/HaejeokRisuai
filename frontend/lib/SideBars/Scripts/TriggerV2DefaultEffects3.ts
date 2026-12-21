import type { triggerEffectV2 } from "@risuai/protocol/domain/triggers.ts";

/**
 * Default effect factories chunk 3 for the Trigger V2 editor.
 * Trigger V2 에디터를 위한 기본 이펙트 팩토리 3번째 묶음입니다.
 */
export const triggerV2DefaultEffects3: Record<string, () => triggerEffectV2> = {
    'v2PopArrayVar': () => (
        {
                            type: 'v2PopArrayVar',
                            var: '',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2ShiftArrayVar': () => (
        {
                            type: 'v2ShiftArrayVar',
                            var: '',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2UnshiftArrayVar': () => (
        {
                            type: 'v2UnshiftArrayVar',
                            var: '',
                            value: '',
                            valueType: 'value',
                            indent: 0
                        }
    ),
    'v2SpliceArrayVar': () => (
        {
                            type: 'v2SpliceArrayVar',
                            var: '',
                            start: '',
                            startType: 'value',
                            item: '',
                            itemType: 'value',
                            indent: 0
                        }
    ),
    'v2SliceArrayVar': () => (
        {
                            type: 'v2SliceArrayVar',
                            var: '',
                            start: '',
                            startType: 'value',
                            end: '',
                            endType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2GetIndexOfValueInArrayVar': () => (
        {
                            type: 'v2GetIndexOfValueInArrayVar',
                            var: '',
                            value: '',
                            valueType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2RemoveIndexFromArrayVar': () => (
        {
                            type: 'v2RemoveIndexFromArrayVar',
                            var: '',
                            index: '',
                            indexType: 'value',
                            indent: 0
                        }
    ),
    'v2ConcatString': () => (
        {
                            type: 'v2ConcatString',
                            source1: '',
                            source1Type: 'value',
                            source2: '',
                            source2Type: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2GetLastUserMessage': () => (
        {
                            type: 'v2GetLastUserMessage',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2GetLastCharMessage': () => (
        {
                            type: 'v2GetLastCharMessage',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2GetFirstMessage': () => (
        {
                            type: 'v2GetFirstMessage',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2GetAlertInput': () => (
        {
                            type: 'v2GetAlertInput',
                            outputVar: '',
                            indent: 0,
                            display: '',
                            displayType: 'value'
                        }
    ),
    'v2GetAlertSelect': () => (
        {
                            type: 'v2GetAlertSelect',
                            display: '',
                            displayType: 'value',
                            value: '',
                            valueType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2GetDisplayState': () => (
        {
                            type: 'v2GetDisplayState',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2SetDisplayState': () => (
        {
                            type: 'v2SetDisplayState',
                            value: '',
                            valueType: 'value',
                            indent: 0
                        }
    ),
    'v2UpdateGUI': () => (
        {
                            type: 'v2UpdateGUI',
                            indent: 0
                        }
    ),
    'v2UpdateChatAt': () => (
        {
                            type: 'v2UpdateChatAt',
                            index: '0',
                            indent: 0
                        }
    ),
    'v2Wait': () => (
        {
                            type: 'v2Wait',
                            value: '1',
                            valueType: 'value',
                            indent: 0
                        }
    ),
    'v2GetRequestState': () => (
        {
                            type: 'v2GetRequestState',
                            outputVar: '',
                            index: '',
                            indexType: 'value',
                            indent: 0
                        }
    ),
    'v2SetRequestState': () => (
        {
                            type: 'v2SetRequestState',
                            value: '',
                            valueType: 'value',
                            index: '',
                            indexType: 'value',
                            indent: 0
                        }
    ),
    'v2GetRequestStateRole': () => (
        {
                            type: 'v2GetRequestStateRole',
                            outputVar: '',
                            index: '',
                            indexType: 'value',
                            indent: 0
                        }
    ),
    'v2SetRequestStateRole': () => (
        {
                            type: 'v2SetRequestStateRole',
                            value: '',
                            valueType: 'value',
                            index: '',
                            indexType: 'value',
                            indent: 0
                        }
    ),
    'v2GetRequestStateLength': () => (
        {
                            type: 'v2GetRequestStateLength',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2StopPromptSending': () => (
        {
                            type: 'v2StopPromptSending',
                            indent: 0
                        }
    ),
};
