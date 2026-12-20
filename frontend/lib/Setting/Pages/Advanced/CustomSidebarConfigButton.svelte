<script lang="ts">
    import Button from "src/lib/UI/GUI/Button.svelte";
    import { customSideBarConfigDialogStore } from "src/ts/core/stores.svelte";
    import * as m from "src/paraglide/messages";

</script>
<Button onclick={() => {
    customSideBarConfigDialogStore.open = true

}}>
    {m.customSidebarConfig()}
</Button>