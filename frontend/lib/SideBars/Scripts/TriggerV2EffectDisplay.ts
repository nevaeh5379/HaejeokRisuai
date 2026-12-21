import type { triggerEffect, triggerscript } from "@risuai/protocol/domain/triggers.ts";
import * as m from "src/paraglide/messages";
import { z } from "zod";
import { getEffectIndent } from "./TriggerV2EffectHelpers.ts";
import {
    getTriggerDescription,
    isTriggerTypeSupported,
} from "./TriggerV2Metadata.ts";

const effectFieldsSchema = z.record(z.string(), z.unknown());

/**
 * Reads a dynamic field from a trigger effect object.
 * 트리거 이펙트 객체에서 동적 필드를 읽습니다.
 *
 * @param effect - Effect object to inspect. / 검사할 이펙트 객체입니다.
 * @param key - Field name to read. / 읽을 필드 이름입니다.
 * @returns The field value, or undefined when unavailable. / 필드 값이며, 없으면 undefined입니다.
 */
export function getEffectField(effect: triggerEffect, key: string): unknown {
    const parsed = effectFieldsSchema.safeParse(effect);
    if (!parsed.success) return undefined;
    return parsed.data[key];
}

function formatRawValue(value: unknown): string {
    if (typeof value === "string") return value;
    if (value === undefined) return "undefined";
    if (value === null) return "null";
    return String(value);
}

function formatNonStringFieldValue(value: unknown): string {
    if (typeof value === "number") return value === 0 ? "null" : String(value);
    if (typeof value === "boolean") return value ? "true" : "false";
    if (typeof value === "bigint") return value === 0n ? "null" : value.toString();
    return String(value);
}

function formatFieldValue(value: unknown): string {
    if (typeof value === "string") return value || "null";
    if (value === null || value === undefined) return "null";
    return formatNonStringFieldValue(value);
}

function getSpecialFieldTone(effectType: string, fieldName: string): string | null {
    if (effectType === "v2If" && fieldName === "source") return "text-yellow-500";
    if (effectType === "v2SetVar" && fieldName === "var") return "text-yellow-500";
    if (effectType === "v2DeclareLocalVar" && fieldName === "var") return "text-cyan-500";
    return null;
}

function getFieldToneClass(effect: triggerEffect, fieldName: string): string {
    if (fieldName.endsWith("Type")) return "text-blue-500";
    if (fieldName === "condition" || fieldName === "operator") return "text-green-500";
    const fieldType = getEffectField(effect, fieldName + "Type");
    if (fieldType === "var") return "text-yellow-500";
    if (fieldType === "value") return "text-green-500";
    return getSpecialFieldTone(effect.type, fieldName) ?? "text-blue-500";
}

function getCommentText(value: unknown): string {
    if (typeof value === "string") return value;
    if (value && (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint")) {
        return String(value);
    }
    return "";
}

function formatFieldHtml(effect: triggerEffect, fieldName: string): string {
    const value = getEffectField(effect, fieldName);
    if (effect.type === "v2Comment" && fieldName === "value") {
        return `<span class="text-gray-400">${getCommentText(value)}</span>`;
    }
    if (typeof value === "boolean") {
        return `<span class="text-blue-500">${value ? "true" : "false"}</span>`;
    }
    const className = getFieldToneClass(effect, fieldName);
    const fieldType = getEffectField(effect, fieldName + "Type");
    if (fieldType === "value") {
        return `<span class="text-green-500">"${formatRawValue(value)}"</span>`;
    }
    return `<span class="${className}">${formatFieldValue(value)}</span>`;
}

/**
 * Formats an effect into display HTML using localized trigger descriptions.
 * 현지화된 트리거 설명을 사용하여 이펙트를 표시용 HTML로 형식화합니다.
 *
 * @param effect - Effect to format. / 형식화할 이펙트입니다.
 * @param triggerType - Current trigger activation type. / 현재 트리거 활성화 유형입니다.
 * @param lowLevelAble - Whether low-level trigger types are allowed. / 저수준 트리거 유형 허용 여부입니다.
 * @returns HTML markup representing the effect. / 이펙트를 나타내는 HTML 마크업입니다.
 */
export function formatEffectDisplay(
    effect: triggerEffect,
    triggerType: triggerscript["type"] | undefined,
    lowLevelAble: boolean,
): string {
    const type = effect.type;
    if (!isTriggerTypeSupported(type, triggerType, lowLevelAble)) {
        return `<span class="text-red-500">${m.triggerDesc_v2UnsupportedTriggerDesc()}</span>`;
    }
    const template = getTriggerDescription(type + "Desc") || type;
    const text = template.replace(/{{(.+?)}}/g, (_match, fieldName: string) =>
        formatFieldHtml(effect, fieldName),
    );
    const indent = getEffectIndent(effect);
    const style = `margin-left:${indent}rem; word-break: break-all; overflow-wrap: break-word;`;
    if (type === "v2Comment") {
        return `<div class="text-gray-500 italic line-clamp-4" style="${style}">// ${text}</div>`;
    }
    return `<div class="text-purple-500 line-clamp-4" style="${style}">${text}</div>`;
}
