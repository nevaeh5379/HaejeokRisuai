import type { folder } from "@risuai/protocol/domain/database.ts";
import type { SqlCharacterListItem } from "@risuai/storage-core/sqlStorage";
import type { Order } from "../../ts/sidebar/order";
import { alertInput, alertSelect } from "src/ts/gui/alert";
import { selectSingleFile } from "src/ts/util/util";
import { getFileSrc, saveAsset } from "src/ts/core/globalApi.svelte";
import * as m from "src/paraglide/messages";

/** Sidebar entry representing one normal character avatar. */
/** 일반 캐릭터 아바타 하나를 나타내는 사이드바 항목입니다. */
export type SidebarNormalItem = {
  type: "normal";
  img: string;
  index: number;
  id: string;
  name: string;
};

/** Sidebar entry representing a collapsible character folder. */
/** 접을 수 있는 캐릭터 폴더를 나타내는 사이드바 항목입니다. */
export type SidebarFolderItem = {
  type: "folder";
  folder: SidebarNormalItem[];
  id: string;
  name: string;
  color: string;
  img?: string;
};

/** Union of entries rendered by the character sidebar. */
/** 캐릭터 사이드바에 렌더링되는 항목들의 유니온입니다. */
export type SidebarItem = SidebarNormalItem | SidebarFolderItem;

/**
 * Converts one character list row into a sidebar avatar item.
 * 캐릭터 목록 행 하나를 사이드바 아바타 항목으로 변환합니다.
 *
 * @param character - Character list row. 캐릭터 목록 행입니다.
 * @param id - Character id used by drag and selection. 드래그와 선택에 사용되는 캐릭터 ID입니다.
 * @param index - Character index in the list. 목록에서의 캐릭터 인덱스입니다.
 * @returns Normal sidebar item. 일반 사이드바 항목입니다.
 */
function toNormalSidebarItem(
  character: SqlCharacterListItem,
  id: string,
  index: number,
): SidebarNormalItem {
  return {
    img: character.image ?? "",
    index,
    id,
    type: "normal",
    name: character.name,
  };
}

/**
 * Builds the child avatar items for a folder entry.
 * 폴더 항목의 자식 아바타 항목들을 만듭니다.
 *
 * @param folderEntry - Persisted folder entry. 영속 폴더 항목입니다.
 * @param indexById - Character index lookup by id. ID별 캐릭터 인덱스 조회 맵입니다.
 * @param characters - Character list rows. 캐릭터 목록 행입니다.
 * @returns Avatar items belonging to the folder. 폴더에 속한 아바타 항목입니다.
 */
function buildFolderChildren(
  folderEntry: folder,
  indexById: ReadonlyMap<string, number>,
  characters: readonly SqlCharacterListItem[],
): SidebarNormalItem[] {
  const children: SidebarNormalItem[] = [];
  for (const characterId of folderEntry.data) {
    const index = indexById.get(characterId);
    if (index === undefined) continue;
    const character = characters.at(index);
    if (!character) continue;
    children.push(toNormalSidebarItem(character, characterId, index));
  }
  return children;
}

/**
 * Builds all sidebar avatar and folder entries from persisted order.
 * 영속 순서에서 사이드바 아바타와 폴더 항목 전체를 만듭니다.
 *
 * @param characters - Character list rows. 캐릭터 목록 행입니다.
 * @param characterOrder - Persisted character/folder ordering. 영속 캐릭터/폴더 순서입니다.
 * @returns Ordered sidebar items. 정렬된 사이드바 항목입니다.
 */
export function buildSidebarItems(
  characters: readonly SqlCharacterListItem[],
  characterOrder: readonly (string | folder)[],
): SidebarItem[] {
  const indexById = new Map(
    characters.map((item, index): [string, number] => [item.chaId, index]),
  );
  const items: SidebarItem[] = [];
  for (const entry of characterOrder) {
    if (typeof entry === "string") {
      const index = indexById.get(entry);
      if (index === undefined) continue;
      const character = characters.at(index);
      if (character) {
        items.push(toNormalSidebarItem(character, entry, index));
      }
      continue;
    }
    items.push({
      folder: buildFolderChildren(entry, indexById, characters),
      type: "folder",
      id: entry.id,
      name: entry.name,
      color: entry.color,
      img: entry.imgFile,
    });
  }
  return items;
}

/**
 * Maps a folder color name to the sidebar background overlay class.
 * 폴더 색상 이름을 사이드바 배경 오버레이 클래스로 매핑합니다.
 *
 * @param color - Folder color name. 폴더 색상 이름입니다.
 * @returns Tailwind background class. Tailwind 배경 클래스입니다.
 */
export function folderColorClass(color: string | undefined): string {
  switch (color) {
    case "red":
      return "bg-red-700/20";
    case "yellow":
      return "bg-yellow-700/20";
    case "green":
      return "bg-green-700/20";
    case "blue":
      return "bg-blue-700/20";
    case "indigo":
      return "bg-indigo-700/20";
    case "purple":
      return "bg-purple-700/20";
    case "pink":
      return "bg-pink-700/20";
    default:
      return "bg-darkbg/20";
  }
}

/**
 * Context needed to edit one sidebar folder from its context menu.
 * 컨텍스트 메뉴에서 사이드바 폴더 하나를 편집하기 위한 컨텍스트입니다.
 */
export interface SidebarFolderMenuContext {
  folderId: string;
  folderName: string;
  order: Order;
  persist: () => Promise<void>;
}

/**
 * Renames a sidebar folder through a prompt and persists the change.
 * 프롬프트로 사이드바 폴더 이름을 변경하고 저장합니다.
 *
 * @param context - Folder editing context. 폴더 편집 컨텍스트입니다.
 */
async function renameFolder(context: SidebarFolderMenuContext): Promise<void> {
  const value = await alertInput(
    m.changeFolderName(),
    [],
    context.folderName,
  );
  const folderEntry = context.order.findFolder(context.folderId);
  if (!value || !folderEntry) return;
  folderEntry.name = value;
  await context.persist();
}

/**
 * Changes a sidebar folder color and persists the change.
 * 사이드바 폴더 색상을 변경하고 저장합니다.
 *
 * @param context - Folder editing context. 폴더 편집 컨텍스트입니다.
 */
async function changeFolderColor(
  context: SidebarFolderMenuContext,
): Promise<void> {
  const colors = [
    "red",
    "green",
    "blue",
    "yellow",
    "indigo",
    "purple",
    "pink",
    "default",
  ] as const;
  const selection = parseInt(await alertSelect([...colors]), 10);
  const color = colors.at(selection);
  const folderEntry = context.order.findFolder(context.folderId);
  if (!folderEntry || !color) return;
  folderEntry.color = color.toLocaleLowerCase();
  await context.persist();
}

/**
 * Selects and saves a new sidebar folder background image.
 * 사이드바 폴더의 새 배경 이미지를 선택하고 저장합니다.
 *
 * @param context - Folder editing context. 폴더 편집 컨텍스트입니다.
 */
async function changeFolderImage(
  context: SidebarFolderMenuContext,
): Promise<void> {
  const selection = parseInt(
    await alertSelect(["Reset to Default Image", "Select Image File"]),
    10,
  );
  if (selection === 0) {
    const folderEntry = context.order.findFolder(context.folderId);
    if (!folderEntry) return;
    folderEntry.imgFile = undefined;
    folderEntry.img = "";
    await context.persist();
    return;
  }
  if (selection !== 1) return;
  const folderImage = await selectSingleFile(["png", "jpg", "webp"]);
  if (!folderImage) return;
  const folderImageData = await saveAsset(folderImage.data);
  const folderImageSrc = await getFileSrc(folderImageData);
  const folderEntry = context.order.findFolder(context.folderId);
  if (!folderEntry) return;
  folderEntry.imgFile = folderImageData;
  folderEntry.img = folderImageSrc;
  await context.persist();
}

/**
 * Opens the folder context menu and dispatches the selected action.
 * 폴더 컨텍스트 메뉴를 열고 선택한 작업을 실행합니다.
 *
 * @param event - Context menu mouse event. 컨텍스트 메뉴 마우스 이벤트입니다.
 * @param context - Folder editing context. 폴더 편집 컨텍스트입니다.
 */
export async function handleSidebarFolderContextMenu(
  event: MouseEvent,
  context: SidebarFolderMenuContext,
): Promise<void> {
  event.preventDefault();
  const selection = parseInt(
    await alertSelect([
      m.renameFolder(),
      m.changeFolderColor(),
      m.changeFolderImage(),
      m.cancel(),
    ]),
    10,
  );
  if (selection === 0) {
    await renameFolder(context);
  } else if (selection === 1) {
    await changeFolderColor(context);
  } else if (selection === 2) {
    await changeFolderImage(context);
  }
}

/** Drag event whose currentTarget is a sidebar drop-zone div. */
/** currentTarget이 사이드바 드롭 영역 div인 드래그 이벤트입니다. */
export type SidebarDragEvent = DragEvent & {
  currentTarget: EventTarget & HTMLDivElement;
};
