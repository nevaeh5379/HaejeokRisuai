<script lang="ts">
	import { getAllContexts, mount, unmount, type Snippet } from "svelte";
	import PortalConsumer from "./PortalConsumer.svelte";

    interface Props {
        target?: HTMLElement;
        children: Snippet;
    }

	const { target: target = document.body, children }:Props = $props();
	
	const context = getAllContexts();

	let instance: ReturnType<typeof mount> | undefined;

	$effect(() => {
		instance = mount(PortalConsumer, { target, props: { children }, context })

		return () =>  {
			if (instance) {
				void unmount(instance);
				instance = undefined;
			}
		}
	});
</script>