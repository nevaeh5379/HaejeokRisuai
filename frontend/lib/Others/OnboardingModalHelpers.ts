import {
    onboardingVarNameAttr,
    onboardingVarValueAttr,
} from "src/ts/character/onboarding";

/** A form control that can hold an onboarding answer. 온보딩 답변을 보관할 수 있는 폼 컨트롤입니다. */
export type OnboardingFormControl =
    | HTMLInputElement
    | HTMLSelectElement
    | HTMLTextAreaElement;

/**
 * Narrows an element to an onboarding form control without a type predicate.
 * 타입 술어 없이 요소를 온보딩 폼 컨트롤로 좁힙니다.
 *
 * @param element - Element to inspect. 검사할 요소입니다.
 * @returns The control when the element is a form control, otherwise null. 요소가 폼 컨트롤이면 해당 컨트롤, 아니면 null입니다.
 */
export function getOnboardingFormControl(
    element: Element | null,
): OnboardingFormControl | null {
    if (
        element instanceof HTMLInputElement ||
        element instanceof HTMLSelectElement ||
        element instanceof HTMLTextAreaElement
    ) {
        return element;
    }
    return null;
}

/**
 * Resolves the value staged for an onboarding variable.
 * 온보딩 변수에 임시 저장된 값을 확인합니다.
 *
 * @param element - Bound element carrying the variable name attribute. 변수 이름 속성을 가진 바인딩 요소입니다.
 * @param getStagedValue - Lookup for the staged variable value. 임시 저장된 변수 값 조회 함수입니다.
 * @returns The variable name and current value when available. 사용 가능한 경우 변수 이름과 현재 값입니다.
 */
export function readBoundVariable(
    element: Element,
    getStagedValue: (varName: string) => string | undefined,
): { varName: string; current: string | undefined } | null {
    const varName = element.getAttribute(onboardingVarNameAttr);
    if (varName === null) {
        return null;
    }
    return { varName, current: getStagedValue(varName) };
}

/**
 * Applies a staged value to a bound form control.
 * 바인딩된 폼 컨트롤에 임시 저장된 값을 적용합니다.
 *
 * @param control - Form control to update. 갱신할 폼 컨트롤입니다.
 * @param current - Staged value to apply. 적용할 임시 값입니다.
 */
function applyFormControlValue(
    control: OnboardingFormControl,
    current: string,
): void {
    if (
        control instanceof HTMLInputElement &&
        (control.type === "checkbox" || control.type === "radio")
    ) {
        const onValue =
            control.getAttribute(onboardingVarValueAttr) ??
            (control.type === "checkbox" ? "1" : control.value);
        control.checked = current === onValue;
        return;
    }
    control.value = current;
}

/**
 * Applies staged state to one bound onboarding element.
 * 바인딩된 온보딩 요소 하나에 임시 상태를 적용합니다.
 *
 * @param element - Bound element to update. 갱신할 바인딩 요소입니다.
 * @param getStagedValue - Lookup for the staged variable value. 임시 저장된 변수 값 조회 함수입니다.
 * @param fillInputs - Whether form controls should be filled. 폼 컨트롤 값을 채울지 여부입니다.
 */
function applyElementState(
    element: Element,
    getStagedValue: (varName: string) => string | undefined,
    fillInputs: boolean,
): void {
    const bound = readBoundVariable(element, getStagedValue);
    if (!bound) {
        return;
    }
    const control = getOnboardingFormControl(element);
    if (control) {
        if (!fillInputs || bound.current === undefined) {
            return;
        }
        applyFormControlValue(control, bound.current);
        return;
    }
    const selected =
        bound.current !== undefined &&
        bound.current === (element.getAttribute(onboardingVarValueAttr) ?? "");
    element.classList.toggle("x-risu-selected", selected);
}

/**
 * Synchronizes bound onboarding HTML elements with staged answers.
 * 바인딩된 온보딩 HTML 요소를 임시 답변과 동기화합니다.
 *
 * @param elements - Bound elements to synchronize. 동기화할 바인딩 요소들입니다.
 * @param getStagedValue - Lookup for the staged variable value. 임시 저장된 변수 값 조회 함수입니다.
 * @param fillInputs - Whether form controls should be filled. 폼 컨트롤 값을 채울지 여부입니다.
 */
export function syncOnboardingHtmlState(
    elements: HTMLElement[],
    getStagedValue: (varName: string) => string | undefined,
    fillInputs: boolean,
): void {
    for (const element of elements) {
        applyElementState(element, getStagedValue, fillInputs);
    }
}

/**
 * Reads the answer represented by a form control event.
 * 폼 컨트롤 이벤트가 나타내는 답변을 읽습니다.
 *
 * @param control - Form control whose value changed. 값이 변경된 폼 컨트롤입니다.
 * @param fixedValue - Optional fixed value attribute. 선택적 고정 값 속성입니다.
 * @returns The new answer, or null when the event should not change answers. 새 답변 또는 답변을 변경하지 않아야 할 때 null입니다.
 */
export function readControlAnswer(
    control: OnboardingFormControl,
    fixedValue: string | null,
): string | null {
    if (control instanceof HTMLInputElement && control.type === "checkbox") {
        return control.checked ? (fixedValue ?? "1") : "0";
    }
    if (control instanceof HTMLInputElement && control.type === "radio") {
        if (!control.checked) {
            return null;
        }
        return fixedValue ?? control.value;
    }
    return control.value;
}

/**
 * Finds the closest onboarding-bound element under an event target.
 * 이벤트 대상 아래에서 가장 가까운 온보딩 바인딩 요소를 찾습니다.
 *
 * @param target - Event target to search from. 검색을 시작할 이벤트 대상입니다.
 * @returns The closest bound element, or null when none exists. 가장 가까운 바인딩 요소 또는 없을 때 null입니다.
 */
export function findClosestOnboardingElement(
    target: EventTarget | null,
): Element | null {
    if (!(target instanceof Element)) {
        return null;
    }
    return target.closest(`[${onboardingVarNameAttr}]`);
}
