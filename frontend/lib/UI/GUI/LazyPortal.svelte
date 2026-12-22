<script lang="ts">
	import { getAllContexts, mount, onMount, unmount, type Snippet } from "svelte";
	import PortalConsumer from "./PortalConsumer.svelte";
    
interface Props {
        target?: HTMLElement;
        children: Snippet;
        root?: HTMLElement
    }

	const { target: target = document.body, children, root }:Props = $props();
	const context = getAllContexts();

	let instance: ReturnType<typeof mount> | null = null;
    let seen = $state(false)

    onMount(() => {

    
        const observer = new IntersectionObserver((v) => {
            if(v[0].intersectionRatio > 0.5){
                seen = true
                observer.disconnect()
            }
            
        }, {
            threshold: 0.5,
            root: root,
        })

        observer.observe(target)
        
        return () => {
            if(!seen){
                observer.disconnect()
            }
        }
    })

	$effect(() => {
        if(seen){
            try {
            instance = mount(PortalConsumer, { target, props: { children }, context })                
            } catch {
                // Portal mounting is best-effort; ignore mount failures.
                // 포털 마운트는 최선 노력 방식이므로 마운트 실패를 무시합니다.
            }
        }

		return () =>  {
            if(instance){
                void unmount(instance);
            }
		}
	});
</script>