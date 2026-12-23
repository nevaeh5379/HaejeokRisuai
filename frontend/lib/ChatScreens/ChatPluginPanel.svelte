<script lang="ts">
  import { htmlContentAction } from "./defaultChatScreenHelpers";

  interface Props {
    html: string;
    className?: string;
    panelId: string;
  }

  let { html, className = "", panelId }: Props = $props();
</script>

<section
  use:htmlContentAction={html}
  class={`rounded-md border border-darkborderc bg-darkbg/80 p-3 text-textcolor ${className}`}
  data-plugin-chat-panel={panelId}
></section>
