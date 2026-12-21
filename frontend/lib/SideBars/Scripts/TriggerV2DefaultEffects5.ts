import type { triggerEffectV2 } from "@risuai/protocol/domain/triggers.ts";

/**
 * Default effect factories chunk 5 for the Trigger V2 editor.
 * Trigger V2 에디터를 위한 기본 이펙트 팩토리 5번째 묶음입니다.
 */
export const triggerV2DefaultEffects5: Record<string, () => triggerEffectV2> = {
    'v2ReplaceString': () => (
        {
                            type: 'v2ReplaceString',
                            source: '',
                            sourceType: 'value',
                            regex: '',
                            regexType: 'value',
                            result: '',
                            resultType: 'value',
                            replacement: '',
                            replacementType: 'value',
                            flags: '',
                            flagsType: 'value',
                            outputVar: '',
                            indent: 0
                        }
    ),
    'v2Comment': () => (
        {
                            type: 'v2Comment',
                            value: '',
                            indent: 0
                        }
    ),
    'v2DeclareLocalVar': () => (
        {
                            type: 'v2DeclareLocalVar',
                            var: '',
                            value: '',
                            valueType: 'value',
                            indent: 0
                        }
    ),
};
