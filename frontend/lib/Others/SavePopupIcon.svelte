<script lang="ts">
  import { CheckIcon, OctagonAlert, SaveIcon } from "@lucide/svelte";
  import { alertMd } from "src/ts/gui/alert";
  import { AccountWarning, appShellReady, saving } from "src/ts/core/stores.svelte";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";

  const settingsKeys = ["showSavingIcon"] as const;
  const settingsDefaults = { showSavingIcon: false };
  const settingsQuery = createSqlQuery({
    query: async () => {
      trackSettingKeys(settingsKeys);
      if (!$appShellReady) return null;
      const sql = await getSqlStorage();
      return sql.setting.getMany(settingsKeys);
    },
  });
  const settings = $derived({
    ...settingsDefaults,
    ...(settingsQuery.data ?? {}),
  });
  const showSavingIcon = $derived(settings.showSavingIcon);

  let savedVisible = $state(false);
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSeenCompletedSeq = saving.completedSeq;
  let lastSeenFailedSeq = saving.failedSeq;

  $effect(() => {
    const isSaving = saving.state;
    const completedSeq = saving.completedSeq;
    const failedSeq = saving.failedSeq;
    const shouldShow = showSavingIcon;

    if (isSaving) {
      if (hideTimer) {
        clearTimeout(hideTimer);
        hideTimer = null;
      }
      savedVisible = false;
      return;
    }

    const hadFailure = failedSeq !== lastSeenFailedSeq;
    const hadCompletion = completedSeq !== lastSeenCompletedSeq;
    lastSeenFailedSeq = failedSeq;
    lastSeenCompletedSeq = completedSeq;

    if (!shouldShow || hadFailure) {
      if (hideTimer) {
        clearTimeout(hideTimer);
        hideTimer = null;
      }
      savedVisible = false;
    } else if (hadCompletion) {
      savedVisible = true;
      if (hideTimer) clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        savedVisible = false;
        hideTimer = null;
      }, 2500);
    }

    return () => {
      if (hideTimer) {
        clearTimeout(hideTimer);
        hideTimer = null;
      }
    };
  });
</script>

{#if showSavingIcon && (saving.state || savedVisible)}
  <div
    data-save-indicator={saving.state ? "saving" : "saved"}
    class="absolute top-3 right-3 z-[970] text-white p-2 rounded-sm pointer-events-none opacity-15 transition-all duration-300 {saving.state
      ? 'bg-linear-to-br from-blue-500 to-purple-800 saving-animation'
      : 'bg-linear-to-br from-emerald-500 to-teal-700'}"
  >
    {#if saving.state}
      <SaveIcon size={24} />
    {:else}
      <CheckIcon size={24} />
    {/if}
  </div>
{:else if $AccountWarning}
  <button
    class="absolute top-3 right-3 z-[970] text-white bg-red-800 hover:bg-red-600 p-2 rounded-sm"
    onclick={() => {
      alertMd($AccountWarning);
      $AccountWarning = "";
    }}
  >
    <OctagonAlert size={24} />
  </button>
{/if}

