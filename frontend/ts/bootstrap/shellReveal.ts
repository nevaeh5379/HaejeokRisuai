import { appShellReady, startupPhase } from "../core/stores.svelte";

/**
 * Controls the single transition from the startup screen to the app shell.
 * In lowSpecMode the reveal is deferred until the runtime settings finished
 * hydrating, so the startup screen stays visible during heavy work.
 * 시작 화면에서 앱 셸로의 단일 전환을 제어합니다. lowSpecMode에서는 런타임 설정
 * 로딩이 끝날 때까지 셸 표시를 지연하여 무거운 작업 중에도 시작 화면을 유지합니다.
 *
 * @param forceDeferred - Always defer the reveal when true. true이면 항상 표시를 지연합니다.
 * @param lowSpecMode - Whether low-spec deferral is enabled. 저사양 지연 모드 활성화 여부입니다.
 * @returns The `revealShell` callback; calling it more than once is a no-op. `revealShell` 콜백이며 여러 번 호출해도 한 번만 동작합니다.
 */
export function createShellRevealer(
  forceDeferred = false,
  lowSpecMode = false,
): () => void {
  const deferShellUntilRuntimeReady = forceDeferred || lowSpecMode === true;
  let shellReady = false;
  const revealShell = () => {
    if (shellReady) return;
    shellReady = true;
    appShellReady.set(true);
    startupPhase.set("shell-ready");
    performance.mark("shell-ready");
  };
  if (!deferShellUntilRuntimeReady) revealShell();

  return revealShell;
}
