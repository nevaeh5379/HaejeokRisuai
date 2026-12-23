<script lang="ts">
    import DOMPurify from 'dompurify';
    import { safeHtml } from '../Playground/PlaygroundSafeHtml';

    let {
        ico,
        className
    }: {
        ico: {
            iconType:'html'|'img'|'none',
            icon:string
        },
        className?:string
    } = $props()

    
    const iconPurify = (icon:string) => {
        
        return DOMPurify.sanitize(icon, {
            FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed'],
            FORBID_ATTR: ['onerror', 'onclick', 'onload', 'onmouseover', 'style', 'class']
        });
    }

    const isSafeSchema = (url:string) => {
        try {
            const parsedUrl = new URL(url);
            const allowedProtocols = ['http:', 'https:', 'data:', 'blob:'];
            if (allowedProtocols.includes(parsedUrl.protocol)) {
                return url;
            }
            console.warn(`Blocked URL with unsafe protocol: ${parsedUrl.protocol}`);
            return '';
        } catch {
            console.warn(`Invalid URL: ${url}`);
            return '';
        }
    }

</script>

<div class={className || 'w-5 h-5'}>
    {#if ico.iconType === 'html'}
        <div class="contents" use:safeHtml={iconPurify(ico.icon)}></div>
    {:else if ico.iconType === 'img'}
        <img src={isSafeSchema(ico.icon)} alt="icon" />
    {/if}
</div>