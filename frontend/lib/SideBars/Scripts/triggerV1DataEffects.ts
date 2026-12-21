import type { triggerEffect } from "@risuai/protocol/domain/triggers.ts";

/**
 * Creates default trigger effects for core command and state effect types.
 * 핵심 명령 및 상태 효과 유형에 대한 기본 트리거 효과를 생성합니다.
 *
 * @param type - Selected trigger effect type. 선택된 트리거 효과 유형입니다.
 * @returns A default effect for the type, or null if not handled. 해당 유형의 기본 효과 또는 처리되지 않으면 null입니다.
 */
function createCoreTriggerEffect(type: string): triggerEffect | null {
    if (type === "systemprompt") {
        return { type: "systemprompt", value: "", location: "historyend" };
    }
    if (type === "setvar") {
        return { type: "setvar", var: "", value: "", operator: "=" };
    }
    if (type === "impersonate") {
        return { type: "impersonate", role: "char", value: "" };
    }
    if (type === "command") {
        return { type: "command", value: "" };
    }
    if (type === "stop") {
        return { type: "stop" };
    }
    if (type === "runtrigger") {
        return { type: "runtrigger", value: "" };
    }
    return null;
}

/**
 * Creates default trigger effects for AI generation and similarity types.
 * AI 생성 및 유사도 유형에 대한 기본 트리거 효과를 생성합니다.
 *
 * @param type - Selected trigger effect type. 선택된 트리거 효과 유형입니다.
 * @returns A default effect for the type, or null if not handled. 해당 유형의 기본 효과 또는 처리되지 않으면 null입니다.
 */
function createAiTriggerEffect(type: string): triggerEffect | null {
    if (type === "runLLM") {
        return { type: "runLLM", value: "", inputVar: "" };
    }
    if (type === "checkSimilarity") {
        return { type: "checkSimilarity", source: "", value: "", inputVar: "" };
    }
    if (type === "showAlert") {
        return { type: "showAlert", alertType: "normal", value: "", inputVar: "" };
    }
    if (type === "extractRegex") {
        return {
            type: "extractRegex",
            value: "",
            regex: "",
            flags: "",
            inputVar: "",
            result: "",
        };
    }
    if (type === "runImgGen") {
        return { type: "runImgGen", value: "", negValue: "", inputVar: "" };
    }
    return null;
}

/**
 * Creates default trigger effects for chat and regex manipulation types.
 * 채팅 및 정규식 조작 유형에 대한 기본 트리거 효과를 생성합니다.
 *
 * @param type - Selected trigger effect type. 선택된 트리거 효과 유형입니다.
 * @returns A default effect for the type, or null if not handled. 해당 유형의 기본 효과 또는 처리되지 않으면 null입니다.
 */
function createChatTriggerEffect(type: string): triggerEffect | null {
    if (type === "sendAIprompt") {
        return { type: "sendAIprompt" };
    }
    if (type === "cutchat") {
        return { type: "cutchat", start: "", end: "" };
    }
    if (type === "modifychat") {
        return { type: "modifychat", value: "", index: "" };
    }
    if (type === "runAxLLM") {
        return { type: "runAxLLM", value: "", inputVar: "" };
    }
    return null;
}

/**
 * Creates the default payload for a selected V1 trigger effect type.
 * 선택된 V1 트리거 효과 유형에 대한 기본 페이로드를 생성합니다.
 *
 * @param type - Selected trigger effect type. 선택된 트리거 효과 유형입니다.
 * @returns A fresh default effect, or null when the type has no V1 default. 새 기본 효과 또는 V1 기본값이 없는 유형이면 null입니다.
 */
export function createDefaultTriggerEffect(type: string): triggerEffect | null {
    const core = createCoreTriggerEffect(type);
    if (core !== null) return core;
    const ai = createAiTriggerEffect(type);
    if (ai !== null) return ai;
    return createChatTriggerEffect(type);
}
