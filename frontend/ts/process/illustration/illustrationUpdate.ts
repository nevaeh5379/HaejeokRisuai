import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import type { IllustrationStorageReader } from "@risuai/protocol/src/illustrationStorage.ts";
import { readIllustrationMessage } from "@risuai/protocol/src/illustrationStorage.ts";
import {
  canUpdateIllustration,
  type IllustrationRecord,
} from "@risuai/protocol/src/illustrationRunner.ts";
import type { IllustrationTarget } from "@risuai/protocol/src/illustration.ts";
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
    (message) => message.chatId === target.messageId,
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
    (message) => message.chatId === target.messageId,
  );
  const message: Message = safeStructuredClone(
    resident ?? stored.message,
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
    (message) => message.chatId === target.messageId,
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
