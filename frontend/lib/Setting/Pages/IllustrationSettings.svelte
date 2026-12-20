<script lang="ts">
  import { language } from "src/lang";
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
  const settingsDefaults = { illustration: { ...DEFAULT_ILLUSTRATION_SETTINGS } };
  const settingsQuery = createSqlQuery({
    query: async () => {
      trackSettingKeys(settingsKeys);
      const sql = await getSqlStorage();
      return sql.setting.getMany(settingsKeys);
    },
  });
  const settings = $derived({
    ...settingsDefaults,
    ...(settingsQuery.data ?? {}),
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
  const globalIllustration = $derived(settings.illustration);
  const char = $derived(characterId ? charQuery.data ?? undefined : undefined);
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
   * 범용 삽화 설정을 루트 설정 저장소에 저장합니다.
   *
   * @param next - Complete illustration settings to save. 저장할 전체 삽화 설정입니다.
   */
  async function saveGlobalIllustration(next: IllustrationSettings): Promise<void> {
    const sql = await getSqlStorage();
    await sql.setting.set("illustration", next);
  }

  /**
   * Persists illustration overrides on a specific character.
   * 특정 캐릭터의 삽화 변경값을 저장합니다.
   *
   * @param chaId - Character ID to update. 갱신할 캐릭터 ID입니다.
   * @param illustration - Character illustration overrides. 캐릭터 삽화 변경값입니다.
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
   *
   * 한국어: 범용 설정을 갱신하거나 캐릭터 변경값을 삭제해 상속을 복원하는 함수.
   *
   * @param key - Illustration setting being edited. / 편집할 삽화 설정 키.
   * @param value - New value, or undefined to inherit for a character. / 새 값 또는 캐릭터 상속 복원용 undefined.
   */
  function set<K extends keyof IllustrationSettings>(key: K, value: IllustrationSettings[K] | undefined) {
    if (characterId) {
      const current = charQuery.data;
      if (!current) return;
      const next = { ...current, [key]: value } as IllustrationOverrides;
      if (value === undefined) delete next[key];
      void saveCharacterIllustration(characterId, next);
    } else {
      const next = {
        ...DEFAULT_ILLUSTRATION_SETTINGS,
        ...(globalIllustration ?? {}),
        [key]: value,
      } as IllustrationSettings;
      if (value === undefined) delete (next as Partial<IllustrationSettings>)[key];
      void saveGlobalIllustration(next);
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
</script>

<section class="my-4 flex flex-col gap-3 rounded-md border border-darkborderc p-3 text-textcolor">
  <div class="flex items-center gap-1.5">
    <h3 class="font-bold">{language.illustration.title}</h3>
    <Help text={language.illustration.description} name={language.illustration.title} />
  </div>
  <label class="flex items-center justify-between gap-2">
    <span class="flex items-center gap-1.5">
      <span>{language.illustration.generationCount}</span>
      <Help text={language.illustration.generationCountHelp} name={language.illustration.generationCount} />
    </span>
    <select class="rounded border border-darkborderc bg-darkbg p-1 text-textcolor" aria-label={language.illustration.generationCount}
      value={characterId && own.generationCount === undefined ? "inherit" : String(effective.generationCount)}
      onchange={(e) => set("generationCount", e.currentTarget.value === "inherit" ? undefined : Number(e.currentTarget.value))}>
      {#if characterId}<option value="inherit">{language.illustration.inherit} ({effective.generationCount})</option>{/if}
      {#each [1, 2, 3, 4, 5, 6, 7, 8] as count}<option value={String(count)}>{count}</option>{/each}
    </select>
  </label>
  <label class="flex items-center justify-between gap-2">
    <span class="flex items-center gap-1.5">
      <span>{language.illustration.tagRequestMode}</span>
      <Help text={language.illustration.tagRequestModeHelp} name={language.illustration.tagRequestMode} />
    </span>
    <select class="rounded border border-darkborderc bg-darkbg p-1 text-textcolor" aria-label={language.illustration.tagRequestMode}
      value={characterId && own.tagRequestMode === undefined ? "inherit" : effective.tagRequestMode}
      onchange={(e) => set("tagRequestMode", e.currentTarget.value === "inherit" ? undefined : e.currentTarget.value === "parallel" ? "parallel" : "sequential")}>
      {#if characterId}<option value="inherit">{language.illustration.inherit} ({language.illustration[effective.tagRequestMode]})</option>{/if}
      <option value="sequential">{language.illustration.sequential}</option>
      <option value="parallel">{language.illustration.parallel}</option>
    </select>
  </label>
  {#if characterId}<p class="text-sm text-textcolor2">{language.illustration.characterHelp}</p>{/if}
  {#if isNodeServer && browserSubmodel}<p class="text-sm text-draculared">{language.illustration.appFallback}</p>{/if}
  {#each booleans as key}
    <label class="flex items-center justify-between gap-2">
      <span>{language.illustration[key]}</span>
      <select class="rounded border border-darkborderc bg-darkbg p-1 text-textcolor" value={own[key] === undefined ? "inherit" : String(own[key])}
        onchange={(e) => set(key, e.currentTarget.value === "inherit" ? undefined : e.currentTarget.value === "true")}>
        {#if characterId}<option value="inherit">{language.illustration.inherit} ({effective[key] ? language.illustration.on : language.illustration.off})</option>{/if}
        <option value="true">{language.illustration.on}</option>
        <option value="false">{language.illustration.off}</option>
      </select>
    </label>
  {/each}
  <div class="flex items-center justify-between gap-2">
    <span class="flex items-center gap-1.5">
      <span>{language.illustration.displayWidth}</span>
      <Help text={language.illustration.displayWidthHelp} name={language.illustration.displayWidth} />
    </span>
    <span class="flex flex-wrap items-center justify-end gap-2">
      <input class="w-24 accent-textcolor" type="range" min="10" max="100" step="1" aria-label={language.illustration.displayWidth}
        value={effective.displayWidth} oninput={(e) => set("displayWidth", e.currentTarget.valueAsNumber)} />
      <input class="w-24 rounded border border-darkborderc bg-darkbg p-1" type="number" min="10" max="100" step="1" aria-label={language.illustration.displayWidth}
        value={own.displayWidth ?? (characterId ? "" : effective.displayWidth)} placeholder={String(effective.displayWidth)}
        onchange={(e) => setDisplayWidth(e.currentTarget)} />
      <span>%</span>
    </span>
  </div>
  <label class="flex items-center justify-between gap-2">
    <span>{language.illustration.recentMessages}</span>
    <input class="w-24 rounded border border-darkborderc bg-darkbg p-1" type="number" min="0" step="1"
      value={own.recentMessages ?? ""} placeholder={String(effective.recentMessages)}
      oninput={(e) => set("recentMessages", e.currentTarget.value === "" && characterId ? undefined : Math.max(0, Math.floor(Number(e.currentTarget.value))))} />
  </label>
  {#each texts as key}
    <label class="flex flex-col gap-1">
      <span>{language.illustration[key]}</span>
      <textarea class="min-h-20 rounded border border-darkborderc bg-darkbg p-2 text-textcolor" value={own[key] ?? ""}
        oninput={(e) => set(key, e.currentTarget.value)}></textarea>
    </label>
  {/each}
</section>
