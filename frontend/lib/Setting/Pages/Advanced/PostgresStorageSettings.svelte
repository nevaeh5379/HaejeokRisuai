<script lang="ts">
    import { describeBoundaryError } from '@risuai/protocol/boundaries/error.ts'
    import { onMount } from 'svelte'
    import * as m from "src/paraglide/messages";import Button from 'src/lib/UI/GUI/Button.svelte'
    import NumberInput from 'src/lib/UI/GUI/NumberInput.svelte'
    import TextInput from 'src/lib/UI/GUI/TextInput.svelte'
    import { alertConfirm, alertError, alertNormal } from 'src/ts/gui/alert'
    import { forageStorage } from 'src/ts/core/globalApi.svelte'
    import { NodeStorage } from 'src/ts/storage/files/nodeStorage'
    import type { NodePostgresRevision, NodePostgresServerConfig, NodePostgresTokenUsage } from 'src/ts/storage/sql/nodeStorageTypes'

    let config = $state<NodePostgresServerConfig|null>(null)
    let connectionString = $state('')
    let poolMax = $state(10)
    let busy = $state(false)
    let loadError = $state('')
    let revisions = $state<NodePostgresRevision[]>([])
    let tokenUsage = $state<NodePostgresTokenUsage[]>([])

    function getNodeStorage() {
        if(!(forageStorage.realStorage instanceof NodeStorage)){
            throw new Error('Node storage is not available')
        }
        return forageStorage.realStorage
    }

    async function refresh() {
        busy = true
        loadError = ''
        try {
            config = await getNodeStorage().sql.getServerConfig()
            poolMax = config.poolMax
            revisions = config.enabled ? await getNodeStorage().sql.revision.list(20) : []
            tokenUsage = config.enabled ? await getNodeStorage().sql.stats.tokenUsage() : []
        } catch (error) {
            loadError = describeBoundaryError(error)
        } finally {
            busy = false
        }
    }

    async function restoreRevision(revision:NodePostgresRevision) {
        if(busy || !await alertConfirm(m.postgresRestoreConfirm({ revision: revision.id }))){
            return
        }
        busy = true
        try {
            await getNodeStorage().sql.revision.restore(revision.id)
            alertNormal(m.postgresRestoreSuccess())
            setTimeout(() => location.reload(), 300)
        } catch (error) {
            await alertError(error)
            busy = false
        }
    }

    async function applyConfiguration() {
        if(!config || config.managedByEnvironment || busy){
            return
        }
        if(!await alertConfirm(m.postgresApplyConfirm())){
            return
        }

        busy = true
        try {
            const storage = getNodeStorage()
            await storage.sql.applyDatabaseConfig('postgres', {
                connectionString: connectionString.trim(),
                poolMax,
            }, false)
            alertNormal(m.postgresApplySuccess())
            setTimeout(() => location.reload(), 300)
        } catch (error) {
            await alertError(error)
            busy = false
        }
    }

    onMount(refresh)
</script>

<section class="mt-5 rounded-lg border border-darkborderc bg-darkbg/40 p-4 text-textcolor">
    <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
            <h3 class="text-base font-semibold">{m.postgresStorage()}</h3>
            <p class="mt-1 text-sm text-textcolor2">{m.postgresStorageDescription()}</p>
        </div>
        {#if config}
            <span class="rounded-full px-2 py-1 text-xs {config.enabled ? 'bg-selected text-textcolor' : 'bg-darkbutton text-textcolor2'}">
                {config.enabled ? m.postgresStatusEnabled() : m.postgresStatusDisabled()}
            </span>
        {/if}
    </div>

    {#if loadError}
        <p class="mt-3 rounded-md border border-draculared/50 bg-draculared/10 p-2 text-sm text-draculared">{loadError}</p>
    {:else if !config}
        <p class="mt-3 text-sm text-textcolor2">{m.postgresStatusLoading()}</p>
    {:else}
        {#if config.managedByEnvironment}
            <p class="mt-3 rounded-md border border-borderc bg-bgcolor/40 p-2 text-sm text-textcolor2">
                {m.postgresEnvironmentManaged()}
            </p>
        {/if}

        <label class="mt-4 block text-sm text-textcolor2" for="postgres-connection-string">
            {m.postgresConnectionString()}
        </label>
        <TextInput
            id="postgres-connection-string"
            bind:value={connectionString}
            fullwidth={true}
            disabled={config.managedByEnvironment}
            placeholder={config.connectionDisplay || 'postgresql://user:password@host:5432/database'}
            className="mt-1"
        />
        <p class="mt-1 text-xs text-textcolor2">{m.postgresConnectionSecurity()}</p>

        <label class="mt-4 block text-sm text-textcolor2" for="postgres-pool-size">
            {m.postgresPoolSize()}
        </label>
        <NumberInput
            id="postgres-pool-size"
            bind:value={poolMax}
            min={1}
            max={100}
            fullwidth={true}
            disabled={config.managedByEnvironment}
            className="mt-1"
        />

        {#if config.enabled}
            <p class="mt-3 text-xs text-textcolor2">
                {m.postgresRevision()}: {config.revision ?? 0} · {config.initialized ? m.postgresInitialized() : m.postgresWaitingMigration()}
            </p>
        {/if}

        {#if !config.managedByEnvironment}
            <Button className="mt-4" disabled={busy} onclick={applyConfiguration}>
                {busy ? m.postgresApplying() : m.postgresApply()}
            </Button>
        {/if}

        {#if config.enabled}
            <div class="mt-5 border-t border-darkborderc pt-4">
                <h4 class="text-sm font-semibold">{m.postgresTokenUsage()}</h4>
                <p class="mt-1 text-xs text-textcolor2">{m.postgresTokenUsageDescription()}</p>
                {#if tokenUsage.length === 0}
                    <p class="mt-3 text-sm text-textcolor2">{m.postgresTokenUsageEmpty()}</p>
                {:else}
                    <div class="mt-3 max-h-72 space-y-2 overflow-y-auto">
                        {#each tokenUsage as usage, tokenIndex (tokenIndex)}
                            <div class="flex items-center justify-between gap-3 rounded-md border border-darkborderc bg-bgcolor/30 p-2">
                                <div class="min-w-0 text-xs">
                                    <div class="font-medium text-textcolor">{usage.model}</div>
                                    <div class="mt-0.5 text-textcolor2">
                                        {usage.messageCount} {m.postgresTokenUsageMessages()}
                                    </div>
                                </div>
                                <div class="text-right text-xs text-textcolor2">
                                    <div>{m.postgresTokenUsageInput()}: {usage.totalInputTokens.toLocaleString()}</div>
                                    <div>{m.postgresTokenUsageOutput()}: {usage.totalOutputTokens.toLocaleString()}</div>
                                </div>
                            </div>
                        {/each}
                    </div>
                {/if}
            </div>

            <div class="mt-5 border-t border-darkborderc pt-4">
                <h4 class="text-sm font-semibold">{m.postgresHistory()}</h4>
                <p class="mt-1 text-xs text-textcolor2">{m.postgresHistoryDescription()}</p>
                {#if revisions.length === 0}
                    <p class="mt-3 text-sm text-textcolor2">{m.postgresHistoryEmpty()}</p>
                {:else}
                    <div class="mt-3 max-h-72 space-y-2 overflow-y-auto">
                        {#each revisions as revision (revision.id)}
                            <div class="flex items-center justify-between gap-3 rounded-md border border-darkborderc bg-bgcolor/30 p-2">
                                <div class="min-w-0 text-xs">
                                    <div class="font-medium text-textcolor">
                                        #{revision.id} · {revision.scope} / {revision.action}
                                    </div>
                                    <div class="mt-0.5 text-textcolor2">
                                        {new Date(revision.created_at).toLocaleString()} · {revision.change_count} {m.postgresHistoryChanges()}
                                    </div>
                                </div>
                                <Button disabled={busy || revision.id === revisions[0]?.id} onclick={() => restoreRevision(revision)}>
                                    {m.postgresRestore()}
                                </Button>
                            </div>
                        {/each}
                    </div>
                {/if}
            </div>
        {/if}
    {/if}
</section>
