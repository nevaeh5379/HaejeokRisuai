<script lang="ts">
  import { usePatchSave } from "src/ts/setting/debouncedWrite";
  import {
    PlusIcon,
    TrashIcon,
    LinkIcon,
    CodeXmlIcon,
    PowerIcon,
    PowerOffIcon,
    ShieldIcon,
  } from "@lucide/svelte";
  import PluginPermissionPanel from "./PluginPermissionPanel.svelte";
  import * as m from "src/paraglide/messages";
  import { alertConfirm, alertError, alertMd, alertSelect } from "src/ts/gui/alert";
  import { TriangleAlert } from "@lucide/svelte";

  import { hotReloading } from "src/ts/core/stores.svelte";
  import type { PluginMetadata } from "@risuai/protocol/domain/pluginTypes.ts";
  import { storageVersion } from "src/ts/storage/sql/storageEvents.svelte";
  import {
    checkPluginUpdate,
    importPlugin,
    loadPlugins,
    togglePluginEnabled,
    updatePlugin,
  } from "src/ts/plugins/plugins.svelte";
  import TextInput from "src/lib/UI/GUI/TextInput.svelte";
  import NumberInput from "src/lib/UI/GUI/NumberInput.svelte";
  import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
  import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
  import CheckInput from "src/lib/UI/GUI/CheckInput.svelte";
  import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
  import { hotReloadPluginFiles } from "src/ts/plugins/apiV3/developMode";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { downloadFile } from "src/ts/files/downloadFile";

  let showParams = $state<number[]>([]);
  let showPermissions = $state<string[]>([]);
  let plugins = $state<PluginMetadata[]>([]);
  let isLoading = $state(true);
  let loadFailed = $state(false);
  let loadRequestId = 0;

  async function loadPluginSettings() {
    const requestId = ++loadRequestId;
    isLoading = requestId === 1;
    loadFailed = false;
    try {
      const storage = await getSqlStorage();
      const loaded = await storage.plugin.loadAll();
      if (requestId !== loadRequestId || pluginSave.pending) return;
      plugins = loaded;
    } catch {
      if (requestId !== loadRequestId) return;
      loadFailed = true;
    } finally {
      if (requestId === loadRequestId) {
        isLoading = false;
      }
    }
  }

  const pluginSave = usePatchSave<PluginMetadata["realArg"]>(async (patch, id) => {
    const storage = await getSqlStorage();
    await storage.plugin.patchArguments(id, patch);
  });

  function savePluginArg(plugin: PluginMetadata, arg: string) {
    pluginSave.schedule({ [arg]: plugin.realArg[arg] }, plugin.id);
  }

  /**
   * Reads optional argument metadata without assuming the runtime map contains the key.
   * 런타임 맵에 키가 존재한다고 가정하지 않고 선택적 인자 메타데이터를 읽음.
   *
   * @param plugin - Plugin metadata to inspect. 검사할 플러그인 메타데이터.
   * @param arg - Argument key to look up. 조회할 인자 키.
   * @returns Argument metadata when present, otherwise undefined. 존재 시 인자 메타데이터, 없을 시 undefined.
   */
  function getArgMeta(plugin: PluginMetadata, arg: string) {
    return Object.hasOwn(plugin.argMeta, arg) ? plugin.argMeta[arg] : undefined;
  }

  /**
   * Reads a plugin argument as a string for text-based controls.
   * 텍스트 기반 컨트롤을 위해 플러그인 인자를 문자열로 읽음.
   *
   * @param plugin - Plugin metadata containing the argument. 인자를 포함한 플러그인 메타데이터.
   * @param arg - Argument key to read. 읽을 인자 키.
   * @returns Current argument value coerced to a string. 문자열로 변환된 현재 인자 값.
   */
  function readRealArgString(plugin: PluginMetadata, arg: string): string {
    if (!Object.hasOwn(plugin.realArg, arg)) return "";
    const value = plugin.realArg[arg];
    return typeof value === "string" ? value : String(value);
  }

  /**
   * Writes a string value into a plugin argument map.
   * 문자열 값을 플러그인 인자 맵에 기록함.
   *
   * @param plugin - Plugin metadata to mutate. 변경할 플러그인 메타데이터.
   * @param arg - Argument key to update. 갱신할 인자 키.
   * @param value - New string value. 새 문자열 값.
   */
  function writeRealArgString(plugin: PluginMetadata, arg: string, value: string) {
    plugin.realArg[arg] = value;
    savePluginArg(plugin, arg);
  }

  /**
   * Reads a plugin argument as a number for numeric controls.
   * 숫자 컨트롤을 위해 플러그인 인자를 숫자로 읽음.
   *
   * @param plugin - Plugin metadata containing the argument. 인자를 포함한 플러그인 메타데이터.
   * @param arg - Argument key to read. 읽을 인자 키.
   * @returns Current argument value coerced to a number. 숫자로 변환된 현재 인자 값.
   */
  function readRealArgNumber(plugin: PluginMetadata, arg: string): number {
    if (!Object.hasOwn(plugin.realArg, arg)) return 0;
    const value = plugin.realArg[arg];
    return typeof value === "number" ? value : Number(value);
  }

  /**
   * Writes a numeric value into a plugin argument map.
   * 숫자 값을 플러그인 인자 맵에 기록함.
   *
   * @param plugin - Plugin metadata to mutate. 변경할 플러그인 메타데이터.
   * @param arg - Argument key to update. 갱신할 인자 키.
   * @param value - New numeric value. 새 숫자 값.
   */
  function writeRealArgNumber(plugin: PluginMetadata, arg: string, value: number) {
    plugin.realArg[arg] = value;
    savePluginArg(plugin, arg);
  }

  $effect(() => {
    void storageVersion.plugin;
    if (!pluginSave.pending) void loadPluginSettings();
  });
</script>

<h2 class="mb-2 text-2xl font-bold mt-2">{m.plugin()}</h2>

<span class="text-draculared text-xs mb-4">{m.pluginWarn()}</span>

{#if isLoading}
  <div role="status" class="text-textcolor2 py-4">{m.loading()}...</div>
{:else if loadFailed}
  <div role="alert" class="text-textcolor2 py-4">
    <p>{m.pluginLoadFailed()}</p>
    <button
      class="mt-2 hover:text-textcolor cursor-pointer"
      onclick={loadPluginSettings}
    >
      {m.pluginLoadRetry()}
    </button>
  </div>
{:else}
  <div class="border-solid border-darkborderc p-2 flex flex-col border-1">
    {#if plugins.length === 0}
      <span class="text-textcolor2">{m.noPlugins()}</span>
    {/if}
    {#each plugins as plugin, i (plugin.id)}
      {#if i !== 0}
        <div
          class="border-darkborderc mt-2 mb-2 w-full border-solid border-b-1 seperator"
        ></div>
      {/if}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <div
        class="flex gap-2"
        aria-labelledby="show-params"
        role="button"
        tabindex="0"
        onclick={() => {
          if (showParams.includes(i)) {
            showParams.splice(showParams.indexOf(i), 1);
          } else {
            showParams.push(i);
          }
        }}
      >
        <div class="font-bold grow">
          <span>
            {plugin.displayName ?? plugin.name}
          </span>
          {#if hotReloading.includes(plugin.name)}
            <span
              class="text-sm rounded bg-amber-700 ml-2 px-2 py-1 text-white"
            >
              Hot
            </span>
          {/if}
        </div>
        {#if plugin.version === 2 || plugin.version === "2.1"}
          <button
            class="text-yellow-400 hover:gray-200 cursor-pointer"
            onclick={() => {
              alertMd(m.pluginV2Warning());
            }}
          >
            <TriangleAlert />
          </button>
        {/if}

        {#if Array.isArray(plugin.customLink)}
          {#each plugin.customLink as link, linkIndex (`${linkIndex}:${link.link}`)}
            {#if typeof link.link === "string" && (link.link.startsWith("http://") || link.link.startsWith("https://"))}
              <a
                href={link.link}
                target="_blank"
                rel="nofollow noopener noreferrer"
                class="text-textcolor2 hover:text-textcolor cursor-pointer"
                title={link.hoverText}
              >
                <LinkIcon></LinkIcon>
              </a>
            {/if}
          {/each}
        {/if}

        {#if plugin.updateURL}
          {#await checkPluginUpdate(plugin) then updateInfo}
            {#if updateInfo}
              <button
                class="text-green-400 hover:gray-200 cursor-pointer"
                onclick={async () => {
                  const v = await alertConfirm(
                    m.pluginUpdateFoundInstallIt(),
                  );
                  if (v) {
                    await pluginSave.flush();
                    void updatePlugin(plugin);
                  }
                }}
              >
                <PlusIcon />
              </button>
            {/if}
          {/await}
        {/if}

        {#if plugin.version === "3.0"}
          <button
            type="button"
            class="hover:gray-200 cursor-pointer"
            class:text-textcolor={showPermissions.includes(plugin.id)}
            class:text-textcolor2={!showPermissions.includes(plugin.id)}
            title="플러그인 권한 관리"
            aria-label="플러그인 권한 관리"
            aria-expanded={showPermissions.includes(plugin.id)}
            onclick={(e) => {
              e.stopPropagation();
              if (showPermissions.includes(plugin.id)) {
                showPermissions.splice(showPermissions.indexOf(plugin.id), 1);
              } else {
                showPermissions.push(plugin.id);
              }
            }}
          >
            <ShieldIcon />
          </button>
        {/if}

        <button
          class="textcolor2 hover:gray-200 cursor-pointer"
          onclick={async (e) => {
            await pluginSave.flush();
            await togglePluginEnabled(plugin.id);
            e.preventDefault();
          }}
        >
          {#if plugin.enabled}
            <PowerIcon />
          {:else}
            <PowerOffIcon />
          {/if}
        </button>

        <!--Also, remove button.-->
        <button
          class="textcolor2 hover:gray-200 cursor-pointer"
          onclick={async () => {
            const v = await alertConfirm(
              m.removeConfirm() + (plugin.displayName ?? plugin.name),
            );
            if (v) {
              const storage = await getSqlStorage();
              const active = await storage.preset.active.get();
              const firstPreset = (await storage.preset.list({ offset: 0, limit: 1 })).at(0);
              const targetId = active?.id ?? firstPreset?.id ?? null;
              if (targetId) {
                const fields = await storage.preset.read(
                  targetId,
                  "currentPluginProvider",
                );
                if (fields.currentPluginProvider === plugin.name) {
                  await storage.preset.update(targetId, {
                    currentPluginProvider: "",
                  });
                }
              }
              await pluginSave.flush();
              await storage.plugin.delete(plugin.id);
              await loadPlugins();
            }
          }}
        >
          <TrashIcon />
        </button>
      </div>
      {#if plugin.version === "3.0" && showPermissions.includes(plugin.id)}
        <PluginPermissionPanel {plugin} />
      {/if}
      {#if plugin.version === 1}
        <span class="text-draculared text-xs">
          {m.pluginVersionWarn()
            .replace("{{plugin_version}}", "API V1")
            .replace("{{required_version}}", "API V3")}
        </span>
        <!--List up args-->
      {:else if Object.keys(plugin.arguments).filter((i) => !i.startsWith("hidden_")).length > 0 && showParams.includes(i)}
        <div class="flex flex-col mt-2 bg-dark-900/50 p-3">
          {#each Object.keys(plugin.arguments) as arg (arg)}
            {@const meta = getArgMeta(plugin, arg)}
            {#if !arg.startsWith("hidden_")}
              {#if typeof meta?.divider === "string"}
                {#if meta.divider}
                  <div class="flex items-center mt-6">
                    <div
                      aria-hidden="true"
                      class="w-full border-t border-darkborderc"
                    ></div>
                    <div class="relative flex justify-center">
                      <span class="px-2 text-sm text-textarea text-nowrap">
                        {meta.divider}
                      </span>
                    </div>
                    <div
                      aria-hidden="true"
                      class="w-full border-t border-darkborderc"
                    ></div>
                  </div>
                {:else}
                  <div
                    aria-hidden="true"
                    class="w-full border-t border-darkborderc mt-6"
                  ></div>
                {/if}
              {/if}
              <span class="mb-2 mt-6">
                {meta?.name || arg}
              </span>
              {#if meta?.description}
                <span class="mb-2 text-sm text-textcolor2">
                  {meta.description}
                </span>
              {/if}
              {#if Array.isArray(plugin.arguments[arg])}
                <SelectInput
                  className="mt-2 mb-4"
                  bind:value={() => readRealArgString(plugins[i], arg), (value: string) => { writeRealArgString(plugins[i], arg, value); }}
                >
                  {#each plugin.arguments[arg] as a, optIndex (`${optIndex}:${a}`)}
                    <OptionInput value={a}>{a}</OptionInput>
                  {/each}
                </SelectInput>
              {:else if plugin.arguments[arg] === "string"}
                {#if meta?.textarea}
                  <TextAreaInput
                    bind:value={() => readRealArgString(plugins[i], arg), (value: string) => { writeRealArgString(plugins[i], arg, value); }}
                    placeholder={meta.placeholder}
                  />
                {:else if meta?.radio}
                  {#each meta.radio.split(",") as radioOption, radioIndex (`${radioIndex}:${radioOption}`)}
                    <CheckInput
                      check={plugins[i].realArg[arg] ===
                        radioOption.split("|").at(-1)}
                      onChange={(e) => {
                        if (e) {
                          const nextValue = radioOption.split("|").at(-1) ?? "";
                          plugins[i].realArg[arg] = nextValue;
                          savePluginArg(plugins[i], arg);
                        }
                      }}
                      margin={false}
                      name={radioOption.split("|").at(0)}
                    />
                  {/each}
                {:else}
                  <TextInput
                    bind:value={() => readRealArgString(plugins[i], arg), (value: string) => { writeRealArgString(plugins[i], arg, value); }}
                    placeholder={meta?.placeholder}
                  />
                {/if}
              {:else}
                {#if meta?.checkbox}
                  <CheckInput
                    check={plugins[i].realArg[arg] === "1"}
                    onChange={(e) => {
                      plugins[i].realArg[arg] = e ? "1" : "0";
                      savePluginArg(plugins[i], arg);
                    }}
                    margin={false}
                    name={meta.checkbox === "1"
                      ? m.enable()
                      : meta.checkbox}
                  />
                {:else if meta?.radio}
                  {#each meta.radio.split(",") as radioOption, radioIndex (`${radioIndex}:${radioOption}`)}
                    <CheckInput
                      check={plugins[i].realArg[arg] ===
                        parseInt(radioOption.split("|").at(-1) ?? "", 10)}
                      onChange={(e) => {
                        if (e) {
                          plugins[i].realArg[arg] = parseInt(
                            radioOption.split("|").at(-1) ?? "",
                            10,
                          );
                          savePluginArg(plugins[i], arg);
                        }
                      }}
                      margin={false}
                      name={radioOption.split("|").at(0)}
                    />
                  {/each}
                {:else}
                  <NumberInput
                    bind:value={() => readRealArgNumber(plugins[i], arg), (value: number) => { writeRealArgNumber(plugins[i], arg, value); }}
                    placeholder={meta?.placeholder}
                  />
                {/if}
              {/if}
            {/if}
          {/each}
        </div>
      {/if}
    {/each}
  </div>
  <div class="text-textcolor2 mt-2 flex gap-2">
    <button
      onclick={() => {
        void importPlugin();
      }}
      class="hover:text-textcolor cursor-pointer"
      data-testid="settings-plugin-import-button"
    >
      <PlusIcon />
    </button>

    <button
      onclick={async () => {
        const v = parseInt(
          await alertSelect([
            "Import plugin with hot reload",
            "Download plugin template",
            m.cancel(),
          ]),
        );
        switch (v) {
          case 0:
            await pluginSave.flush();
            await hotReloadPluginFiles();
            break;
          case 1: {
            try {
              const response = await fetch("/plugin_start.7z");
              if (!response.ok) {
                throw new Error(
                  `Failed to load plugin template (${response.status})`,
                );
              }
              await downloadFile(
                "plugin_starter.7z",
                await response.arrayBuffer(),
              );
            } catch (error) {
              void alertError(error);
            }
            break;
          }
        }
      }}
      class="hover:text-textcolor cursor-pointer"
    >
      <CodeXmlIcon />
    </button>
  </div>
{/if}
