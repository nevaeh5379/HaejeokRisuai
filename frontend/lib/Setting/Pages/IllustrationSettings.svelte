<script lang="ts">
  import { useSettingsSave } from "src/ts/setting/debouncedWrite";
  import * as m from "src/paraglide/messages";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import {
  DEFAULT_ILLUSTRATION_SETTINGS,
  resolveIllustrationSettings,
  type IllustrationOverrides,
  type IllustrationSettings,
} from "@risuai/protocol/src/illustration.ts";
  import { prepareBrowserProviderContext } from "src/ts/process/request/providerContextAdapter";
  import { LLMFormat } from "src/ts/model/modellist";
  import { isNodeServer } from "src/ts/core/platform";
  import Help from "src/lib/Others/Help.svelte";

  let { characterId }: { characterId?: string } = $props();
  const settingsKeys = ["illustration"] as const;
  const settingsQuery = createSqlQuery({
    query: async () => {
      trackSettingKeys(settingsKeys);
      const sql = await getSqlStorage();
      return sql.setting.getMany(settingsKeys);
    },
  });
  const charQuery = createSqlQuery({
    domains: ["character"],
    query: async () => {
      const chaId = characterId;
      if (!chaId) return null;
      const sql = await getSqlStorage();
      const fields = await sql.character.read(chaId, "illustration");
      return fields.illustration ?? {};
    },
  });
  const browserSubmodelQuery = createSqlQuery({
    domains: ["preset"],
    query: async () => {
      const { prepared } = await prepareBrowserProviderContext(
        { formated: [], bias: {} },
        "submodel",
      );
      return (
        prepared.modelInfo.format === LLMFormat.Plugin ||
        prepared.modelInfo.format === LLMFormat.WebLLM
      );
    },
  });
  const illustrationSave = useSettingsSave();
  let globalDraft = $state.raw<IllustrationSettings>();
  let characterDraft = $state.raw<{ id: string; value: IllustrationOverrides }>();
  const globalIllustration = $derived(globalDraft ?? settingsQuery.data?.illustration);
  const char = $derived.by(() => {
    if (!characterId) return undefined;
    if (characterDraft?.id === characterId) return characterDraft.value;
    return charQuery.data ?? undefined;
  });

  $effect(() => {
    if (settingsQuery.data && !illustrationSave.pending) globalDraft = undefined;
  });

  $effect(() => {
    if (charQuery.data && !illustrationSave.pending) characterDraft = undefined;
  });
  const own = $derived(
    characterId
      ? char ?? {}
      : globalIllustration ?? DEFAULT_ILLUSTRATION_SETTINGS,
  );
  const effective = $derived(
    resolveIllustrationSettings(globalIllustration, char),
  );
  const browserSubmodel = $derived(browserSubmodelQuery.data ?? false);

  /**
   * Persists the global illustration settings in root settings storage.
   * 범용 삽화 설정을 루트 설정 저장소에 저장함.
   *
   * @param next - Complete illustration settings to save. 저장할 전체 삽화 설정.
   */
  async function saveGlobalIllustration(next: IllustrationSettings): Promise<void> {
    const sql = await getSqlStorage();
    await sql.setting.set("illustration", next);
  }

  /**
   * Persists illustration overrides on a specific character.
   * 특정 캐릭터의 삽화 변경값을 저장함.
   *
   * @param chaId - Character ID to update. 갱신할 캐릭터 ID.
   * @param illustration - Character illustration overrides. 캐릭터 삽화 변경값.
   */
  async function saveCharacterIllustration(
    chaId: string,
    illustration: IllustrationOverrides,
  ): Promise<void> {
    const sql = await getSqlStorage();
    await sql.character.update(chaId, { illustration });
  }

  /**
   * Updates the global setting or a character override to restore inheritance.
   * 범용 설정을 갱신하거나 캐릭터 변경값을 삭제해 상속을 복원함.
   *
   * @param key - Illustration setting being edited. 편집할 삽화 설정 키.
   * @param value - New value, or undefined to inherit for a character. 새 값, 캐릭터 상속 복원 시 undefined.
   */
  function set<K extends keyof IllustrationSettings>(key: K, value: IllustrationSettings[K] | undefined) {
    if (characterId) {
      const current = char;
      if (!current) return;
      const next: IllustrationOverrides = { ...current };
      if (value === undefined) {
        delete next[key];
      } else {
        next[key] = value;
      }
      const id = characterId;
      characterDraft = { id, value: next };
      illustrationSave.schedule(() => saveCharacterIllustration(id, next), id);
    } else {
      const next: IllustrationSettings = {
        ...DEFAULT_ILLUSTRATION_SETTINGS,
        ...(globalIllustration ?? {}),
      };
      if (value === undefined) {
        delete next[key];
      } else {
        next[key] = value;
      }
      globalDraft = next;
      illustrationSave.schedule(() => saveGlobalIllustration(next));
    }
  }

  /**
   * Updates tag request mode from a raw select value.
   * 원시 선택 값에서 태그 요청 모드를 갱신함.
   *
   * @param value - Raw select value. 원시 선택 값.
   */
  function setTagRequestMode(value: string): void {
    if (value === "inherit") {
      set("tagRequestMode", undefined);
    } else {
      set("tagRequestMode", value === "parallel" ? "parallel" : "sequential");
    }
  }
  function setDisplayWidth(input: HTMLInputElement) {
    if (input.value === "" && characterId) {
      set("displayWidth", undefined);
      return;
    }
    const width = resolveIllustrationSettings({
      displayWidth: input.value === "" ? DEFAULT_ILLUSTRATION_SETTINGS.displayWidth : input.valueAsNumber,
    }).displayWidth;
    input.value = String(width);
    set("displayWidth", width);
  }
  const booleans = ["enabled", "includeDescription", "includePersona", "includeLorebook", "includeMemory"] as const;
  const texts = ["markerInstructions", "tagInstructions", "basePrompt", "negativePrompt"] as const;
  /**
   * Explicit lookup maps from Paraglide message functions, keyed by tag request mode and setting key.
   * 태그 요청 모드 및 설정 키별 Paraglide 메시지 함수의 명시적 조회 맵.
   */
  const tagRequestModeMessages: Record<NonNullable<IllustrationSettings["tagRequestMode"]>, () => string> = {
    sequential: m.illustration_sequential,
    parallel: m.illustration_parallel,
  };
  const booleanLabels: Record<typeof booleans[number], () => string> = {
    enabled: m.illustration_enabled,
    includeDescription: m.illustration_includeDescription,
    includePersona: m.illustration_includePersona,
    includeLorebook: m.illustration_includeLorebook,
    includeMemory: m.illustration_includeMemory,
  };
  const textLabels: Record<typeof texts[number], () => string> = {
    markerInstructions: m.illustration_markerInstructions,
    tagInstructions: m.illustration_tagInstructions,
    basePrompt: m.illustration_basePrompt,
    negativePrompt: m.illustration_negativePrompt,
  };
</script>

<section class="my-4 flex flex-col gap-3 rounded-md border border-darkborderc p-3 text-textcolor">
  <div class="flex items-center gap-1.5">
    <h3 class="font-bold">{m.illustration_title()}</h3>
    <Help text={m.illustration_description()} name={m.illustration_title()} />
  </div>
  <label class="flex items-center justify-between gap-2">
    <span class="flex items-center gap-1.5">
      <span>{m.illustration_generationCount()}</span>
      <Help text={m.illustration_generationCountHelp()} name={m.illustration_generationCount()} />
    </span>
    <select class="rounded border border-darkborderc bg-darkbg p-1 text-textcolor" aria-label={m.illustration_generationCount()}
      value={characterId && own.generationCount === undefined ? "inherit" : String(effective.generationCount)}
      onchange={(e) => set("generationCount", e.currentTarget.value === "inherit" ? undefined : Number(e.currentTarget.value))}>
      {#if characterId}<option value="inherit">{m.illustration_inherit()} ({effective.generationCount})</option>{/if}
      {#each [1, 2, 3, 4, 5, 6, 7, 8] as count (count)}<option value={String(count)}>{count}</option>{/each}
    </select>
  </label>
  <label class="flex items-center justify-between gap-2">
    <span class="flex items-center gap-1.5">
      <span>{m.illustration_tagRequestMode()}</span>
      <Help text={m.illustration_tagRequestModeHelp()} name={m.illustration_tagRequestMode()} />
    </span>
    <select class="rounded border border-darkborderc bg-darkbg p-1 text-textcolor" aria-label={m.illustration_tagRequestMode()}
      value={characterId && own.tagRequestMode === undefined ? "inherit" : effective.tagRequestMode}
      onchange={(e) => setTagRequestMode(e.currentTarget.value)}>
      {#if characterId}<option value="inherit">{m.illustration_inherit()} ({tagRequestModeMessages[effective.tagRequestMode]()})</option>{/if}
      <option value="sequential">{m.illustration_sequential()}</option>
      <option value="parallel">{m.illustration_parallel()}</option>
    </select>
  </label>
  {#if characterId}<p class="text-sm text-textcolor2">{m.illustration_characterHelp()}</p>{/if}
  {#if isNodeServer && browserSubmodel}<p class="text-sm text-draculared">{m.illustration_appFallback()}</p>{/if}
  {#each booleans as key (key)}
    <label class="flex items-center justify-between gap-2">
      <span>{booleanLabels[key]()}</span>
      <select class="rounded border border-darkborderc bg-darkbg p-1 text-textcolor" value={own[key] === undefined ? "inherit" : String(own[key])}
        onchange={(e) => set(key, e.currentTarget.value === "inherit" ? undefined : e.currentTarget.value === "true")}>
        {#if characterId}<option value="inherit">{m.illustration_inherit()} ({effective[key] ? m.illustration_on() : m.illustration_off()})</option>{/if}
        <option value="true">{m.illustration_on()}</option>
        <option value="false">{m.illustration_off()}</option>
      </select>
    </label>
  {/each}
  <div class="flex items-center justify-between gap-2">
    <span class="flex items-center gap-1.5">
      <span>{m.illustration_displayWidth()}</span>
      <Help text={m.illustration_displayWidthHelp()} name={m.illustration_displayWidth()} />
    </span>
    <span class="flex flex-wrap items-center justify-end gap-2">
      <input class="w-24 accent-textcolor" type="range" min="10" max="100" step="1" aria-label={m.illustration_displayWidth()}
        value={effective.displayWidth} oninput={(e) => set("displayWidth", e.currentTarget.valueAsNumber)} />
      <input class="w-24 rounded border border-darkborderc bg-darkbg p-1" type="number" min="10" max="100" step="1" aria-label={m.illustration_displayWidth()}
        value={own.displayWidth ?? (characterId ? "" : effective.displayWidth)} placeholder={String(effective.displayWidth)}
        onchange={(e) => setDisplayWidth(e.currentTarget)} />
      <span>%</span>
    </span>
  </div>
  <label class="flex items-center justify-between gap-2">
    <span>{m.illustration_recentMessages()}</span>
    <input class="w-24 rounded border border-darkborderc bg-darkbg p-1" type="number" min="0" step="1"
      value={own.recentMessages ?? ""} placeholder={String(effective.recentMessages)}
      oninput={(e) => set("recentMessages", e.currentTarget.value === "" && characterId ? undefined : Math.max(0, Math.floor(Number(e.currentTarget.value))))} />
  </label>
  {#each texts as key (key)}
    <label class="flex flex-col gap-1">
      <span>{textLabels[key]()}</span>
      <textarea class="min-h-20 rounded border border-darkborderc bg-darkbg p-2 text-textcolor" value={own[key] ?? ""}
        oninput={(e) => set(key, e.currentTarget.value)}></textarea>
    </label>
  {/each}
</section>
