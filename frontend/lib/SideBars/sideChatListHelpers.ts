import type { ChatFolder } from "@risuai/protocol/domain/database.ts";
import type { ExactChatUpdate } from "@risuai/protocol/domain/chat.ts";
import type { GroupChatUpdate } from "@risuai/protocol/domain/groupChat.ts";
import type { ISqlStorage, SqlChatListItem } from "@risuai/storage-core/sqlStorage";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { z } from "zod";

/**
 * Updates fields on the active group chat.
 * 활성 그룹 채팅의 필드를 갱신합니다.
 *
 * @param patch - Group update patch. 그룹 갱신 패치입니다.
 * @param storage - Optional storage instance. 선택적 저장소 인스턴스입니다.
 */
export async function updateActiveGroup(
  patch: GroupChatUpdate,
  storage?: ISqlStorage,
): Promise<void> {
  const chaId = activeSelection.chaId;
  if (!chaId) return;
  const sql = storage ?? (await getSqlStorage());
  await sql.group.update(chaId, patch);
}

/**
 * Updates fields on the active chat.
 * 활성 채팅의 필드를 갱신합니다.
 *
 * @param patch - Chat update patch. 채팅 갱신 패치입니다.
 * @param storage - Optional storage instance. 선택적 저장소 인스턴스입니다.
 */
export async function updateActiveChat<T extends ExactChatUpdate<T>>(
  patch: T,
  storage?: ISqlStorage,
): Promise<void> {
  const chatId = activeSelection.chatId;
  if (!chatId) return;
  const sql = storage ?? (await getSqlStorage());
  await sql.chat.update(chatId, patch);
}

/**
 * Loads the active persona or the first available persona.
 * 활성 페르소나 또는 첫 번째 사용 가능한 페르소나를 불러옵니다.
 *
 * @param storage - Optional storage instance. 선택적 저장소 인스턴스입니다.
 * @returns Active/first persona, or null when none exists. 활성/첫 페르소나 또는 없으면 null입니다.
 */
export async function loadActivePersona(storage?: ISqlStorage) {
  const sql = storage ?? (await getSqlStorage());
  const active = await sql.persona.active.get();
  if (active) return active.get();
  const first = await sql.persona.list(
    { offset: 0, limit: 1 },
    "name",
    "icon",
    "personaPrompt",
    "note",
    "largePortrait",
  );
  return first.at(0) ?? null;
}

/** Parsed name/id pairs used by debounced sidebar persistence. */
/** 디바운스된 사이드바 저장에 사용되는 이름/ID 쌍입니다. */
export type NameEntry = [string, string];

/** Lightweight character/group metadata needed by the side chat list. */
/** 사이드 채팅 목록에 필요한 경량 캐릭터/그룹 메타데이터입니다. */
export interface SideChatCharacterInfo {
  type: "character" | "group";
  characters?: string[];
  orderByOrder?: boolean;
}

/** One folder assignment change produced while sorting chats. */
/** 채팅 정렬 중 생성되는 폴더 지정 변경 하나입니다. */
export interface FolderAssignmentUpdate {
  id: string;
  folderId: string | null;
}

/** Result of reading the post-drag chat order from the DOM. */
/** 드래그 이후 DOM에서 읽은 채팅 순서 결과입니다. */
export interface SortedChatsResult {
  newChats: SqlChatListItem[];
  folderUpdates: FolderAssignmentUpdate[];
}

const nameEntriesSchema = z.array(z.tuple([z.string(), z.string()]));

/**
 * Parses persisted sidebar name entries from JSON.
 * JSON에서 저장된 사이드바 이름 항목을 파싱합니다.
 *
 * @param json - Serialized name/id pairs. 직렬화된 이름/ID 쌍입니다.
 * @returns Validated name/id pairs. 검증된 이름/ID 쌍입니다.
 */
function parseNameEntries(json: string): NameEntry[] {
  const raw: unknown = JSON.parse(json);
  return nameEntriesSchema.parse(raw);
}

/**
 * Reads whether the active row is a character or a group and, for groups,
 * loads the member fields needed by the side chat list.
 * 활성 행이 캐릭터인지 그룹인지 읽고, 그룹이면 사이드 채팅 목록에 필요한
 * 구성원 필드를 불러옵니다.
 *
 * @param sql - SQL storage instance. SQL 저장소 인스턴스입니다.
 * @param chaId - Character or group id. 캐릭터 또는 그룹 ID입니다.
 * @returns Character/group info, or null when the row cannot be read. 캐릭터/그룹 정보 또는 읽을 수 없으면 null입니다.
 */
export async function readSideChatCharacterInfo(
  sql: ISqlStorage,
  chaId: string,
): Promise<SideChatCharacterInfo | null> {
  try {
    const { type } = await sql.character.read(chaId, "type");
    return { type };
  } catch {
    // Group rows are stored in the separate group domain.
    try {
      const group = await sql.group.read(
        chaId,
        "characters",
        "orderByOrder",
      );
      return {
        type: "group",
        characters: group.characters,
        orderByOrder: group.orderByOrder,
      };
    } catch {
      return null;
    }
  }
}

/**
 * Persists changed chat names from two serialized sidebar snapshots.
 * 직렬화된 두 사이드바 스냅샷에서 변경된 채팅 이름을 저장합니다.
 *
 * @param json - New serialized name/id pairs. 새로 직렬화된 이름/ID 쌍입니다.
 * @param prevJson - Previous serialized name/id pairs. 이전 직렬화된 이름/ID 쌍입니다.
 */
export async function persistChatNameChanges(
  json: string,
  prevJson: string,
): Promise<void> {
  const entries = parseNameEntries(json);
  const prev = parseNameEntries(prevJson);
  const sql = await getSqlStorage();
  for (const [id, name] of entries) {
    const oldEntry = prev.find((entry) => entry[0] === id);
    if (!oldEntry || oldEntry[1] === name) continue;
    await sql.chat.update(id, { name });
  }
}

/**
 * Persists changed folder names from two serialized sidebar snapshots.
 * 직렬화된 두 사이드바 스냅샷에서 변경된 폴더 이름을 저장합니다.
 *
 * @param chaId - Owning character id. 소유 캐릭터 ID입니다.
 * @param json - New serialized name/id pairs. 새로 직렬화된 이름/ID 쌍입니다.
 * @param prevJson - Previous serialized name/id pairs. 이전 직렬화된 이름/ID 쌍입니다.
 */
export async function persistFolderNameChanges(
  chaId: string,
  json: string,
  prevJson: string,
): Promise<void> {
  const entries = parseNameEntries(json);
  const prev = parseNameEntries(prevJson);
  const sql = await getSqlStorage();
  for (const [id, name] of entries) {
    const oldEntry = prev.find((entry) => entry[0] === id);
    if (!oldEntry || oldEntry[1] === name) continue;
    await sql.chat.folder.update(chaId, id, { name });
  }
}

/**
 * Computes minimal `move(id, index)` operations to turn `currentIds` into `targetIds`.
 * `currentIds`를 `targetIds` 순서로 바꾸기 위한 최소 `move(id, index)` 연산을 계산합니다.
 *
 * @param currentIds - Current ordered IDs. 현재 정렬된 ID 목록입니다.
 * @param targetIds - Desired ordered IDs. 목표 정렬 ID 목록입니다.
 * @returns Ordered move operations. 순서대로 적용할 이동 연산 목록입니다.
 */
export function computeMinimalMoves(
  currentIds: readonly string[],
  targetIds: readonly string[],
): Array<{ id: string; position: number }> {
  const sim = [...currentIds];
  const moves: Array<{ id: string; position: number }> = [];
  for (let i = 0; i < targetIds.length; i += 1) {
    const id = targetIds[i];
    const curIdx = sim.indexOf(id);
    if (curIdx === -1 || curIdx === i) continue;
    sim.splice(curIdx, 1);
    sim.splice(i, 0, id);
    moves.push({ id, position: i });
  }
  return moves;
}

/**
 * Parses a numeric data attribute, returning `-1` when absent or invalid.
 * 숫자 데이터 속성을 파싱하며 없거나 유효하지 않으면 `-1`을 반환합니다.
 *
 * @param element - Element carrying the data attribute. 데이터 속성을 가진 요소입니다.
 * @param attribute - Attribute name to read. 읽을 속성 이름입니다.
 * @returns Parsed index or `-1`. 파싱된 인덱스 또는 `-1`입니다.
 */
function readDataIndex(element: Element, attribute: string): number {
  const raw = element.getAttribute(attribute);
  if (raw === null) return -1;
  const parsed = parseInt(raw, 10);
  return Number.isNaN(parsed) ? -1 : parsed;
}

/**
 * Collects chats nested in folder containers in DOM order.
 * 폴더 컨테이너에 중첩된 채팅을 DOM 순서대로 수집합니다.
 *
 * @param context - Shared collection state. 공유 수집 상태입니다.
 * @param folders - Folder elements in DOM order. DOM 순서의 폴더 요소입니다.
 * @returns Chats collected from folders. 폴더에서 수집된 채팅입니다.
 */
function collectFolderChats(
  context: {
    prevChats: readonly SqlChatListItem[];
    chatFolders: readonly ChatFolder[];
    assignFolderId: boolean;
    seenIds: Set<string>;
    folderUpdates: FolderAssignmentUpdate[];
  },
  folders: Iterable<Element>,
): SqlChatListItem[] {
  const collected: SqlChatListItem[] = [];
  for (const folder of folders) {
    const folderIdx = readDataIndex(folder, "data-risu-chat-folder-idx");
    const folderId = context.chatFolders.at(folderIdx)?.id;
    const chatsInFolder = folder.querySelectorAll("[data-risu-chat-idx]");
    chatsInFolder.forEach((chatInFolder) => {
      const chatIdx = readDataIndex(chatInFolder, "data-risu-chat-idx");
      const orig = context.prevChats.at(chatIdx);
      if (!orig || context.seenIds.has(orig.id)) return;
      context.seenIds.add(orig.id);
      const nextFolderId = context.assignFolderId ? folderId : orig.folderId;
      if (
        context.assignFolderId &&
        (orig.folderId ?? null) !== (nextFolderId ?? null)
      ) {
        context.folderUpdates.push({
          id: orig.id,
          folderId: nextFolderId ?? null,
        });
      }
      collected.push({
        ...orig,
        folderId: nextFolderId,
        position: collected.length,
      });
    });
  }
  return collected;
}

/**
 * Collects unfiled chats from the root list in DOM order.
 * 루트 목록에서 폴더 없는 채팅을 DOM 순서대로 수집합니다.
 *
 * @param context - Shared collection state. 공유 수집 상태입니다.
 * @param rootList - Root chat list element. 루트 채팅 목록 요소입니다.
 * @returns Chats collected from the root list. 루트 목록에서 수집된 채팅입니다.
 */
function collectRootChats(
  context: {
    prevChats: readonly SqlChatListItem[];
    assignFolderId: boolean;
    seenIds: Set<string>;
    folderUpdates: FolderAssignmentUpdate[];
  },
  rootList: Element,
): SqlChatListItem[] {
  const collected: SqlChatListItem[] = [];
  const rootChats = rootList.querySelectorAll("[data-risu-chat-idx]");
  rootChats.forEach((chatElement) => {
    const chatIdx = readDataIndex(chatElement, "data-risu-chat-idx");
    const orig = context.prevChats.at(chatIdx);
    if (!orig || context.seenIds.has(orig.id)) return;
    context.seenIds.add(orig.id);
    if (context.assignFolderId && orig.folderId != null) {
      context.folderUpdates.push({ id: orig.id, folderId: null });
    }
    collected.push({
      ...orig,
      folderId: context.assignFolderId ? undefined : orig.folderId,
      position: collected.length,
    });
  });
  return collected;
}

/**
 * Reads post-drag chat order across folders and root without mutating state.
 * 상태를 변경하지 않고 폴더와 루트에 걸친 드래그 이후 채팅 순서를 읽습니다.
 *
 * @param params - DOM ordering and local state inputs. DOM 순서와 로컬 상태 입력입니다.
 * @returns New chat order and folder updates. 새 채팅 순서와 폴더 변경 목록입니다.
 */
export function collectSortedChats(params: {
  prevChats: readonly SqlChatListItem[];
  folders: Iterable<Element>;
  rootList: Element;
  chatFolders: readonly ChatFolder[];
  assignFolderId: boolean;
}): SortedChatsResult {
  const folderUpdates: FolderAssignmentUpdate[] = [];
  const folderContext = {
    prevChats: params.prevChats,
    chatFolders: params.chatFolders,
    assignFolderId: params.assignFolderId,
    seenIds: new Set<string>(),
    folderUpdates,
  };
  const newChats = collectFolderChats(folderContext, params.folders);
  const rootContext = {
    prevChats: params.prevChats,
    assignFolderId: params.assignFolderId,
    seenIds: folderContext.seenIds,
    folderUpdates,
  };
  const rootChats = collectRootChats(rootContext, params.rootList);
  for (const chat of rootChats) {
    newChats.push({ ...chat, position: newChats.length });
  }
  return { newChats, folderUpdates };
}

/**
 * Measures an element's outer height including vertical margins.
 * 세로 여백을 포함한 요소의 바깥 높이를 측정합니다.
 *
 * @param element - Element to measure. 측정할 요소입니다.
 * @returns Offset height plus parsed top and bottom margins. 오프셋 높이와 상하 여백의 합입니다.
 */
export function measureVerticalSize(element: HTMLElement): number {
  const style = window.getComputedStyle(element);
  return (
    element.offsetHeight +
    (parseFloat(style.marginTop) || 0) +
    (parseFloat(style.marginBottom) || 0)
  );
}
