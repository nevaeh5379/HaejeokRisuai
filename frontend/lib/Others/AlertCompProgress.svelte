<script lang="ts">
  import { CheckIcon } from "@lucide/svelte";
  import { alertStore } from "src/ts/core/stores.svelte";
  import AirisuMascot from "../UI/AirisuMascot.svelte";

  const PROGRESS_STEP_UI_ENABLED: boolean = false;

  const progressPercent = $derived.by(() => {
    const value = Number.parseFloat($alertStore.submsg ?? "0");
    return Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0;
  });
  const progressBars = $derived.by(() =>
    ($alertStore.progressBars ?? []).map((bar) => ({
      label: bar.label,
      progress: Number.isFinite(bar.progress)
        ? Math.min(100, Math.max(0, bar.progress))
        : 0,
      detail: bar.detail,
    })),
  );
  const progressSteps = $derived($alertStore.progressSteps ?? []);
  const progressStepIndex = $derived.by(() => {
    if (progressSteps.length === 0) return -1;
    const current = Number($alertStore.progressStep ?? 0);
    if (!Number.isFinite(current)) return 0;
    return Math.max(0, Math.min(progressSteps.length - 1, Math.floor(current)));
  });
  const progressStepRatio = $derived.by(() => {
    const ratio = Number($alertStore.progressStepRatio ?? 0);
    return Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
  });
  const progressStepTravel = $derived.by(() => {
    if (progressSteps.length <= 1 || progressStepIndex < 0) return 0;
    return Math.max(
      0,
      Math.min(
        1,
        (progressStepIndex + progressStepRatio) / (progressSteps.length - 1),
      ),
    );
  });
</script>

        {#if PROGRESS_STEP_UI_ENABLED && progressSteps.length > 1}
          <div
            class="relative mb-4 w-full min-w-64 pt-22 md:min-w-138"
            aria-label={$alertStore.msg}
          >
            <div
              class="absolute top-0 right-3.5 left-3.5 h-20 sm:right-9 sm:left-9 sm:h-24"
              aria-hidden="true"
            >
              <div
                class="absolute top-0 -translate-x-1/2 transition-[left] duration-300 ease-out"
                style:left={`${progressStepTravel * 100}%`}
              >
                <AirisuMascot
                  variant="progress"
                  decorative
                  className="h-20 w-20 drop-shadow-md sm:h-24 sm:w-24"
                />
              </div>
            </div>

            <div class="flex w-full items-start">
              {#each progressSteps as step, index (index)}
                {#if index > 0}
                  <div
                    class="relative mt-3.5 h-0.5 min-w-2 flex-1 overflow-hidden rounded-full bg-darkborderc sm:mt-4.5"
                    aria-hidden="true"
                  >
                    {#if index <= progressStepIndex}
                      <div class="absolute inset-0 bg-green-500"></div>
                    {:else if index === progressStepIndex + 1}
                      <div
                        class="absolute inset-y-0 left-0 bg-green-500 transition-[width] duration-300 ease-out"
                        style:width={`${progressStepRatio * 100}%`}
                      ></div>
                    {/if}
                  </div>
                {/if}
                <div class="flex w-7 shrink-0 flex-col items-center sm:w-18">
                  <div
                    class="flex h-7 w-7 items-center justify-center rounded-full border-2 text-[10px] font-bold transition-colors duration-300 sm:h-9 sm:w-9 sm:text-xs"
                    class:border-green-500={index <= progressStepIndex}
                    class:bg-green-500={index < progressStepIndex}
                    class:text-white={index < progressStepIndex}
                    class:bg-darkbutton={index >= progressStepIndex}
                    class:border-darkborderc={index > progressStepIndex}
                    class:text-textcolor2={index >= progressStepIndex}
                    class:ring-2={index === progressStepIndex}
                    class:ring-green-500={index === progressStepIndex}
                    class:ring-offset-2={index === progressStepIndex}
                    class:ring-offset-darkbg={index === progressStepIndex}
                    aria-current={index === progressStepIndex
                      ? "step"
                      : undefined}
                    title={step}
                  >
                    {#if index < progressStepIndex}
                      <CheckIcon size={15} strokeWidth={3} />
                    {:else if index === progressStepIndex}
                      <span
                        class="h-2 w-2 rounded-full bg-green-500"
                        aria-hidden="true"
                      ></span>
                    {:else}
                      {index + 1}
                    {/if}
                  </div>
                  <span
                    class="mt-2 hidden max-w-18 text-center text-[10px] leading-tight sm:block"
                    class:font-semibold={index === progressStepIndex}
                    class:text-green-500={index === progressStepIndex}
                    class:text-textcolor2={index !== progressStepIndex}
                  >
                    {step}
                  </span>
                </div>
              {/each}
            </div>
          </div>
        {:else}
          <div
            class="relative h-24 w-full min-w-64 md:min-w-138"
            aria-hidden="true"
          >
            <div
              class="absolute bottom-0 -translate-x-1/2 transition-[left] duration-300 ease-out"
              style:left={`calc(10% + ${progressPercent * 0.8}%)`}
            >
              <AirisuMascot
                variant="progress"
                decorative
                className="h-24 w-24 drop-shadow-md"
              />
            </div>
          </div>
        {/if}

        {#if progressBars.length > 1}
          <div class="flex w-full min-w-64 flex-col gap-3 md:min-w-138">
            {#each progressBars as bar (bar.label)}
              <div
                class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1"
              >
                <span class="truncate text-xs font-medium text-textcolor2">
                  {bar.label}
                </span>
                <span
                  class="flex items-center justify-end gap-2 whitespace-nowrap text-right text-xs tabular-nums text-textcolor2"
                >
                  {#if bar.detail}<span>{bar.detail}</span>{/if}
                  <span>{bar.progress.toFixed(1) + "%"}</span>
                </span>
                <div
                  class="col-span-2 h-2 overflow-hidden rounded-full border border-darkborderc bg-bgcolor"
                  role="progressbar"
                  aria-label={bar.label}
                  aria-valuemin="0"
                  aria-valuemax="100"
                  aria-valuenow={bar.progress}
                >
                  <div
                    class="h-full bg-green-500 transition-[width] duration-300 ease-out"
                    style:width={`${bar.progress}%`}
                  ></div>
                </div>
              </div>
            {/each}
          </div>
        {:else}
          <div class="flex w-full min-w-64 items-center gap-3 md:min-w-138">
            <div
              class="h-2 flex-1 overflow-hidden rounded-full border border-darkborderc bg-bgcolor"
              role="progressbar"
              aria-valuemin="0"
              aria-valuemax="100"
              aria-valuenow={progressPercent}
            >
              <div
                class="h-full bg-green-500 transition-[width] duration-300 ease-out"
                style:width={`${progressPercent}%`}
              ></div>
            </div>
            <span class="w-13 text-right text-sm tabular-nums text-textcolor2">
              {progressPercent.toFixed(1) + "%"}
            </span>
          </div>
        {/if}
        <span
          class="mt-4 max-w-full whitespace-pre-wrap text-center text-sm text-textcolor"
        >
          {$alertStore.msg}
        </span>
