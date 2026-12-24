<script lang="ts">
  import * as m from "src/paraglide/messages";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { resolveModuleRequestRules, type ModuleRuleDecision } from "src/ts/process/modules/moduleRequestRules";
  import type { ModuleRequestRule } from "@risuai/protocol/domain/moduleRequestRules.ts";
  import { capturedModuleRequests, moduleRequestCaptureEnabled, recentModuleRuleDecisions, setModuleRequestCapture, clearModuleRequestCapture, type CapturedModuleRequest } from "src/ts/process/modules/moduleRequestCapture";
  import Help from "src/lib/Others/Help.svelte";

  let { currentModule = $bindable() }: { currentModule: RisuModule } = $props();
  const MODULE_CATALOG_KEYS = [
    "name",
    "description",
    "namespace",
    "folderId",
    "hideIcon",
    "icon",
    "mcp",
    "subModel",
    "lowLevelAccess",
    "subModelRequestRules",
  ] as const;
  const moduleQuery = createSqlQuery({
    domains: ["module"],
    query: async () => {
      const sql = await getSqlStorage();
      const total = await sql.module.count();
      if (total === 0) return [];
      const rows = await sql.module.list(
        { offset: 0, limit: total },
        ...MODULE_CATALOG_KEYS,
      );
      return rows
        .filter((row) => !row.mcp)
        .map((row) => ({
          id: row.id,
          name: row.name,
          description: row.description,
          namespace: row.namespace,
          folderId: row.folderId,
          hideIcon: row.hideIcon,
          icon: row.icon,
          mcp: row.mcp,
          subModel: row.subModel,
          lowLevelAccess: row.lowLevelAccess,
          subModelRequestRules: row.subModelRequestRules,
        }));
    },
  });
  const catalog = $derived(moduleQuery.data ?? []);
  let selectedText = $state("");
  let selectedRequestId = $state<number>();
  let selectedRole = $state<ModuleRequestRule["role"]>();
  const fieldClass = "w-full rounded border border-darkborderc bg-darkbg p-2 text-textcolor";
  const buttonClass = "rounded border border-darkborderc bg-darkbutton px-3 py-2 text-textcolor hover:bg-selected transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-40";
  const MATCH_MODE_VALUES = ["any", "all", "all_request"] as const;
  const ROLE_VALUES = ["user", "assistant", "system"] as const;

  function addRule(phrases: string[] = [], sourceModuleId?: string, role?: ModuleRequestRule["role"], matchMode?: ModuleRequestRule["matchMode"]) {
    const safeSourceId = sourceModuleId === currentModule.id ? undefined : sourceModuleId;
    const rule: ModuleRequestRule = { enabled: true, phrases, sourceModuleId: safeSourceId, role };
    if (matchMode) rule.matchMode = matchMode;
    currentModule.subModelRequestRules = [...(currentModule.subModelRequestRules ?? []), rule];
  }

  function updateRule(index: number, update: Partial<ModuleRequestRule>) {
    currentModule.subModelRequestRules = currentModule.subModelRequestRules?.map((rule, i) => i === index ? { ...rule, ...update } : rule);
  }

  function moduleName(id?: string) {
    return catalog.find((module) => module.id === id)?.name ?? id ?? m.moduleRequestRules_anySource();
  }

  function decisionText(decision: ModuleRuleDecision) {
    if (decision.status === "matched") {
      return `${m.moduleRequestRules_matched()}: ${decision.modules.map((module) => module.name).join(", ")}`
    }
    if (decision.status === "conflict") {
      return `${m.moduleRequestRules_conflict()}: ${decision.modules.map((module) => module.name).join(", ")}`
    }
    return m.moduleRequestRules_unmatched()
  }

  function preview(request: CapturedModuleRequest) {
    const modules: Pick<RisuModule, "id" | "name" | "subModelRequestRules">[] =
      catalog.filter((module) => request.activeModuleIds.includes(module.id) && module.id !== currentModule.id);
    if (request.activeModuleIds.includes(currentModule.id)) modules.push(currentModule);
    return resolveModuleRequestRules(modules, request.messages, request.sourceModuleId);
  }

  function rememberSelection(event: Event, requestId: number, role: string) {
    const target = event.currentTarget;
    if (!(target instanceof HTMLTextAreaElement)) return;
    selectedText = target.value.slice(target.selectionStart, target.selectionEnd);
    selectedRequestId = requestId;
    selectedRole = role === "user" || role === "assistant" || role === "system" ? role : undefined;
  }
</script>

<section class="mt-4 flex flex-col gap-3 rounded border border-darkborderc p-3">
  <div class="flex items-center gap-1.5">
    <h3 class="font-bold">{m.moduleRequestRules_title()}</h3>
    <Help text={`${m.moduleRequestRules_description()}\n\n${m.moduleRequestRules_fallbackHelp()}`} name={m.moduleRequestRules_title()} />
  </div>
  {#if !currentModule.subModel}<p class="text-sm text-draculared">{m.moduleRequestRules_noModel()}</p>{/if}
  {#each currentModule.subModelRequestRules ?? [] as rule, index (index)}
    <div class="flex flex-col gap-3 rounded border border-darkborderc p-3">
      <div class="flex items-center justify-between gap-2">
        <label class="flex items-center gap-2"><input type="checkbox" checked={rule.enabled} onchange={(event) => updateRule(index, { enabled: event.currentTarget.checked })} />{m.moduleRequestRules_enabled()} #{index + 1}</label>
        <button type="button" class={buttonClass} onclick={() => { currentModule.subModelRequestRules = currentModule.subModelRequestRules?.filter((_, i) => i !== index); }}>{m.moduleRequestRules_remove()}</button>
      </div>
      <div class="flex flex-col gap-1">
        <div class="flex items-center gap-1.5">
          <label for={`rule-phrases-${index}`}>{m.moduleRequestRules_phrases()}</label>
          <Help text={m.moduleRequestRules_phrasesHelp()} name={m.moduleRequestRules_phrases()} />
        </div>
        <textarea id={`rule-phrases-${index}`} class={fieldClass} rows="3" value={rule.phrases.join("\n")} oninput={(event) => updateRule(index, { phrases: event.currentTarget.value.split(/\r?\n/) })}></textarea>
      </div>
      <label>{m.moduleRequestRules_source()}
        <select class={fieldClass} value={rule.sourceModuleId ?? ""} onchange={(event) => updateRule(index, { sourceModuleId: event.currentTarget.value || undefined })}>
          <option value="">{m.moduleRequestRules_anySource()}</option>
          {#if rule.sourceModuleId && rule.sourceModuleId !== currentModule.id && !catalog.some((module) => module.id === rule.sourceModuleId)}<option value={rule.sourceModuleId}>{m.moduleRequestRules_missingSource()}: {rule.sourceModuleId}</option>{/if}
          {#each catalog.filter((module) => module.id !== currentModule.id) as module (module.id)}<option value={module.id}>{module.name}</option>{/each}
        </select>
      </label>
      <details>
        <summary class="cursor-pointer">{m.moduleRequestRules_advanced()}</summary>
        <div class="mt-2 flex flex-col gap-2">
          <label>{m.moduleRequestRules_matchMode()}
            <select class={fieldClass} value={rule.matchMode ?? "any"} onchange={(event) => {
              const matchMode = MATCH_MODE_VALUES.find((mode) => mode === event.currentTarget.value)
              updateRule(index, { matchMode })
            }}>
              <option value="any">{m.moduleRequestRules_matchModeAny()}</option>
              <option value="all">{m.moduleRequestRules_matchModeAll()}</option>
              <option value="all_request">{m.moduleRequestRules_matchModeAllRequest()}</option>
            </select>
          </label>
          <label>{m.moduleRequestRules_role()}
            <select class={fieldClass} value={rule.role ?? ""} onchange={(event) => {
              const role = ROLE_VALUES.find((value) => value === event.currentTarget.value)
              updateRule(index, { role })
            }}>
              <option value="">{m.moduleRequestRules_anyRole()}</option>
              <option value="user">user</option><option value="assistant">assistant</option><option value="system">system</option>
            </select>
          </label>
          <div class="flex flex-col gap-1">
            <div class="flex items-center gap-1.5">
              <label for={`rule-tail-${index}`}>{m.moduleRequestRules_tail()}</label>
              <Help text={m.moduleRequestRules_tailHelp()} name={m.moduleRequestRules_tail()} />
            </div>
            <input id={`rule-tail-${index}`} class={fieldClass} type="number" min="1" step="1" value={rule.lastMessages ?? ""} oninput={(event) => updateRule(index, { lastMessages: event.currentTarget.value === "" ? undefined : Number(event.currentTarget.value) })} />
          </div>
        </div>
      </details>
    </div>
  {/each}
  <button type="button" class={buttonClass} onclick={() => addRule()}>{m.moduleRequestRules_add()}</button>

  <details>
    <summary class="cursor-pointer">{m.moduleRequestRules_recent()}</summary>
    {#each $recentModuleRuleDecisions as entry, index (index)}
      <div class="mt-2 rounded border border-darkborderc p-2 text-sm">
        <div>{m.moduleRequestRules_source()}: {moduleName(entry.sourceModuleId)}</div>
        <div>{decisionText(entry.decision)}</div>
        <div>→ {entry.selectedModel || m.moduleRequestRules_existing()}</div>
      </div>
    {:else}<p class="mt-2 text-sm text-textcolor2">{m.moduleRequestRules_noRecent()}</p>{/each}
  </details>

  <div class="flex flex-wrap items-center gap-2">
    <button type="button" class={buttonClass} onclick={() => setModuleRequestCapture(!$moduleRequestCaptureEnabled)}>{$moduleRequestCaptureEnabled ? m.moduleRequestRules_stop() : m.moduleRequestRules_capture()}</button>
    <button type="button" class={buttonClass} onclick={() => { clearModuleRequestCapture(); selectedText = ""; }}>{m.moduleRequestRules_clear()}</button>
    <Help text={m.moduleRequestRules_captureHelp()} name={m.moduleRequestRules_capture()} />
  </div>
  {#if $capturedModuleRequests.length}
    <div class="flex items-center gap-1.5">
      <h4 class="font-bold">{m.moduleRequestRules_prompts()}</h4>
      <Help text={m.moduleRequestRules_selectionHelp()} name={m.moduleRequestRules_prompts()} />
    </div>
  {/if}
  {#each $capturedModuleRequests as request (request.id)}
    <details>
      <summary class="cursor-pointer">#{request.id} · {moduleName(request.sourceModuleId)} · {decisionText(request.decision)}</summary>
      <div class="mt-2 flex flex-col gap-2">
        {#if request.truncated}
          <p class="text-sm text-textcolor2">{m.moduleRequestRules_truncated()}</p>
        {:else}
          {@const result = preview(request)}
          <p class="text-sm" aria-live="polite">{m.moduleRequestRules_preview()}: {decisionText(result)} {result.model ? `→ ${result.model}` : ""}</p>
        {/if}
        {#if !request.activeModuleIds.includes(currentModule.id)}<p class="text-sm text-textcolor2">{m.moduleRequestRules_inactive()}</p>{/if}
        {#each request.messages as message, index (index)}
          <label class="text-sm">#{index + 1} · {message.role}
            <textarea class={fieldClass} readonly rows="4" value={message.content} onselect={(event) => rememberSelection(event, request.id, message.role)}></textarea>
          </label>
        {/each}
        <button type="button" class={buttonClass} disabled={selectedRequestId !== request.id || !selectedText.trim()} onclick={() => {
          const lines = selectedText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
          addRule(lines, request.sourceModuleId === currentModule.id ? undefined : request.sourceModuleId, selectedRole);
          selectedText = "";
        }}>{m.moduleRequestRules_fromSelection()}</button>
      </div>
    </details>
  {/each}
</section>
