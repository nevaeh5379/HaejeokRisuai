import type { triggerEffectV2 } from "@risuai/protocol/domain/triggers.ts";

/**
 * Default effect factories chunk 4 for the Trigger V2 editor.
 * Trigger V2 에디터를 위한 기본 이펙트 팩토리 4번째 묶음입니다.
 */
export const triggerV2DefaultEffects4: Record<string, () => triggerEffectV2> = {
    'v2QuickSearchChat': () => (
        {
                            type: 'v2QuickSearchChat',
                            value: '',
                            valueType: 'value',
                            indent: 0,
                            condition: 'loose',
                            depth: '3',
                            depthType: 'value',
                            outputVar: ''
                        }
    ),
    'v2GetAllLorebooks': () => (
        {
                            type: 'v2GetAllLorebooks',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2RegexTest': () => (
        {
                            type: 'v2RegexTest',
                            value: '',
                            valueType: 'value',
                            regex: '',
                            regexType: 'value',
                            flags: '',
                            flagsType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2GetLorebookByName': () => (
        {
                            type: 'v2GetLorebookByName',
                            name: '',
                            nameType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2GetLorebookByIndex': () => (
        {
                            type: 'v2GetLorebookByIndex',
                            index: '',
                            indexType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2CreateLorebook': () => (
        {
                            type: 'v2CreateLorebook',
                            name: '',
                            nameType: 'value',
                            key: '',
                            keyType: 'value',
                            content: '',
                            contentType: 'value',
                            insertOrder: '100',
                            insertOrderType: 'value',
                            indent: 0
                        }
    ),
    'v2ModifyLorebookByIndex': () => (
        {
                            type: 'v2ModifyLorebookByIndex',
                            index: '',
                            indexType: 'value',
                            name: '{{slot}}',
                            nameType: 'value',
                            key: '{{slot}}',
                            keyType: 'value',
                            content: '{{slot}}',
                            contentType: 'value',
                            insertOrder: '{{slot}}',
                            insertOrderType: 'value',
                            indent: 0
                        }
    ),
    'v2DeleteLorebookByIndex': () => (
        {
                            type: 'v2DeleteLorebookByIndex',
                            index: '',
                            indexType: 'value',
                            indent: 0
                        }
    ),
    'v2GetLorebookCountNew': () => (
        {
                            type: 'v2GetLorebookCountNew',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2SetLorebookAlwaysActive': () => (
        {
                            type: 'v2SetLorebookAlwaysActive',
                            index: '',
                            indexType: 'value',
                            value: true,
                            indent: 0
                        }
    ),
    'v2GetReplaceGlobalNote': () => (
        {
                            type: 'v2GetReplaceGlobalNote',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2SetReplaceGlobalNote': () => (
        {
                            type: 'v2SetReplaceGlobalNote',
                            value: '',
                            valueType: 'value',
                            indent: 0
                        }
    ),
    'v2GetAuthorNote': () => (
        {
                            type: 'v2GetAuthorNote',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2SetAuthorNote': () => (
        {
                            type: 'v2SetAuthorNote',
                            value: '',
                            valueType: 'value',
                            indent: 0
                        }
    ),
    'v2MakeDictVar': () => (
        {
                            type: 'v2MakeDictVar',
                            var: '',
                            indent: 0
                        }
    ),
    'v2GetDictVar': () => (
        {
                            type: 'v2GetDictVar',
                            var: '',
                            varType: 'value',
                            key: '',
                            keyType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2SetDictVar': () => (
        {
                            type: 'v2SetDictVar',
                            var: '',
                            varType: 'value',
                            key: '',
                            keyType: 'value',
                            value: '',
                            valueType: 'value',
                            indent: 0
                        }
    ),
    'v2DeleteDictKey': () => (
        {
                            type: 'v2DeleteDictKey',
                            var: '',
                            varType: 'value',
                            key: '',
                            keyType: 'value',
                            indent: 0
                        }
    ),
    'v2HasDictKey': () => (
        {
                            type: 'v2HasDictKey',
                            var: '',
                            varType: 'value',
                            key: '',
                            keyType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2ClearDict': () => (
        {
                            type: 'v2ClearDict',
                            var: '',
                            indent: 0
                        }
    ),
    'v2GetDictSize': () => (
        {
                            type: 'v2GetDictSize',
                            var: '',
                            varType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2GetDictKeys': () => (
        {
                            type: 'v2GetDictKeys',
                            var: '',
                            varType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2GetDictValues': () => (
        {
                            type: 'v2GetDictValues',
                            var: '',
                            varType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2Calculate': () => (
        {
                            type: 'v2Calculate',
                            expression: '',
                            expressionType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
};
