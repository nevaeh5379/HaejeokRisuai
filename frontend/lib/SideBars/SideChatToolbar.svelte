<script lang="ts">
  import {
    BookmarkCheckIcon,
    DownloadIcon,
    FolderPlusIcon,
    HardDriveUploadIcon,
    PencilIcon,
    SplitIcon,
  } from "@lucide/svelte";
  import * as m from "src/paraglide/messages";
  import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
  import { alertStore } from "src/ts/gui/alert";
  import { bookmarkListOpen } from "src/ts/core/stores.svelte";

  interface Props {
    onToggleEdit: () => void;
    onCreateFolder: () => void;
  }

  let { onToggleEdit, onCreateFolder }: Props = $props();
</script>

<div
  class="rs-sidechat-toolbar flex items-center px-1 py-1.5 shrink-0 border-b border-darkborderc/40 gap-2 mb-2"
>
  <button
    class="text-textcolor2 hover:text-green-500 mr-1 cursor-pointer"
    onclick={async () => {
      const { exportAllChats } = await import("src/ts/process/chat/io");
      await exportAllChats();
    }}
  >
    <DownloadIcon size={18} />
  </button>
  <button
    class="text-textcolor2 hover:text-green-500 mr-1 cursor-pointer"
    onclick={async () => {
      const { importChat } = await import("src/ts/process/chat/io");
      await importChat();
    }}
  >
    <HardDriveUploadIcon size={18} />
  </button>
  <button
    class="text-textcolor2 hover:text-green-500 mr-1 cursor-pointer"
    onclick={onToggleEdit}
  >
    <PencilIcon size={18} />
  </button>
  <button
    class="text-textcolor2 hover:text-green-500 mr-1 cursor-pointer"
    title={m.branchGraphTitle()}
    onclick={async () => {
      const targetChatId = activeSelection.chatId;
      if (!targetChatId) return;
      const { preLoadChat } =
        await import("src/ts/process/coldstorage/coldstorage.svelte");
      await preLoadChat({ full: true });
      if (activeSelection.chatId !== targetChatId) return;
      alertStore.set({ type: "branches", msg: targetChatId });
    }}
  >
    <SplitIcon size={18} />
  </button>
  <button
    class="text-textcolor2 hover:text-green-500 mr-1 cursor-pointer"
    onclick={() => {
      $bookmarkListOpen = true;
    }}
  >
    <BookmarkCheckIcon size={18} />
  </button>
  <button
    class="ml-auto text-textcolor2 hover:text-green-500 mr-1 cursor-pointer"
    onclick={onCreateFolder}
  >
    <FolderPlusIcon size={18} />
  </button>
</div>
