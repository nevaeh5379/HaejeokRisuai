<script lang="ts" module>
    import { onBoundaryError } from '@risuai/protocol/boundaries/error.ts'
    import type { Component } from 'svelte'
    import { SvelteMap } from 'svelte/reactivity'

    type LazyComponentModule = { default: Component }
    type LazyComponentLoader = () => Promise<LazyComponentModule>

    const moduleCache = new SvelteMap<LazyComponentLoader, Component>()

    export function preloadLazy(loader: LazyComponentLoader) {
        if (moduleCache.has(loader)) return
        loader().then((module) => {
            moduleCache.set(loader, module.default)
        }).catch(onBoundaryError((err) => {
            console.error('Failed to preload component', err)
        }))
    }
</script>

<script lang="ts">
    interface LazyComponentProps {
        preview?: boolean
        onclose?: () => void
        reseter?: () => void
        [key: string]: string | number | boolean | (() => void) | undefined
    }

    interface Props {
        loader: LazyComponentLoader
        props?: LazyComponentProps
    }

    let { loader, props = {} }: Props = $props()
    let cachedComponent = $derived(moduleCache.get(loader) ?? null)
    let Loaded = $state<Component | null>(null)

    $effect(() => {
        let active = true
        if (cachedComponent) {
            Loaded = cachedComponent
            return
        }
        loader().then((module) => {
            moduleCache.set(loader, module.default)
            if (active) Loaded = module.default
        }).catch(onBoundaryError((error) => {
            console.error('Failed to load component', error)
        }))
        return () => { active = false }
    })
</script>

{#if Loaded || cachedComponent}
    {@const CurrentComp = Loaded || cachedComponent}
    <CurrentComp {...props} />
{/if}
