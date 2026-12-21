<script lang="ts">

  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import type { PresetUpdate } from "@risuai/protocol/domain/preset.ts";
  import type { PresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
  import Check from "src/lib/UI/GUI/CheckInput.svelte";
  import * as m from "src/paraglide/messages";
  import ModelList from 'src/lib/UI/ModelList.svelte';
  import { BrainIcon, GlobeIcon, SmileIcon, CpuIcon } from "@lucide/svelte";

  const rootKeys = ["doNotChangeSeperateModels"] as const;
  const settingsQuery = createSqlQuery({
    query: async () => {
      trackSettingKeys(rootKeys);
      const sql = await getSqlStorage();
      return sql.setting.getMany(rootKeys);
    },
  });
  const presetQuery = createSqlQuery({
    domains: ["preset"],
    query: async () => {
      const sql = await getSqlStorage();
      const targetId = await resolveActivePresetId(sql);
      if (targetId === null) return null;
      const raw = await sql.preset.read(
        targetId,
        "seperateModelsForAxModels",
        "seperateModels",
      );
      return {
        settings: {
          seperateModelsForAxModels: raw.seperateModelsForAxModels,
          seperateModels: raw.seperateModels,
        },
      };
    },
  });
  const doNotChangeSeperateModels = $derived(
    settingsQuery.data?.doNotChangeSeperateModels ?? false,
  );
  const separateModelsForAxModels = $derived(
    presetQuery.data?.settings.seperateModelsForAxModels ?? false,
  );
  const separateModels = $derived(
    presetQuery.data?.settings.seperateModels ?? {
      memory: "",
      emotion: "",
      translate: "",
      otherAx: "",
    },
  );

  type SqlStorage = Awaited<ReturnType<typeof getSqlStorage>>;

  /**
   * Resolves the active preset ID, falling back to the first preset.
   * 활성 프리셋 ID를 찾고, 없으면 첫 번째 프리셋으로 대체합니다.
   *
   * @param sql - SQL storage handle. SQL 저장소 핸들입니다.
   * @returns Active or first preset ID, or `null` when none exists. 활성 또는 첫 번째 프리셋 ID이며, 없으면 `null`입니다.
   */
  async function resolveActivePresetId(sql: SqlStorage): Promise<string | null> {
    const active = await sql.preset.active.get();
    if (active !== null) return active.id;
    const first = await sql.preset.list({ offset: 0, limit: 1 });
    return first.length > 0 ? first[0].id : null;
  }

  async function updateActivePresetFields(patch: PresetUpdate): Promise<void> {
    const sql = await getSqlStorage();
    const targetId = await resolveActivePresetId(sql);
    if (targetId === null) return;
    await sql.preset.update(targetId, patch);
  }

  /**
   * Updates the active preset's auxiliary model separation toggle.
   * 활성 프리셋의 보조 모델 분리 토글을 갱신합니다.
   *
   * @param enabled - Whether to use separate auxiliary models. 별도 보조 모델 사용 여부입니다.
   */
  async function updateSeperateModelsForAxModels(enabled: boolean): Promise<void> {
    await updateActivePresetFields({ seperateModelsForAxModels: enabled });
  }

  /**
   * Updates one auxiliary model slot on the active preset while preserving others.
   * 다른 슬롯을 유지하며 활성 프리셋의 보조 모델 슬롯 하나를 갱신합니다.
   *
   * @param key - Auxiliary model slot to update. 갱신할 보조 모델 슬롯입니다.
   * @param value - Selected model ID. 선택한 모델 ID입니다.
   */
  async function updateSeparateModel(
    key: keyof PresetSettings["seperateModels"],
    value: string,
  ): Promise<void> {
    const sql = await getSqlStorage();
    const targetId = await resolveActivePresetId(sql);
    const fields = targetId
      ? await sql.preset.read(targetId, "seperateModels")
      : null;
    const current = fields?.seperateModels ?? {
      memory: "",
      emotion: "",
      translate: "",
      otherAx: "",
    };
    await updateActivePresetFields({
      seperateModels: { ...current, [key]: value },
    });
  }

  /**
   * Persists whether preset changes should leave separate auxiliary models intact.
   * 프리셋 변경 시 별도 보조 모델을 유지할지 여부를 저장합니다.
   *
   * @param enabled - Whether to preserve auxiliary model selections. 보조 모델 선택 유지 여부입니다.
   */
  async function updateDoNotChangeSeperateModels(enabled: boolean): Promise<void> {
    const sql = await getSqlStorage();
    await sql.setting.set("doNotChangeSeperateModels", enabled);
  }

  /**
   * Handles the auxiliary-model separation toggle.
   * 보조 모델 분리 토글 변경을 처리합니다.
   *
   * @param checked - Whether separate auxiliary models are enabled. 별도 보조 모델 사용 여부입니다.
   */
  function handleSeparateModelsForAxModelsChange(checked: boolean): void {
    void updateSeperateModelsForAxModels(checked);
  }

  /**
   * Handles the preserve-separate-models toggle.
   * 별도 보조 모델 유지 토글 변경을 처리합니다.
   *
   * @param checked - Whether to preserve auxiliary model selections. 보조 모델 선택 유지 여부입니다.
   */
  function handleDoNotChangeSeperateModelsChange(checked: boolean): void {
    void updateDoNotChangeSeperateModels(checked);
  }

  /**
   * Builds a model-selection handler for one auxiliary model slot.
   * 하나의 보조 모델 슬롯에 대한 모델 선택 핸들러를 만듭니다.
   *
   * @param key - Auxiliary model slot to update. 갱신할 보조 모델 슬롯입니다.
   * @returns Handler persisting the selected model ID. 선택한 모델 ID를 저장하는 핸들러입니다.
   */
  function handleSeparateModelChange(
    key: keyof PresetSettings["seperateModels"],
  ): (value: string) => void {
    return (value: string) => {
      void updateSeparateModel(key, value);
    };
  }
</script>

<div class="mt-4 flex flex-col gap-3">
  <div class="p-4 rounded-xl border border-darkborderc bg-darkbg/40 flex flex-col gap-3">
    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
      <div>
        <h4 class="font-bold text-sm text-textcolor flex items-center gap-2">
          {m.seperateModelsForAxModels() || "Separate Auxiliary Models"}
        </h4>
        <p class="text-xs text-textcolor2 mt-0.5">
          {m.auxModelsSplitCardDesc() || "Assign dedicated AI models for specific features (Memory, Translation, Emotion, Other)."}
        </p>
      </div>
      <div class="shrink-0">
        <Check
          check={separateModelsForAxModels}
          onChange={handleSeparateModelsForAxModelsChange}
          name=""
        />
      </div>
    </div>

    {#if separateModelsForAxModels}
      <div class="pt-2 border-t border-darkborderc/60 flex items-center">
        <Check
          check={doNotChangeSeperateModels}
          onChange={handleDoNotChangeSeperateModelsChange}
          name={m.doNotChangeSeperateModels()}
        />
      </div>

      <div class="grid grid-cols-1 md:grid-cols-2 gap-3 mt-1">
        <!-- Memory Model -->
        <div class="p-3.5 rounded-xl border border-darkborderc bg-bgcolor/80 flex flex-col justify-between">
          <div class="flex items-center gap-2 mb-2">
            <div class="p-1.5 rounded-lg bg-purple-500/15 text-purple-400">
              <BrainIcon size={16} />
            </div>
            <div>
              <span class="font-bold text-sm text-textcolor block">Memory</span>
              <span class="text-[11px] text-textcolor2">HypaMemory / Summaries</span>
            </div>
          </div>
          <ModelList
            value={separateModels.memory}
            onChange={handleSeparateModelChange("memory")}
            blankable
            noMargin
          />
        </div>

        <!-- Translation Model -->
        <div class="p-3.5 rounded-xl border border-darkborderc bg-bgcolor/80 flex flex-col justify-between">
          <div class="flex items-center gap-2 mb-2">
            <div class="p-1.5 rounded-lg bg-sky-500/15 text-sky-400">
              <GlobeIcon size={16} />
            </div>
            <div>
              <span class="font-bold text-sm text-textcolor block">Translations</span>
              <span class="text-[11px] text-textcolor2">Input / Output Auto-translation</span>
            </div>
          </div>
          <ModelList
            value={separateModels.translate}
            onChange={handleSeparateModelChange("translate")}
            blankable
            noMargin
          />
        </div>

        <!-- Emotion Model -->
        <div class="p-3.5 rounded-xl border border-darkborderc bg-bgcolor/80 flex flex-col justify-between">
          <div class="flex items-center gap-2 mb-2">
            <div class="p-1.5 rounded-lg bg-amber-500/15 text-amber-400">
              <SmileIcon size={16} />
            </div>
            <div>
              <span class="font-bold text-sm text-textcolor block">Emotion</span>
              <span class="text-[11px] text-textcolor2">Emotion Expressions & Sprites</span>
            </div>
          </div>
          <ModelList
            value={separateModels.emotion}
            onChange={handleSeparateModelChange("emotion")}
            blankable
            noMargin
          />
        </div>

        <!-- Other Auxiliary Model -->
        <div class="p-3.5 rounded-xl border border-darkborderc bg-bgcolor/80 flex flex-col justify-between">
          <div class="flex items-center gap-2 mb-2">
            <div class="p-1.5 rounded-lg bg-emerald-500/15 text-emerald-400">
              <CpuIcon size={16} />
            </div>
            <div>
              <span class="font-bold text-sm text-textcolor block">Other Auxiliary</span>
              <span class="text-[11px] text-textcolor2">Secondary Tasks & Tools</span>
            </div>
          </div>
          <ModelList
            value={separateModels.otherAx}
            onChange={handleSeparateModelChange("otherAx")}
            blankable
            noMargin
          />
        </div>
      </div>
    {/if}
  </div>
</div>
