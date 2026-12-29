import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import type { IllustrationStorageReader } from "@risuai/protocol/src/illustrationStorage.ts";
import { readIllustrationMessage } from "@risuai/protocol/src/illustrationStorage.ts";
import {
  canUpdateIllustration,
  type IllustrationRecord,
} from "@risuai/protocol/src/illustrationRunner.ts";
import type {
  IllustrationMessage,
  IllustrationTarget,
} from "@risuai/protocol/src/illustration.ts";
import { loadChatDataForTarget } from "../coldstorage/coldstorage.svelte";
import { mutateSqlMessage } from "../../storage/sql/sqlCommitCoordinator";
import { sqlMessageData } from "../../storage/sql/sqlCommit";
import { safeStructuredClone } from "../../util/polyfill";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";

export type SqlStorage = Awaited<ReturnType<typeof getSqlStorage>>;
export type IllustrationChat = ChatFields & { message: Message[] };

export interface ResolvedIllustrationTarget {
  char: CharacterFields;
  chat: IllustrationChat;
}

/**
 * Lightweight character illustration settings paired with chat existence check.
 * 채팅 존재 여부 확인과 함께 조회한 경량 캐릭터 삽화 설정.
 */
export interface ResolvedIllustrationChar {
  illustration: CharacterFields["illustration"];
}

/**
 * Single located message along with its chat's active branch identifier.
 * 채팅의 활성 브랜치 식별자와 함께 찾은 단일 메시지.
 */
export interface LocatedTargetMessage {
  message: Message;
  activeBranchId: string | undefined;
}

const TARGET_MESSAGE_PAGE_SIZE = 50;

/**
 * Reads only the character's illustration configuration and verifies the target
 * chat exists without loading any messages.
 * 메시지를 전혀 불러오지 않고 캐릭터의 삽화 설정과 대상 채팅의 존재 여부만 조회함.
 *
 * @param storage - Active SQL storage instance. 활성 SQL 저장소 인스턴스.
 * @param target - Character and chat identifiers. 캐릭터 및 채팅 식별자.
 * @returns Character illustration settings, or null for groups or missing targets. 캐릭터 삽화 설정, 그룹이거나 대상이 없으면 null.
 */
export async function resolveTargetIllustrationSettings(
  storage: SqlStorage,
  target: Pick<IllustrationTarget, "characterId" | "chatId">,
): Promise<ResolvedIllustrationChar | null> {
  const [char, chat] = await Promise.all([
    storage.character
      .read(target.characterId, "illustration")
      .catch(() => null),
    storage.chat.read(target.chatId, "id").catch(() => null),
  ]);
  if (!char || !chat) return null;
  return { illustration: char.illustration };
}

/**
 * Locates a single target message via bounded `message.page` reads instead of
 * hydrating the entire conversation with `message.list`.
 * `message.list`로 전체 대화를 적재하는 대신 제한된 `message.page` 조회로
 * 단일 대상 메시지를 찾음.
 *
 * @param storage - Active SQL storage instance. 활성 SQL 저장소 인스턴스.
 * @param target - Character, chat, and message identifiers. 캐릭터·채팅·메시지 식별자.
 * @returns Located message and active branch ID, or null if absent. 찾은 메시지와 활성 브랜치 ID, 없으면 null.
 */
export async function readTargetMessage(
  storage: SqlStorage,
  target: Pick<IllustrationTarget, "characterId" | "chatId" | "messageId">,
): Promise<LocatedTargetMessage | null> {
  const [char, chat] = await Promise.all([
    storage.character.read(target.characterId, "name").catch(() => null),
    storage.chat.read(target.chatId, "activeBranchId").catch(() => null),
  ]);
  if (!char || !chat) return null;
  let before: number | undefined;
  for (;;) {
    const page = await storage.message.page(
      target.chatId,
      before,
      TARGET_MESSAGE_PAGE_SIZE,
    );
    const found = page.messages.find((entry) => entry.id === target.messageId);
    if (found) {
      return { message: found, activeBranchId: chat.activeBranchId };
    }
    if (!page.hasMore || page.offset <= 0) return null;
    before = page.offset;
  }
}

interface UpdateValidation {
  target: IllustrationTarget;
  latest: ResolvedIllustrationTarget | null;
  resident: Message | undefined;
  storedBranchId: string | undefined;
  originalData: string;
}

export function illustrationReader(
  storage: ISqlStorage,
): IllustrationStorageReader {
  return {
    loadChat: async (chatId) => {
      const chat = await storage.chat
        .read(chatId, "activeBranchId")
        .catch(() => null);
      if (!chat) return null;
      return { activeBranchId: chat.activeBranchId };
    },
    loadChatMessagePage: (chatId, before, limit) =>
      storage.message.page(chatId, before, limit),
  };
}

/**
 * Resolves a stable chat target straight from {@link ISqlStorage}.
 *
 * @param target - Character/chat identifiers of the illustration target.
 * @returns A one-to-one character/chat pair, or null for groups or missing targets.
 */
export async function resolveTarget(
  target: Pick<IllustrationTarget, "characterId" | "chatId">,
): Promise<ResolvedIllustrationTarget | null> {
  const data = await loadChatDataForTarget(
    target.characterId,
    target.chatId,
  );
  if (!data?.characterFields || !data.chatFields) return null;
  if (data.characterFields.type === "group") return null;
  return {
    char: data.characterFields,
    chat: {
      ...data.chatFields,
      message: data.messages,
    },
  };
}

function isUpdateInvalidated(validation: UpdateValidation): boolean {
  const { target, latest, resident, storedBranchId, originalData } =
    validation;
  if (!latest || latest.chat.activeBranchId !== storedBranchId) return true;
  if (!resident) return false;
  const latestMessage = latest.chat.message.find(
    (message) => message.id === target.messageId,
  );
  return !latestMessage || latestMessage.data !== originalData;
}

function buildUpdateOutcome(
  target: IllustrationTarget,
  position: number,
  record: IllustrationRecord,
  originalData: string,
) {
  return {
    commit: {
      baseRevision: 0,
      root: { upserts: [], deletes: [] },
      characters: [],
      chats: [],
      chatManifests: [],
      messages: [
        {
          id: target.messageId,
          chatId: target.chatId,
          position,
          data: sqlMessageData(record.message),
        },
      ],
      messageManifests: [],
    },
    result: { ...record, originalData },
  };
}

/**
 * Normalizes a portable illustration message into a full domain {@link Message}.
 * 플랫폼 공통 삽화 메시지를 완전한 도메인 {@link Message}로 정규화함.
 *
 * @param source - Illustration message record. 삽화 메시지 레코드.
 * @param fallbackId - Identifier used when the record has no legacy chatId. 레코드에 기존 chatId가 없을 때 사용할 식별자.
 * @returns Normalized domain message. 정규화된 도메인 메시지.
 */
function toDomainMessage(
  source: IllustrationMessage,
  fallbackId: string,
): Message {
  const { id, ...rest } = source;
  return {
    id: id ?? fallbackId,
    disabled: false,
    otherUser: false,
    isComment: false,
    ...rest,
  };
}

async function prepareIllustrationUpdate(
  storage: SqlStorage,
  target: IllustrationTarget,
  version: number,
  change: (record: IllustrationRecord) => void,
) {
  const resolved = await resolveTarget(target);
  if (!resolved) return null;
  const stored = await readIllustrationMessage(
    illustrationReader(storage),
    target,
  );
  if (!stored || stored.branchId !== resolved.chat.activeBranchId) {
    return null;
  }
  const resident = resolved.chat.message.find(
    (message) => message.id === target.messageId,
  );
  const message: Message = safeStructuredClone(
    resident ?? toDomainMessage(stored.message, target.messageId),
  );
  const item = message.illustrations?.find(
    (illustration) => illustration.id === target.illustrationId,
  );
  if (!item) return null;
  const record: IllustrationRecord = {
    message,
    item,
    branchId: stored.branchId,
  };
  if (!canUpdateIllustration(record, version)) return null;
  const originalData = message.data;
  change(record);
  item.progress = (item.progress ?? 0) + 1;
  // A user may have edited or deleted the resident message while SQL was loading.
  const latest = await resolveTarget(target);
  if (
    isUpdateInvalidated({
      target,
      latest,
      resident,
      storedBranchId: stored.branchId,
      originalData,
    })
  ) {
    return null;
  }
  return buildUpdateOutcome(target, stored.position, record, originalData);
}

async function mirrorUpdatedResident(
  target: IllustrationTarget,
  version: number,
  result: IllustrationRecord & { originalData: string },
): Promise<void> {
  const resident = (await resolveTarget(target))?.chat.message.find(
    (message) => message.id === target.messageId,
  );
  if (!resident) return;
  const residentItem = resident.illustrations?.find(
    (illustration) => illustration.id === target.illustrationId,
  );
  if (
    resident.data !== result.originalData ||
    residentItem?.version !== version
  ) {
    return;
  }
  resident.data = result.message.data;
  resident.illustrations = result.message.illustrations;
}

/**
 * Persists a slot transition against fresh SQL data and mirrors it to a matching resident message.
 *
 * 한국어: 최신 SQL 데이터를 검증해 삽화 상태 변경을 저장하고 일치하는 적재 메시지에도 반영하는 함수.
 *
 * @param target - Stable slot identifiers. / 안정적인 삽화 대상 ID.
 * @param version - Expected job version. / 일치해야 하는 작업 버전.
 * @param change - Mutation applied to a validated record. / 검증한 정보에 적용할 변경 함수.
 * @returns Updated record, or null for an edited, deleted or switched target. / 갱신 정보 또는 편집·삭제·분기 전환 시 null.
 * @remarks
 * Rechecks resident edits after asynchronous reads and rebuilds changes on SQL revision conflicts.
 * 한국어: 비동기 조회 후 메모리상의 편집을 다시 확인하고 SQL 리비전 충돌 시 변경을 새로 준비.
 */
export async function update(
  target: IllustrationTarget,
  version: number,
  change: (record: IllustrationRecord) => void,
) {
  const storage = await getSqlStorage();
  const result = await mutateSqlMessage(storage, () =>
    prepareIllustrationUpdate(storage, target, version, change),
  );
  if (result) await mirrorUpdatedResident(target, version, result);
  return result;
}
