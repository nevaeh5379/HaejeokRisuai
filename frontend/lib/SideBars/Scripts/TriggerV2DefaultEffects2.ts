import type { triggerEffectV2 } from "@risuai/protocol/domain/triggers.ts";

/**
 * Default effect factories chunk 2 for the Trigger V2 editor.
 * Trigger V2 에디터를 위한 기본 이펙트 팩토리 2번째 묶음입니다.
 */
export const triggerV2DefaultEffects2: Record<string, () => triggerEffectV2> = {
    'v2ModifyLorebook': () => (
        {
                            type: 'v2ModifyLorebook',
                            target: '',
                            targetType: 'value',
                            value: '',
                            valueType: 'value',
                            indent: 0
                        }
    ),
    'v2GetLorebook': () => (
        {
                            type: 'v2GetLorebook',
                            target: '',
                            targetType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2GetLorebookCount': () => (
        {
                            type: 'v2GetLorebookCount',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2GetLorebookEntry': () => (
        {
                            type: 'v2GetLorebookEntry',
                            index: '',
                            indexType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2SetLorebookActivation': () => (
        {
                            type: 'v2SetLorebookActivation',
                            index: '',
                            indexType: 'value',
                            value: true,
                            indent: 0
                        }
    ),
    'v2GetLorebookIndexViaName': () => (
        {
                            type: 'v2GetLorebookIndexViaName',
                            name: '',
                            nameType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2Random': () => (
        {
                            type: 'v2Random',
                            outputVar: '',
                            min: '0',
                            max: '100',
                            minType: 'value',
                            maxType: 'value',
                            indent: 0
                        }
    ),
    'v2GetCharAt': () => (
        {
                            type: 'v2GetCharAt',
                            source: '',
                            sourceType: 'value',
                            index: '',
                            indexType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2GetCharCount': () => (
        {
                            type: 'v2GetCharCount',
                            source: '',
                            sourceType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2ToLowerCase': () => (
        {
                            type: 'v2ToLowerCase',
                            source: '',
                            sourceType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2ToUpperCase': () => (
        {
                            type: 'v2ToUpperCase',
                            source: '',
                            sourceType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2SetCharAt': () => (
        {
                            type: 'v2SetCharAt',
                            source: '',
                            sourceType: 'value',
                            index: '',
                            indexType: 'value',
                            value: '',
                            valueType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2SplitString': () => (
        {
                            type: 'v2SplitString',
                            source: '',
                            sourceType: 'value',
                            delimiter: '',
                            delimiterType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2JoinArrayVar': () => (
        {
                            type: 'v2JoinArrayVar',
                            var: '',
                            varType: 'value',
                            delimiter: '',
                            delimiterType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2GetCharacterDesc': () => (
        {
                            type: 'v2GetCharacterDesc',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2SetCharacterDesc': () => (
        {
                            type: 'v2SetCharacterDesc',
                            value: '',
                            valueType: 'value',
                            indent: 0
                        }
    ),
    'v2GetPersonaDesc': () => (
        {
                            type: 'v2GetPersonaDesc',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2SetPersonaDesc': () => (
        {
                            type: 'v2SetPersonaDesc',
                            value: '',
                            valueType: 'value',
                            indent: 0
                        }
    ),
    'v2MakeArrayVar': () => (
        {
                            type: 'v2MakeArrayVar',
                            var: '',
                            indent: 0
                        }
    ),
    'v2GetArrayVarLength': () => (
        {
                            type: 'v2GetArrayVarLength',
                            var: '',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2GetArrayVar': () => (
        {
                            type: 'v2GetArrayVar',
                            var: '',
                            index: '',
                            indexType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2SetArrayVar': () => (
        {
                            type: 'v2SetArrayVar',
                            var: '',
                            index: '',
                            indexType: 'value',
                            value: '',
                            valueType: 'value',
                            indent: 0
                        }
    ),
    'v2Tokenize': () => (
        {
                            type: 'v2Tokenize',
                            value: '',
                            valueType: 'value',
                            indent: 0,
                            outputVar: ""
                        }
    ),
    'v2PushArrayVar': () => (
        {
                            type: 'v2PushArrayVar',
                            var: '',
                            value: '',
                            valueType: 'value',
                            indent: 0
                        }
    ),
};
