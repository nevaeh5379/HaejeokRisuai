<script lang="ts">
  import * as m from 'src/paraglide/messages';
  import {
    HardDrive,
    RefreshCw,
    Server,
    WifiOff,
  } from '@lucide/svelte';
  import {
    dismissRemoteStorageDisconnect,
    openRemoteStorageDisconnectSetup,
    reopenRemoteStorageDisconnectModal,
    storageProfileGate,
  } from 'src/ts/storage/runtime/storageProfileGate';
  import { retryNodeRealtimeConnectionNow } from 'src/ts/process/realtime/nodeRealtimeSync';
  import { isTauriMacOS, isTauriWindows } from 'src/ts/core/platform';
  import { windowDragRegion } from 'src/ts/desktop/nativeWindowChrome';
  import AirisuMascot from '../UI/AirisuMascot.svelte';
  import {
    connectAndSaveRemoteStorageProfile,
    probeRemoteStorageProfile,
    switchToLocalStorageProfile,
  } from './storageProfileSetupHelpers';

  let remoteUrl = $state('');
  let allowInsecureHttp = $state(false);
  let password = $state('');
  let connecting = $state(false);
  let retrying = $state(false);
  let formExpanded = $state(false);
  let localError = $state('');
  let lastSyncedUrl = $state('');
  let lastGateStatus = $state<'idle' | 'failure' | 'disconnected'>('idle');

  const gate = $derived($storageProfileGate);
  const isFailure = $derived(gate.status === 'failure');
  const isDisconnected = $derived(gate.status === 'disconnected');
  const isBannerMode = $derived(gate.status === 'disconnected' && gate.dismissed);
  const activeProfile = $derived(gate.status === 'idle' ? null : gate.profile);
  const displayError = $derived(localError || (gate.status === 'idle' ? '' : gate.error));

  $effect(() => {
    const current = $storageProfileGate;
    if (current.status === 'idle') {
      lastGateStatus = 'idle';
      lastSyncedUrl = '';
      localError = '';
      formExpanded = false;
      return;
    }
    const statusChanged = current.status !== lastGateStatus;
    const urlChanged = current.profile.baseUrl !== lastSyncedUrl;
    if (statusChanged || urlChanged) {
      remoteUrl = current.profile.baseUrl;
      allowInsecureHttp = current.profile.allowInsecureHttp;
      localError = '';
      lastGateStatus = current.status;
      lastSyncedUrl = current.profile.baseUrl;
      if (current.status === 'failure') {
        formExpanded = false;
      }
    }
    if (current.status === 'disconnected' && current.showSetup) {
      formExpanded = true;
    }
  });

  /**
   * Probes the currently configured remote server and resumes or reloads on success.
   * 현재 설정된 원격 서버를 확인하고 성공 시 재개하거나 앱을 다시 불러옴.
   */
  async function handleRetry(): Promise<void> {
    if (!activeProfile || retrying || connecting) return;
    retrying = true;
    localError = '';
    try {
      if (isFailure) {
        await probeRemoteStorageProfile(activeProfile);
        location.reload();
        return;
      }
      await retryNodeRealtimeConnectionNow();
    } catch (cause) {
      localError = cause instanceof Error ? cause.message : String(cause);
    } finally {
      retrying = false;
    }
  }

  /**
   * Connects to the entered remote server, persists the profile, and reloads.
   * 입력된 원격 서버에 연결하고 프로필을 저장한 뒤 다시 불러옴.
   */
  async function handleConnectRemote(): Promise<void> {
    if (connecting || retrying) return;
    connecting = true;
    localError = '';
    try {
      await connectAndSaveRemoteStorageProfile({
        baseUrl: remoteUrl,
        allowInsecureHttp,
        password,
        pageProtocol: location.protocol,
      });
    } catch (cause) {
      localError = cause instanceof Error ? cause.message : String(cause);
    } finally {
      connecting = false;
      password = '';
    }
  }

  /**
   * Expands the new-server connection form and focuses it into view.
   * 새 서버 연결 폼을 펼침.
   */
  function handleShowForm(): void {
    localError = '';
    if (isDisconnected) {
      openRemoteStorageDisconnectSetup();
    }
    formExpanded = true;
  }

  /**
   * Reopens the recovery modal directly on the storage change form from the banner.
   * 배너에서 저장소 변경 폼이 열린 복구 모달을 다시 염.
   */
  function handleBannerChangeStorage(): void {
    reopenRemoteStorageDisconnectModal();
    openRemoteStorageDisconnectSetup();
    formExpanded = true;
  }
</script>

{#if isBannerMode && activeProfile}
  <div
    class="fixed top-0 inset-x-0 z-[60] flex flex-wrap items-center gap-2 border-b border-draculared/40 bg-darkbg/95 px-3 py-2 text-xs text-textcolor shadow-lg backdrop-blur-xs sm:px-4"
    role="status"
    aria-live="polite"
  >
    <WifiOff class="size-4 shrink-0 text-draculared" />
    <span class="min-w-0 flex-1 truncate font-medium">
      {m.storageRecovery_bannerText()} ({activeProfile.baseUrl})
    </span>
    <div class="flex shrink-0 items-center gap-1.5">
      <button
        type="button"
        class="inline-flex items-center gap-1 rounded-lg bg-selected px-2.5 py-1.5 font-semibold disabled:opacity-50"
        disabled={retrying}
        onclick={() => void handleRetry()}
      >
        <RefreshCw class="size-3.5 {retrying ? 'animate-spin' : ''}" />
        <span>{retrying ? m.storageRecovery_retrying() : m.storageRecovery_retry()}</span>
      </button>
      <button
        type="button"
        class="rounded-lg border border-borderc bg-bgcolor px-2.5 py-1.5 font-medium"
        onclick={handleBannerChangeStorage}
      >
        {m.storageRecovery_changeStorage()}
      </button>
    </div>
  </div>
{:else if activeProfile}
  <div
    class={isFailure
      ? 'relative flex h-full w-full items-center justify-center overflow-auto bg-bgcolor p-4 text-textcolor sm:p-6'
      : 'fixed inset-0 z-[60] flex items-center justify-center overflow-auto bg-black/70 p-4 text-textcolor backdrop-blur-xs sm:p-6'}
    role="alertdialog"
    aria-modal="true"
    aria-labelledby="storage-recovery-title"
  >
    {#if isFailure && (isTauriMacOS || isTauriWindows)}
      <div
        class="absolute top-0 left-0 right-1 z-[1] h-10"
        use:windowDragRegion
        aria-hidden="true"
      ></div>
    {/if}

    <section class="w-full max-w-2xl rounded-2xl border border-borderc bg-darkbg p-5 shadow-xl sm:p-7">
      <div class="mb-5 flex flex-col gap-4 sm:flex-row sm:items-center">
        <AirisuMascot variant="error" className="mx-auto h-24 w-24 shrink-0 object-contain sm:mx-0" eager />
        <div class="min-w-0 flex-1">
          <h1 id="storage-recovery-title" class="text-xl font-bold">
            {m.storageRecovery_title()}
          </h1>
          <p class="mt-1.5 break-words text-sm text-textcolor2">
            {m.storageRecovery_description({ url: activeProfile.baseUrl })}
          </p>
        </div>
      </div>

      {#if displayError}
        <p class="mb-4 break-words rounded-xl border border-draculared/40 bg-draculared/10 p-3 text-xs text-draculared sm:text-sm">
          {displayError}
        </p>
      {/if}

      <div class="grid gap-2.5 sm:grid-cols-3">
        <button
          type="button"
          class="inline-flex items-center justify-center gap-2 rounded-xl bg-selected px-4 py-2.5 text-sm font-bold disabled:opacity-50"
          disabled={retrying || connecting}
          onclick={() => void handleRetry()}
        >
          <RefreshCw class="size-4 {retrying ? 'animate-spin' : ''}" />
          <span>{retrying ? m.storageRecovery_retrying() : m.storageRecovery_retry()}</span>
        </button>

        <button
          type="button"
          class="inline-flex items-center justify-center gap-2 rounded-xl border border-borderc bg-darkbutton px-4 py-2.5 text-sm font-semibold disabled:opacity-50"
          disabled={connecting}
          onclick={handleShowForm}
        >
          <Server class="size-4" />
          <span>{m.storageRecovery_connectNew()}</span>
        </button>

        <button
          type="button"
          class="inline-flex items-center justify-center gap-2 rounded-xl border border-draculared/60 px-4 py-2.5 text-sm font-semibold text-draculared disabled:opacity-50"
          disabled={connecting || retrying}
          onclick={switchToLocalStorageProfile}
        >
          <HardDrive class="size-4" />
          <span>{m.storageRecovery_switchLocal()}</span>
        </button>
      </div>

      <p class="mt-2.5 text-xs text-textcolor2">
        {m.storageRecovery_switchLocalHint()}
      </p>

      {#if formExpanded}
        <form
          class="mt-5 space-y-4 border-t border-borderc/40 pt-5"
          onsubmit={(event) => {
            event.preventDefault();
            void handleConnectRemote();
          }}
        >
          <label class="block">
            <span class="text-sm font-bold">{m.setup_storageServerUrlLabel()}</span>
            <input
              type="url"
              class="mt-1 w-full rounded-xl border border-borderc bg-bgcolor px-3 py-2.5 text-sm outline-none focus:border-selected"
              bind:value={remoteUrl}
              placeholder={m.setup_storageServerUrlPlaceholder()}
              autocomplete="url"
              required
            />
          </label>

          <label class="block">
            <span class="text-sm font-bold">{m.setup_storageServerPasswordLabel()}</span>
            <input
              type="password"
              class="mt-1 w-full rounded-xl border border-borderc bg-bgcolor px-3 py-2.5 text-sm outline-none focus:border-selected"
              bind:value={password}
              autocomplete="current-password"
            />
            <span class="mt-1 block text-xs text-textcolor2">
              {m.setup_storageServerPasswordDesc()} {m.storageRecovery_passwordOptionalHint()}
            </span>
          </label>

          <label class="flex items-start gap-2 text-sm text-textcolor2">
            <input class="mt-1" type="checkbox" bind:checked={allowInsecureHttp} />
            <span>{m.setup_storageInsecureHttpLabel()} — {m.setup_storageInsecureHttpHelp()}</span>
          </label>

          <button
            type="submit"
            class="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-selected px-4 py-2.5 text-sm font-bold disabled:opacity-50"
            disabled={connecting || retrying || !remoteUrl.trim()}
          >
            {#if connecting}
              <RefreshCw class="size-4 animate-spin" />
              <span>{m.setup_storageConnecting()}</span>
            {:else}
              <span>{m.setup_storageConnectUse()}</span>
            {/if}
          </button>
        </form>
      {/if}

      {#if isDisconnected}
        <div class="mt-4 flex justify-end border-t border-borderc/30 pt-3">
          <button
            type="button"
            class="rounded-lg px-3 py-1.5 text-xs font-medium text-textcolor2 hover:text-textcolor"
            onclick={dismissRemoteStorageDisconnect}
          >
            {m.storageRecovery_dismiss()}
          </button>
        </div>
      {/if}
    </section>
  </div>
{/if}
