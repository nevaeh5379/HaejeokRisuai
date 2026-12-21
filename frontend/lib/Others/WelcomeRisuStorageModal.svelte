<script lang="ts">
  import { fade, scale } from "svelte/transition";
  import { CircleXIcon, RefreshCw, Server } from "@lucide/svelte";
  import * as m from "src/paraglide/messages";
  import Help from "./Help.svelte";

  interface Props {
    compact?: boolean;
    url: string;
    password: string;
    allowInsecureHttp: boolean;
    connecting: boolean;
    error: string;
    closeButtonSize: number;
    t: (fn: () => string) => string;
    onClose: () => void;
    onConnect: () => void;
  }

  let {
    compact = false,
    url = $bindable(""),
    password = $bindable(""),
    allowInsecureHttp = $bindable(false),
    connecting,
    error,
    closeButtonSize,
    t,
    onClose,
    onConnect,
  }: Props = $props();
</script>

<div
  class="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
  in:fade={{ duration: 150 }}
>
  <button
    type="button"
    tabindex="-1"
    class="fixed inset-0 cursor-default border-none outline-none -z-10"
    onclick={onClose}
    aria-label="Close modal"
  ></button>

  <div
    class="bg-darkbg border border-borderc/20 rounded-2xl w-full shadow-2xl flex flex-col relative z-10 {compact
      ? 'p-4 sm:p-5 max-w-sm gap-3.5'
      : 'p-5 md:p-6 max-w-md gap-4'}"
    in:scale={{ duration: 180, start: 0.96 }}
  >
    <!-- Modal Header -->
    <div
      class="flex items-center justify-between border-b border-borderc/15 {compact
        ? 'pb-2.5'
        : 'pb-3'}"
    >
      <h2
        class="font-bold text-sm text-textcolor flex items-center gap-2 {compact
          ? ''
          : 'md:text-base'}"
      >
        <div
          class="p-1.5 rounded-lg bg-blue-500/10 text-blue-400 border border-blue-500/20"
        >
          <Server class="w-4 h-4" />
        </div>
        <span>
          {t(m.setup_storageRemoteLabel) || "셀프 호스트 서버 연결 (베타)"}
        </span>
      </h2>
      <button
        type="button"
        onclick={onClose}
        class="hover:text-green-500 text-textcolor transition-colors cursor-pointer shrink-0 p-1 flex items-center justify-center"
        aria-label="Close"
      >
        <CircleXIcon size={closeButtonSize || 24} />
      </button>
    </div>

    <!-- Form Content -->
    <form
      class="flex flex-col gap-3"
      onsubmit={(event) => {
        event.preventDefault();
        onConnect();
      }}
    >
      <label class="block">
        <span class="text-xs font-bold text-textcolor">
          {t(m.setup_storageServerUrlLabel) || "서버 주소"}
        </span>
        <input
          type="url"
          bind:value={url}
          placeholder={t(m.setup_storageServerUrlPlaceholder) ||
            "https://risu.example.com"}
          autocomplete="url"
          class="mt-1 w-full px-3 py-2.5 rounded-xl bg-darkbutton/30 border border-borderc/20 text-textcolor text-xs focus:border-borderc/50 outline-none transition-colors"
        />
      </label>

      <label class="block">
        <span class="text-xs font-bold text-textcolor flex items-center gap-1.5">
          <span>
            {t(m.setup_storageServerPasswordLabel) || "서버 비밀번호"}
          </span>
          <Help
            text={t(m.setup_storageServerPasswordDesc) ||
              "비밀번호는 저장하지 않고 공개키 등록에만 사용해요."}
          />
        </span>
        <input
          type="password"
          bind:value={password}
          autocomplete="current-password"
          class="mt-1 w-full px-3 py-2.5 rounded-xl bg-darkbutton/30 border border-borderc/20 text-textcolor text-xs focus:border-borderc/50 outline-none transition-colors"
        />
      </label>

      <div class="flex items-center gap-1.5 text-xs text-textcolor select-none">
        <label class="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            bind:checked={allowInsecureHttp}
            class="rounded"
          />
          <span>
            {t(m.setup_storageInsecureHttpLabel) || "안전하지 않은 HTTP 허용"}
          </span>
        </label>
        <Help
          text={t(m.setup_storageInsecureHttpHelp) ||
            "HTTP 허용 시 비암호화 통신이 가능하지만, 네트워크 상에서 내용과 인증 정보가 노출될 수 있어요."}
        />
      </div>

      {#if error}
        <p
          class="rounded-xl bg-red-500/10 border border-red-500/30 p-2.5 text-xs text-red-300 break-words"
        >
          {error}
        </p>
      {/if}

      <div class={compact ? "pt-1" : "pt-2"}>
        <button
          type="submit"
          class="w-full py-2.5 rounded-xl bg-selected hover:bg-selected/90 font-bold text-xs text-textcolor disabled:opacity-50 flex items-center justify-center gap-1.5 transition-colors"
          disabled={connecting || !url.trim()}
        >
          {#if connecting}
            <RefreshCw class="w-3 h-3 animate-spin" />
            <span>{t(m.setup_storageConnecting) || "연결 확인 중..."}</span>
          {:else}
            <span>{t(m.setup_storageConnectUse) || "연결"}</span>
          {/if}
        </button>
      </div>
    </form>
  </div>
</div>
