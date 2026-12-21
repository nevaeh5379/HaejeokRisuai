<select
    id={id}
    class={"rs-selectinput risu-select border border-darkborderc focus:border-borderc rounded-md shadow-xs text-textcolor bg-transparent focus:ring-borderc focus:ring-2 focus:outline-hidden transition-colors duration-200 [&>option]:bg-darkbg [&>option]:text-textcolor [&>optgroup]:bg-darkbg [&>optgroup]:text-textcolor" + ((className) ? (' ' + className) : '')}
    class:tauri-linux-select={isTauriLinux}
    class:text-sm={size === 'sm'}
    class:text-md={size === 'md'}
    class:text-lg={size === 'lg'}
    class:text-xl={size === 'xl'}
    class:px-4={size === 'md'}
    class:py-2={size === 'md'}
    class:px-2={size === 'sm'}
    class:py-1={size === 'sm'}
    class:px-6={size === 'lg'}
    class:py-3={size === 'lg'}
    bind:value
    onchange={onchange}
    {disabled}
>
    {@render children?.()}
</select>
<script lang="ts">
    import { isTauriLinux } from "src/ts/core/platform";

    interface Props {
        id?: string;
        value: string | number;
        className?: string;
        size?: 'sm'|'md'|'lg'|'xl';
        children?: import('svelte').Snippet;
        onchange?: (event: Event & {
            currentTarget: EventTarget & HTMLSelectElement;
        }) => void;
        disabled?: boolean;
    }

    let {
        id = undefined,
        value = $bindable(),
        className = "",
        size = 'md',
        children,
        onchange,
        disabled = false
    }: Props = $props();

</script>

<style>
    select.tauri-linux-select {
        appearance: none;
        -webkit-appearance: none;
        background-image:
            linear-gradient(45deg, transparent 50%, currentColor 50%),
            linear-gradient(135deg, currentColor 50%, transparent 50%);
        background-position:
            calc(100% - 1rem - 5px) center,
            calc(100% - 1rem) center;
        background-size: 5px 5px;
        background-repeat: no-repeat;
        padding-right: 2rem;
    }
</style>
