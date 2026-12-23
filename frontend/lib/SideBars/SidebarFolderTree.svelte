<script lang="ts">
  import { pendingCharID } from "../../ts/character/stores.svelte";
  import { selectedCharID } from "../../ts/core/stores.svelte";
  import type { DragItem, DropPosition } from "../../ts/sidebar/order";
  import SidebarAvatar from "./SidebarAvatar.svelte";
  import SidebarIndicator from "./SidebarIndicator.svelte";
  import {
    folderColorClass,
    type SidebarDragEvent,
    type SidebarFolderItem,
  } from "./sidebarHelpers";

  interface Props {
    folderItem: SidebarFolderItem;
    iconRounded: boolean;
    sideBarMode: number;
    onAvatarDragStart: (target: DragItem, event: SidebarDragEvent) => void;
    onAvatarDragEnd: () => void;
    onAvatarDragOver: (event: SidebarDragEvent) => void;
    onAvatarDrop: (target: DragItem, event: SidebarDragEvent) => void;
    onDropZoneDragOver: (event: SidebarDragEvent) => void;
    onDropZoneDragLeave: (event: SidebarDragEvent) => void;
    onDropZoneDrop: (target: DropPosition, event: SidebarDragEvent) => void;
    onDragEnter: (event: DragEvent) => void;
    onCharacterChange: (index: number) => void;
    onPreload: () => void;
    getThumbnail: (loc: string) => Promise<string>;
  }

  let {
    folderItem,
    iconRounded,
    sideBarMode,
    onAvatarDragStart,
    onAvatarDragEnd,
    onAvatarDragOver,
    onAvatarDrop,
    onDropZoneDragOver,
    onDropZoneDragLeave,
    onDropZoneDrop,
    onDragEnter,
    onCharacterChange,
    onPreload,
    getThumbnail,
  }: Props = $props();
</script>

{#key folderItem.color}
  <div class="p-1 flex flex-col items-center py-1 mt-1 rounded-lg relative">
    <div
      class="absolute top-0 left-1 border border-selected w-full h-full rounded-lg z-0 {folderColorClass(
        folderItem.color,
      )}"
    ></div>
    <div
      class="h-4 min-h-4 w-14 relative z-10"
      role="listitem"
      ondragover={(event: SidebarDragEvent) => {
        onDropZoneDragOver(event);
      }}
      ondragleave={(event: SidebarDragEvent) => {
        onDropZoneDragLeave(event);
      }}
      ondrop={(event: SidebarDragEvent) => {
        onDropZoneDrop({ folder: folderItem.id }, event);
      }}
      ondragenter={onDragEnter}
    ></div>
    {#each folderItem.folder as char2 (char2.id)}
      <div
        class="group relative flex items-center px-2 z-10"
        role="listitem"
        draggable="true"
        ondragstart={(event: SidebarDragEvent) => {
          onAvatarDragStart(
            { id: char2.id, folder: folderItem.id },
            event,
          );
        }}
        ondragend={onAvatarDragEnd}
        ondragover={(event: SidebarDragEvent) => {
          onAvatarDragOver(event);
        }}
        ondrop={(event: SidebarDragEvent) => {
          onAvatarDrop({ id: char2.id, folder: folderItem.id }, event);
        }}
        ondragenter={onDragEnter}
      >
        <SidebarIndicator
          isActive={($pendingCharID === char2.index ||
            ($pendingCharID < 0 &&
              $selectedCharID === char2.index)) &&
            sideBarMode !== 1}
        />
        <div
          role="button"
          tabindex="0"
          onpointerenter={onPreload}
          onfocus={onPreload}
          onclick={() => {
            onCharacterChange(char2.index);
          }}
          onkeydown={(event) => {
            if (event.key === "Enter") {
              onCharacterChange(char2.index);
            }
          }}
        >
          <SidebarAvatar
            src={char2.img
              ? () => getThumbnail(char2.img)
              : "/none.webp"}
            size="56"
            rounded={iconRounded}
            name={char2.name}
            chaId={char2.id}
          />
        </div>
      </div>
      <div
        class="h-4 min-h-4 w-14 relative z-20"
        role="listitem"
        ondragover={(event: SidebarDragEvent) => {
          onDropZoneDragOver(event);
        }}
        ondragleave={(event: SidebarDragEvent) => {
          onDropZoneDragLeave(event);
        }}
        ondrop={(event: SidebarDragEvent) => {
          onDropZoneDrop(
            { id: char2.id, after: true, folder: folderItem.id },
            event,
          );
        }}
        ondragenter={onDragEnter}
      ></div>
    {/each}
  </div>
{/key}
