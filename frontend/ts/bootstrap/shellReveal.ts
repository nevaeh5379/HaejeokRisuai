import { appShellReady, startupPhase } from "../stores.svelte";
import { appSettings } from "src/ts/storage/sql/settingsStorage.svelte";

/**
 * Controls the single transition from the startup screen to the app shell.
 * In lowSpecMode the reveal is deferred until the runtime settings finished
 * hydrating, so the startup screen stays visible during heavy work.
 *
 * Returns the `revealShell` callback; calling it more than once is a no-op.
 */
export function createShellRevealer(forceDeferred = false): () => void {
  const deferShellUntilRuntimeReady =
    forceDeferred || appSettings.lowSpecMode === true;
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
