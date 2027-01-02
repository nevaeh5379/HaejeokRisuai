<script lang="ts">
  import { onMount } from "svelte";
  import * as m from "src/paraglide/messages";
  import type { PluginMetadata } from "@risuai/protocol/domain/pluginTypes.ts";
  import type { PluginPermission } from "src/ts/plugins/apiV3/pluginPermissionCache";
  import {
    getPluginScriptHash,
    getStoredPluginPermissions,
    pluginPermissionList,
    setStoredPluginPermission,
    type PluginPermissionState,
  } from "src/ts/plugins/apiV3/pluginPermissionStore";

  interface Props {
    plugin: PluginMetadata;
  }

  const { plugin }: Props = $props();

  const stateOptions: readonly PluginPermissionState[] = [
    "ask",
    "allow",
    "deny",
  ];

  const permissionLabels: Record<PluginPermission, string> = {
    fetchLogs: "요청 로그 조회 (fetchLogs)",
    db: "전체 데이터베이스 읽기 (db)",
    mainDom: "메인 DOM 접근 (mainDom)",
    replacer: "채팅/프롬프트 치환 (replacer)",
    provider: "AI 프로바이더 등록 (provider)",
    sendChat: "채팅 자동 전송 (sendChat)",
    inlay: "인레이 에셋 접근 (inlay)",
  };

  const stateLabels: Record<PluginPermissionState, string> = {
    ask: "묻기",
    allow: "허용",
    deny: "거부",
  };

  let scriptHash = $state<string | null>(null);
  let states = $state<Record<PluginPermission, PluginPermissionState> | null>(
    null,
  );
  let loadFailed = $state(false);
  let saving = $state(false);

  async function load() {
    loadFailed = false;
    try {
      scriptHash = await getPluginScriptHash(plugin);
      states = await getStoredPluginPermissions(scriptHash);
    } catch (error) {
      console.error(error);
      loadFailed = true;
    }
  }

  async function setState(
    permission: PluginPermission,
    state: PluginPermissionState,
  ) {
    if (!scriptHash || !states || saving) return;
    saving = true;
    try {
      await setStoredPluginPermission(plugin.name, scriptHash, permission, state);
      states[permission] = state;
    } finally {
      saving = false;
    }
  }

  async function resetAll() {
    if (!scriptHash || !states || saving) return;
    saving = true;
    try {
      for (const permission of pluginPermissionList) {
        await setStoredPluginPermission(
          plugin.name,
          scriptHash,
          permission,
          "ask",
        );
        states[permission] = "ask";
      }
    } finally {
      saving = false;
    }
  }

  function stateClass(
    option: PluginPermissionState,
    current: PluginPermissionState,
  ) {
    if (option !== current) {
      return "text-textcolor2 hover:text-textcolor hover:bg-textcolor/5";
    }
    if (option === "allow") return "bg-green-700 text-white";
    if (option === "deny") return "bg-draculared text-white";
    return "bg-selected text-textcolor";
  }

  onMount(() => {
    void load();
  });
</script>

<div class="flex flex-col mt-2 bg-dark-900/50 p-3 gap-2 rounded-md border border-darkborderc/60">
  <span class="font-bold text-sm">플러그인 권한 관리</span>
  <span class="text-xs text-textcolor2">
    이 플러그인의 API V3 권한(묻기 / 허용 / 거부)을 개별 제어합니다.
  </span>
  {#if loadFailed}
    <div role="alert" class="text-textcolor2 text-sm">
      <p>권한 정보를 불러오지 못했습니다.</p>
      <button
        type="button"
        class="mt-1 hover:text-textcolor cursor-pointer"
        onclick={load}
      >
        {m.pluginLoadRetry()}
      </button>
    </div>
  {:else if !states}
    <div role="status" class="text-textcolor2 text-sm">{m.loading()}...</div>
  {:else}
    {#each pluginPermissionList as permission (permission)}
      <div class="flex flex-wrap items-center gap-2 justify-between">
        <span class="text-sm">{permissionLabels[permission]}</span>
        <div
          class="flex border border-darkborderc rounded-md overflow-hidden text-xs"
          role="radiogroup"
          aria-label={permissionLabels[permission]}
        >
          {#each stateOptions as option (option)}
            <button
              type="button"
              role="radio"
              aria-checked={states[permission] === option}
              disabled={saving}
              class="px-2.5 py-1 cursor-pointer transition-colors {stateClass(option, states[permission])}"
              onclick={() => setState(permission, option)}
            >
              {stateLabels[option]}
            </button>
          {/each}
        </div>
      </div>
    {/each}
    <div>
      <button
        type="button"
        class="text-xs text-textcolor2 hover:text-textcolor cursor-pointer mt-1"
        disabled={saving}
        onclick={resetAll}
      >
        모든 권한 초기화
      </button>
    </div>
  {/if}
</div>
