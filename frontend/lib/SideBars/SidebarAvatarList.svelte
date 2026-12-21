<script lang="ts">
  import {
    FolderIcon,
    FolderOpenIcon,
  } from "@lucide/svelte";
  import { pendingCharID } from "../../ts/character/stores.svelte";
  import { selectedCharID } from "../../ts/core/stores.svelte";
  import type { DragItem, DropPosition } from "../../ts/sidebar/order";
  import BaseRoundedButton from "../UI/BaseRoundedButton.svelte";
  import SidebarAvatar from "./SidebarAvatar.svelte";
  import SidebarIndicator from "./SidebarIndicator.svelte";
  import SidebarFolderTree from "./SidebarFolderTree.svelte";
  import type {
    SidebarDragEvent,
    SidebarItem,
  } from "./sidebarHelpers";

  interface Props {
    charImages: SidebarItem[];
    openFolders: string[];
    iconRounded: boolean;
    sideBarMode: number;
    showFolderName: boolean;
    hamburgerButtonBottom: boolean;
    onCharacterChange: (index: number) => void;
    onPreload: () => void;
    onFolderMenu: (event: MouseEvent, item: SidebarItem) => void;
    onToggleFolder: (folderId: string) => void;
    onAddCharacter: () => void;
    onAvatarDragStart: (target: DragItem, event: SidebarDragEvent) => void;
    onAvatarDragEnd: () => void;
    onAvatarDragOver: (event: SidebarDragEvent) => void;
    onAvatarDrop: (target: DragItem, event: SidebarDragEvent) => void;
    onDropZoneDragOver: (event: SidebarDragEvent) => void;
    onDropZoneDragLeave: (event: SidebarDragEvent) => void;
    onDropZoneDrop: (target: DropPosition, event: SidebarDragEvent) => void;
    onDragEnter: (event: DragEvent) => void;
    getThumbnail: (loc: string | undefined) => Promise<string>;
  }

  let {
    charImages,
    openFolders,
    iconRounded,
    sideBarMode,
    showFolderName,
    hamburgerButtonBottom,
    onCharacterChange,
    onPreload,
    onFolderMenu,
    onToggleFolder,
    onAddCharacter,
    onAvatarDragStart,
    onAvatarDragEnd,
    onAvatarDragOver,
    onAvatarDrop,
    onDropZoneDragOver,
    onDropZoneDragLeave,
    onDropZoneDrop,
    onDragEnter,
    getThumbnail,
  }: Props = $props();
</script>

<div
  class="rs-sidebar-scroll scrollbar-none flex grow w-full flex-col items-center overflow-x-hidden overflow-y-auto pr-0"
  class:rs-sidebar-scroll-floating-menu={hamburgerButtonBottom}
>
  <div
    class="h-4 min-h-4 w-14"
    role="listitem"
    ondragover={(event: SidebarDragEvent) => {
      onDropZoneDragOver(event);
    }}
    ondragleave={(event: SidebarDragEvent) => {
      onDropZoneDragLeave(event);
    }}
    ondrop={(event: SidebarDragEvent) => {
      onDropZoneDrop({}, event);
    }}
    ondragenter={onDragEnter}
  ></div>
  {#each charImages as char (char.id)}
    <div
      class="group relative flex items-center px-2 [content-visibility:auto] [contain-intrinsic-size:64px]"
      role="listitem"
      draggable="true"
      ondragstart={(event: SidebarDragEvent) => {
        onAvatarDragStart({ id: char.id }, event);
      }}
      ondragend={onAvatarDragEnd}
      ondragover={(event: SidebarDragEvent) => {
        onAvatarDragOver(event);
      }}
      ondrop={(event: SidebarDragEvent) => {
        onAvatarDrop({ id: char.id }, event);
      }}
      ondragenter={onDragEnter}
    >
      <SidebarIndicator
        isActive={char.type === "normal" &&
          ($pendingCharID === char.index ||
            ($pendingCharID < 0 && $selectedCharID === char.index)) &&
          sideBarMode !== 1}
      />
      <div
        role="button"
        tabindex="0"
        onpointerenter={onPreload}
        onfocus={onPreload}
        onclick={() => {
          if (char.type === "normal") {
            onCharacterChange(char.index);
          }
        }}
        onkeydown={(event) => {
          if (event.key === "Enter") {
            if (char.type === "normal") {
              onCharacterChange(char.index);
            }
          }
        }}
      >
        {#if char.type === "normal"}
          <SidebarAvatar
            src={char.img ? () => getThumbnail(char.img) : "/none.webp"}
            size="56"
            rounded={iconRounded}
            name={char.name}
            chaId={char.id}
          />
        {:else}
          {#key char.color}
            {#key char.name}
              <SidebarAvatar
                src="slot"
                size="56"
                rounded={iconRounded}
                bordered
                name={char.name}
                color={char.color}
                backgroundimg={char.img
                  ? () => getThumbnail(char.img)
                  : ""}
                oncontextmenu={(event: MouseEvent) => {
                  onFolderMenu(event, char);
                }}
                onClick={() => {
                  onToggleFolder(char.id);
                }}
              >
                {#if showFolderName}
                  <div
                    class="h-full w-full flex justify-center items-center"
                  >
                    <span class="hyphens-auto truncate font-bold">
                      {char.name}
                    </span>
                  </div>
                {:else if openFolders.includes(char.id)}
                  <FolderOpenIcon />
                {:else}
                  <FolderIcon />
                {/if}
              </SidebarAvatar>
            {/key}
          {/key}
        {/if}
      </div>
    </div>
    {#if char.type === "folder" && openFolders.includes(char.id)}
      <SidebarFolderTree
        folderItem={char}
        {iconRounded}
        {sideBarMode}
        onAvatarDragStart={onAvatarDragStart}
        onAvatarDragEnd={onAvatarDragEnd}
        onAvatarDragOver={onAvatarDragOver}
        onAvatarDrop={onAvatarDrop}
        onDropZoneDragOver={onDropZoneDragOver}
        onDropZoneDragLeave={onDropZoneDragLeave}
        onDropZoneDrop={onDropZoneDrop}
        onDragEnter={onDragEnter}
        onCharacterChange={onCharacterChange}
        onPreload={onPreload}
        getThumbnail={getThumbnail}
      />
    {/if}
    <div
      class="h-4 min-h-4 w-14"
      role="listitem"
      ondragover={(event: SidebarDragEvent) => {
        onDropZoneDragOver(event);
      }}
      ondragleave={(event: SidebarDragEvent) => {
        onDropZoneDragLeave(event);
      }}
      ondrop={(event: SidebarDragEvent) => {
        onDropZoneDrop({ id: char.id, after: true }, event);
      }}
      ondragenter={onDragEnter}
    ></div>
  {/each}
  <div class="flex flex-col items-center gap-2 px-2">
    <BaseRoundedButton
      data-testid="char-create-button"
      onClick={onAddCharacter}
    >
      <svg viewBox="0 0 24 24" width="1.2em" height="1.2em">
        <path
          fill="none"
          stroke="currentColor"
          stroke-linecap="round"
          stroke-linejoin="round"
          stroke-width="2"
          d="M12 6v6m0 0v6m0-6h6m-6 0H6"
        />
      </svg>
    </BaseRoundedButton>
  </div>
</div>
