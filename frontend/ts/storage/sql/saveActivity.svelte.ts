export const saving = $state({
  state: false,
  completedSeq: 0,
  failedSeq: 0,
});

let pendingSaves = 0;

/**
 * Marks the start of an active save operation and returns an idempotent
 * completion callback that updates reactive save indicators.
 * 진행 중인 저장 작업의 시작을 기록하고, 반응형 저장 표시 상태를 갱신하는
 * 멱등 완료 콜백을 반환함.
 *
 * @returns Completion callback accepting whether the save succeeded. 저장 성공 여부를 받는 완료 콜백.
 */
export function beginSave(): (succeeded?: boolean) => void {
  pendingSaves += 1;
  saving.state = true;

  let finished = false;
  return (succeeded = true) => {
    if (finished) return;
    finished = true;
    pendingSaves = Math.max(0, pendingSaves - 1);
    if (succeeded) {
      saving.completedSeq += 1;
    } else {
      saving.failedSeq += 1;
    }
    saving.state = pendingSaves > 0;
  };
}
