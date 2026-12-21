/**
 * Applies a checkbox input event to a boolean setter.
 * 체크박스 입력 이벤트를 불리언 설정 함수에 적용함.
 *
 * @param event - Input change event. 입력 변경 이벤트.
 * @param setChecked - Callback receiving the checked value. 체크 상태를 받는 콜백.
 */
export function handlePromptDiffCheckboxChange(
  event: Event,
  setChecked: (value: boolean) => void,
): void {
  const target = event.currentTarget;
  if (target instanceof HTMLInputElement) {
    setChecked(target.checked);
  }
}

/**
 * Applies a range input event to a numeric setter.
 * 범위 입력 이벤트를 숫자 설정 함수에 적용함.
 *
 * @param event - Input event. 입력 이벤트.
 * @param disabled - Whether the control is disabled. 컨트롤 비활성 여부.
 * @param setValue - Callback receiving the numeric value. 숫자 값을 받는 콜백.
 */
export function handlePromptDiffRangeInput(
  event: Event,
  disabled: boolean,
  setValue: (value: number) => void,
): void {
  if (disabled) return;
  const target = event.currentTarget;
  if (target instanceof HTMLInputElement) {
    setValue(Number.parseInt(target.value, 10));
  }
}
