<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import * as m from "src/paraglide/messages";
  import { illustrationViewer } from "src/ts/gui/illustrationViewer";
  import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { collectIllustrationImageIds, describeIllustrationError, illustrationImageTags, isIllustrationBusy, type Illustration, type IllustrationAction, type IllustrationTarget, type IllustrationErrorDetails, type IllustrationErrorCode, type IllustrationErrorStage, type IllustrationStatus } from "@risuai/protocol/src/illustration.ts";
  import { toBoundaryError } from "src/ts/boundaries/error";
  let { target, width = 100, hideImages = false, sourceIllustrations, hasSourceMessage = false }: { target: IllustrationTarget; width?: number; hideImages?: boolean; sourceIllustrations?: readonly Illustration[]; hasSourceMessage?: boolean } = $props();
  const settingsKeys = ["useChatIllustrations"] as const;
  const settingsDefaults = { useChatIllustrations: true };
  /**
   * Explicit lookup maps from Paraglide message functions, keyed by illustration stage, error code and status.
   * 삽화 단계, 오류 코드, 상태별 Paraglide 메시지 함수의 명시적 조회 맵.
   */
  const errorStageMessages: Record<IllustrationErrorStage, () => string> = {
    prepare: m.illustration_errorStages_prepare,
    tags: m.illustration_errorStages_tags,
    image: m.illustration_errorStages_image,
    save: m.illustration_errorStages_save,
    status: m.illustration_errorStages_status,
  };
  const errorReasonMessages: Record<IllustrationErrorCode, () => string> = {
    connection: m.illustration_errorReasons_connection,
    timeout: m.illustration_errorReasons_timeout,
    auth: m.illustration_errorReasons_auth,
    rateLimit: m.illustration_errorReasons_rateLimit,
    server: m.illustration_errorReasons_server,
    http: m.illustration_errorReasons_http,
    configuration: m.illustration_errorReasons_configuration,
    contextLimit: m.illustration_errorReasons_contextLimit,
    emptyTags: m.illustration_errorReasons_emptyTags,
    noImage: m.illustration_errorReasons_noImage,
    invalidResponse: m.illustration_errorReasons_invalidResponse,
    unknown: m.illustration_errorReasons_unknown,
  };
  const statusMessages: Record<IllustrationStatus, () => string> = {
    queued: m.illustration_queued,
    tagging: m.illustration_tagging,
    generating: m.illustration_generating,
    complete: m.illustration_complete,
    failed: m.illustration_failed,
    interrupted: m.illustration_interrupted,
  };
  const settingsQuery = createSqlQuery({
    query: async () => {
      trackSettingKeys(settingsKeys);
      const sql = await getSqlStorage();
      return sql.setting.getMany(settingsKeys);
    },
  });
  const appSettings = $derived({
    ...settingsDefaults,
    ...(settingsQuery.data ?? {}),
  });
  const itemQuery = createSqlQuery({
    domains: ["message"],
    query: async () => {
      if (hasSourceMessage) {
        return undefined;
      }
      const chaId = activeSelection.chaId;
      const chatId = activeSelection.chatId;
      const targetCharacterId = target.characterId;
      const targetChatId = target.chatId;
      const messageId = target.messageId;
      const illustrationId = target.illustrationId;
      if (
        !chatId ||
        targetCharacterId !== chaId ||
        targetChatId !== chatId
      ) {
        return undefined;
      }
      const sql = await getSqlStorage();
      const { illustrations } = await sql.message.read(
        messageId,
        "illustrations",
      );
      return illustrations.find((i) => i.id === illustrationId);
    },
  });
  let item = $derived(
    hasSourceMessage
      ? sourceIllustrations?.find((i) => i.id === target.illustrationId)
      : itemQuery.data,
  );
  let working = $state(false);
  let error = $state("");
  let imageError = $state("");
  let busy = $derived(!appSettings.useChatIllustrations || working || (item && isIllustrationBusy(item.status)));
  let images = $derived(item ? collectIllustrationImageIds(item) : []);
  let latestImageId = $derived(item?.imageId);
  let selectedImageId = $derived(latestImageId);
  let imageUrl = $state("");
  let imageWidth = $state<number>();
  let imageHeight = $state<number>();
  let activeImageUrl = "";
  const replaceImageUrl = async (url: string) => {
    const previous = activeImageUrl;
    activeImageUrl = url;
    imageUrl = url;
    // Update the existing image before releasing its previous backing blob.
    await tick();
    if (previous) URL.revokeObjectURL(previous);
  };
  onDestroy(() => {
    if (activeImageUrl) URL.revokeObjectURL(activeImageUrl);
    activeImageUrl = "";
  });
  let imageIndex = $derived(Math.max(0, images.indexOf(selectedImageId ?? item?.imageId ?? "")));
  let displayedImageId = $derived(images[imageIndex]);
  let displayedTags = $derived(item ? illustrationImageTags(item, displayedImageId) : undefined);
  $effect(() => {
    const id = hideImages ? undefined : displayedImageId;
    let cancelled = false;
    const isCancelled = () => cancelled;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    imageError = "";
    // Keep the current image and its dimensions while the next asset is read.
    if (!id) {
      void replaceImageUrl("");
      imageWidth = undefined;
      imageHeight = undefined;
    }
    if (id) {
      const scheduleRetry = (caught: Error, attempt: number) => {
        if (attempt < 3) retryTimer = setTimeout(() => { void load(attempt + 1); }, 250 * 2 ** attempt);
        else imageError = formatError(describeIllustrationError(caught, "save"));
      };
      const load = async (attempt = 0) => {
        try {
          const { getInlayAssetBlob } = await import("src/ts/process/files/inlays");
          if (isCancelled()) return;
          const asset = await getInlayAssetBlob(id);
          if (isCancelled()) return;
          if (!(asset?.data instanceof Blob)) throw new Error("Illustration image is not available yet");
          imageError = "";
          imageWidth = asset.width || undefined;
          imageHeight = asset.height || undefined;
          void replaceImageUrl(URL.createObjectURL(asset.data));
        } catch (caught) {
          if (isCancelled()) return;
          scheduleRetry(toBoundaryError(caught), attempt);
        }
      };
      void load();
    }
    return () => { cancelled = true; if (retryTimer) clearTimeout(retryTimer); };
  });
  function formatError(details: IllustrationErrorDetails) {
    const reason = details.stage === "save" && details.code === "unknown"
      ? m.illustration_saveError() : errorReasonMessages[details.code]();
    return `${errorStageMessages[details.stage]()}: ${reason}${details.status ? ` (HTTP ${details.status})` : ""}${details.providerDiagnostic ? `\n${details.providerDiagnostic}` : ""}`;
  }
  let itemError = $derived(item?.errorDetails ? formatError(item.errorDetails) : item?.error);
  /**
   * Lazily dispatches a user action and prevents duplicate clicks while acceptance is pending.
   * 사용자 조작 모듈을 지연 로딩하고 접수 중 중복 클릭을 막음.
   *
   * @param kind - Retry, same-tag regeneration or tag rewrite. 재시도·같은 태그 재생성·태그 재작성.
   * @remarks
   * Displays a localized error when acceptance fails; image execution continues independently.
   * 접수 실패 시 번역된 오류를 표시하며 그림 실행은 별도 진행 상태로 처리함.
   */
  async function action(kind: IllustrationAction) {
    if (working) return;
    const actionImageId = kind === "regenerate" ? displayedImageId : undefined;
    working = true;
    error = "";
    try {
      const { illustrationAction } = await import("src/ts/process/illustration/illustrationApp");
      await illustrationAction(target, kind, actionImageId);
    } catch (caught) { error = formatError(describeIllustrationError(caught, "prepare")); }
    finally { working = false; }
  }
  onMount(() => {
    let stopped = false;
    let recovering = false;
    /**
     * Reads the disposal flag of the owning onMount callback.
     * 호스트 onMount 콜백의 해제 플래그를 읽음.
     */
    const isStopped = () => stopped;
    /**
     * Polls a visible busy slot for progress or interruption without starting new generation.
     * 보이는 처리 중 삽화의 진행·중단 상태를 조회하며 새 생성 요청은 시작하지 않음.
     *
     * @remarks
     * Checks component disposal before and after lazy loading to avoid updating an unmounted slot.
     * 지연 로딩 전후 해제 여부를 확인해 사라진 화면의 삽화 갱신을 방지함.
     */
    const recover = async () => {
      if (isStopped() || recovering || !item || !isIllustrationBusy(item.status)) return;
      recovering = true;
      try {
        const { recoverIllustration } = await import("src/ts/process/illustration/illustrationApp");
        if (!isStopped()) {
          await recoverIllustration(target);
          if (!isStopped()) error = "";
        }
      } catch (caught) {
        if (!isStopped()) error = formatError(describeIllustrationError(caught, "status"));
      } finally {
        recovering = false;
      }
    };
    void recover();
    const timer = setInterval(() => { void recover(); }, 1000);
    return () => { stopped = true; clearInterval(timer); };
  });
</script>

{#if item}
  {#if displayedImageId && !hideImages}
    <span data-risu-illustration-image={item.id} class="not-prose my-2 flex max-w-full items-center justify-center gap-1" style:width={`${width}%`}>
      {#if images.length > 1}
        <button type="button" aria-label={m.illustration_previousImage()} title={m.illustration_previousImage()} class="shrink-0 rounded bg-darkbutton p-2 text-textcolor disabled:opacity-30" disabled={imageIndex === 0} onclick={(e) => { e.stopPropagation(); selectedImageId = images[imageIndex - 1]; }} onpointerdown={(e) => e.stopPropagation()}>❮</button>
      {/if}
      <span class="flex min-w-0 flex-1 flex-col items-center gap-1">
        {#if imageUrl}
          <button type="button" use:illustrationViewer={imageUrl} aria-label={`${m.illustration_title()}: ${m.fullscreen()}`} title={m.fullscreen()} class="flex max-w-full cursor-zoom-in justify-center rounded focus-visible:outline-2 focus-visible:outline-textcolor">
            <img src={imageUrl} width={imageWidth} height={imageHeight} alt={m.illustration_title()} class="h-auto max-w-full" loading="eager" decoding="async" onerror={() => {
              imageError = formatError(describeIllustrationError(new Error("Illustration image could not be decoded"), "save"));
            }} onload={(event) => {
              if (!(event.currentTarget instanceof HTMLImageElement)) return;
              imageWidth = event.currentTarget.naturalWidth || undefined;
              imageHeight = event.currentTarget.naturalHeight || undefined;
            }} />
          </button>
        {/if}
        {#if images.length > 1}<span class="text-xs text-textcolor2" aria-live="polite">{imageIndex + 1} / {images.length}</span>{/if}
      </span>
      {#if images.length > 1}
        <button type="button" aria-label={m.illustration_nextImage()} title={m.illustration_nextImage()} class="shrink-0 rounded bg-darkbutton p-2 text-textcolor disabled:opacity-30" disabled={imageIndex === images.length - 1} onclick={(e) => { e.stopPropagation(); selectedImageId = images[imageIndex + 1]; }} onpointerdown={(e) => e.stopPropagation()}>❯</button>
      {/if}
    </span>
  {/if}
  <!-- Stop message click-to-edit from consuming illustration controls. -->
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
  <span role="group" aria-label={m.illustration_title()} class="not-prose my-2 flex flex-wrap items-center gap-2 rounded border border-darkborderc bg-darkbg p-2 text-sm text-textcolor"
    onclick={(e) => e.stopPropagation()} onpointerdown={(e) => e.stopPropagation()}>
    {#if item.status !== "complete"}<span aria-live="polite">{statusMessages[item.status]()}</span>{/if}
    {#if item.batch && item.batch.count > 1}<span aria-live="polite">{m.illustration_batchProgress()}: {item.batch.entries.filter((entry) => entry.imageId).length} / {item.batch.count}</span>{/if}
    {#if itemError || error || imageError}<span role="alert" class="text-draculared whitespace-pre-wrap break-words">{error || imageError || itemError}</span>{/if}
    {#if item.status === "failed" || item.status === "interrupted"}
      <button class="rounded bg-darkbutton px-2 py-1 disabled:opacity-50" disabled={busy} onclick={() => action("retry")}>{m.illustration_retry()}</button>
    {/if}
    {#if item.imageId}
      <button class="rounded bg-darkbutton px-2 py-1 disabled:opacity-50" disabled={busy || !displayedTags} onclick={() => action("regenerate")}>{m.illustration_regenerate()}</button>
    {/if}
    <button class="rounded bg-darkbutton px-2 py-1 disabled:opacity-50" disabled={busy} onclick={() => action("rewrite")}>{m.illustration_rewrite()}</button>
    <!-- Preserve the disclosure state when selection changes temporarily lack saved tags. -->
    <details hidden={!displayedTags}><summary>{m.illustration_tags()}</summary><span class="whitespace-pre-wrap">{displayedTags ?? ""}</span></details>
  </span>
{/if}
