<script lang="ts">
  import {
    DownloadIcon,
    MenuIcon,
    PencilIcon,
    TrashIcon,
    WandSparklesIcon,
  } from "@lucide/svelte";
  import type { SqlChatListItem } from "@risuai/storage-core/sqlStorage";
  import TextInput from "../UI/GUI/TextInput.svelte";
  import SideChatActionButton from "./SideChatActionButton.svelte";

  interface Props {
    chat: SqlChatListItem;
    chatIdx: number;
    inFolder: boolean;
    editMode: boolean;
    active: boolean;
    onSelect: (index: number) => void;
    onMenu: (chat: SqlChatListItem, index: number) => void;
    onRenameWithAI: (event: MouseEvent, chat: SqlChatListItem) => void;
    onToggleEdit: () => void;
    onExport: (event: MouseEvent, chat: SqlChatListItem) => void;
    onDelete: (event: MouseEvent, chat: SqlChatListItem) => void;
  }

  let {
    chat,
    chatIdx,
    inFolder,
    editMode,
    active,
    onSelect,
    onMenu,
    onRenameWithAI,
    onToggleEdit,
    onExport,
    onDelete,
  }: Props = $props();
</script>

<button
  data-risu-chat-idx={chatIdx}
  onclick={() => {
    if (!editMode) {
      onSelect(chatIdx);
    }
  }}
  class="{inFolder
    ? 'risu-chats '
    : ''}rs-sidechat-item flex items-center text-textcolor border-solid border-0 border-darkborderc p-2 cursor-pointer rounded-md [content-visibility:auto] [contain-intrinsic-size:40px]"
  class:bg-selected={active}
>
  {#if editMode}
    <TextInput
      bind:value={chat.name}
      className="grow min-w-0"
      padding={false}
    />
  {:else}
    <span class="flex items-center min-w-0 gap-1.5">
      <span class="truncate">{chat.name}</span>
    </span>
  {/if}
  <div class="rs-sidechat-actions grow flex justify-end">
    <SideChatActionButton
      onClick={() => {
        onMenu(chat, chatIdx);
      }}
    >
      <MenuIcon size={18} />
    </SideChatActionButton>
    <SideChatActionButton
      onClick={(event: MouseEvent) => {
        onRenameWithAI(event, chat);
      }}
    >
      <WandSparklesIcon size={18} />
    </SideChatActionButton>
    <SideChatActionButton onClick={onToggleEdit}>
      <PencilIcon size={18} />
    </SideChatActionButton>
    <SideChatActionButton
      onClick={(event: MouseEvent) => {
        onExport(event, chat);
      }}
    >
      <DownloadIcon size={18} />
    </SideChatActionButton>
    <SideChatActionButton
      margin={false}
      onClick={(event: MouseEvent) => {
        onDelete(event, chat);
      }}
    >
      <TrashIcon size={18} />
    </SideChatActionButton>
  </div>
</button>
