<script lang="ts">
    import { onMount } from 'svelte';
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { longpress } from 'src/ts/gui/longtouch';

    const settingsKeys = ["zoomsize", "lineHeight"] as const;
    const settingsDefaults = { zoomsize: 100, lineHeight: 1.25 };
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

    let textarea = $state<HTMLElement>()
    let previousScrollHeight = 0;
    interface Props {
        value?: string;
        handleLongPress?: (event: MouseEvent) => void;
    }

  let { value = $bindable(''), handleLongPress = () => {} }: Props = $props();

    function resize() {
        if (!textarea) return;
        textarea.style.height = '0px'; // Reset the textarea height
        textarea.style.height = `calc(${textarea.scrollHeight}px + 1rem)`; // Set the new height
    }

    function handleInput() {
        if (!textarea) return;
        if (textarea.scrollHeight !== previousScrollHeight) {
            previousScrollHeight = textarea.scrollHeight;
            resize();
        }
    }

    onMount(() => {
        resize();
    });
</script>
  
<textarea
    bind:this={textarea}
    oninput={handleInput}
    use:longpress={handleLongPress}
    bind:value={value}
    class="rounded-md p-2 text-textcolor bg-transparent resize-none overflow-y-hidden border border-darkborderc w-full message-edit-area"
    style:font-size="{0.875 * (settings.zoomsize / 100)}rem"
    style:line-height="{settings.lineHeight * (settings.zoomsize / 100)}rem"
></textarea>