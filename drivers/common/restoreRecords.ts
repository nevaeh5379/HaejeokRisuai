"use strict";

import type { RestoreRecord } from "../../shared/storage/src/sqlStorage.ts";
import type { SqlCommit } from "../../shared/protocol/src/sqlCommit.ts";
import type { AuthorNoteRow } from "../../shared/protocol/src/authorNotes.ts";
import type { JsonObject } from "../../shared/protocol/json.ts";
import { StoragePayloadError } from "./storageErrors.ts";

/**
 * Narrows portable `data` to the domain object the driver validator accepts.
 *
 * Portable records carry the legacy document verbatim. The storage validator
 * rejects anything that is not an object, so the guard only has to separate
 * objects from scalars and arrays; the field-level check stays in the driver.
 * 포터블 레코드는 레거시 문서를 그대로 담습니다. 저장소 검증기가 객체가 아닌 값을
 * 거부하므로, 이 가드가 객체와 스칼라·배열만 구분하면 되고 필드 단위 검사는
 * 드라이버에 남습니다.
 *
 * @param value - Raw `data` field of a portable record. 포터블 레코드의 원시 `data` 필드입니다.
 * @returns Whether the value is a plain object. 순수 객체인지 여부입니다.
 */
function isPlainObjectData(
  value: unknown,
): value is JsonObject {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Requires a preset document.
 *
 * @param value - Raw `data` field. 원시 `data` 필드입니다.
 * @returns The document as the commit contract declares it. 커밋 계약이 선언한 문서입니다.
 */
function requirePresetData(value: unknown): object {
  if (!isPlainObjectData(value)) {
    throw new StoragePayloadError("restore preset data must be an object");
  }
  return value;
}

/**
 * Requires an opaque domain object.
 *
 * @param value - Raw `data` field. 원시 `data` 필드입니다.
 * @param label - Record kind used in the error. 오류에 사용할 레코드 종류입니다.
 * @returns The document as the commit contract declares it. 커밋 계약이 선언한 문서입니다.
 */
function requireObjectData(value: unknown, label: string): object {
  if (!isPlainObjectData(value)) {
    throw new StoragePayloadError(`restore ${label} data must be an object`);
  }
  return value;
}

/** Records applied per `commit()` call. `commit()` 한 번에 적용하는 레코드 수입니다. */
export const RESTORE_APPLY_BATCH_RECORDS = 500;

/** Branch graph operations of one batch, applied after its commit. */
export interface RestoreBranchPlan {
  /** Branches to create once their chat exists. 채팅이 존재한 뒤 만들 분기입니다. */
  create: Array<{ chatId: string; data: unknown }>;
  /** Active branch pointers to restore. 복원할 활성 분기 포인터입니다. */
  activate: Array<{ chatId: string; branchId: string }>;
}

/** Planned work of one restore batch. 복원 배치 하나의 계획된 작업입니다. */
export interface RestoreBatchPlan {
  /** Domain upserts handed to `commit()`. `commit()`에 넘길 도메인 upsert입니다. */
  commit: SqlCommit;
  /** Branch operations that need the commit to finish first. 커밋 이후에 실행해야 하는 분기 작업입니다. */
  branches: RestoreBranchPlan;
  /** Archival payloads restored one key at a time. 키 단위로 복원하는 아카이브 페이로드입니다. */
  coldStorage: Array<{ key: string; value: string }>;
  /** Author note restore operation, or null when this batch staged none. 저자 노트 복원 작업이거나, 이 배치에 없으면 null입니다. */
  authorNotes: {
    rows: AuthorNoteRow[];
    allowScriptWrite: boolean;
    clear: boolean;
  } | null;
  /** Author note settings carried forward to later batches. 이후 배치로 이어지는 저자 노트 설정입니다. */
  allowScriptWrite: boolean;
}

/**
 * Plans the writes for one batch of staged records.
 *
 * A portable record already names its own kind and carries its data, so planning
 * is a grouping step, not a decode step: each record type maps onto the matching
 * domain upsert that `commit()` already knows how to write.
 * 스테이징된 레코드 배치 하나의 쓰기를 계획합니다. 포터블 레코드는 이미 자기 종류와
 * 데이터를 담고 있으므로, 계획은 디코딩이 아니라 그룹화입니다. 각 레코드 타입이
 * `commit()`이 이미 쓸 줄 아는 해당 도메인 upsert로 대응됩니다.
 *
 * @param records - Records of this batch, in staging order. 스테이징 순서대로의 이 배치 레코드입니다.
 * @param options - Revision to build on and whether this batch clears the database.
 *   기반으로 삼을 리비전과 이 배치가 데이터베이스를 비울지 여부입니다.
 * @returns The planned commit and the follow-up operations. 계획된 커밋과 후속 작업입니다.
 */
export function planRestoreBatch(
  records: readonly RestoreRecord[],
  options: {
    baseRevision: number;
    clearDatabase: boolean;
    sourceRevision: number;
    authorNotesAlreadyCleared: boolean;
    allowScriptWrite: boolean;
  },
): RestoreBatchPlan {
  const plan: RestoreBatchPlan = {
    commit: {
      baseRevision: options.baseRevision,
      replaceAll: options.clearDatabase,
      action: options.clearDatabase ? "restore" : "restore-batch",
      root: { upserts: [], deletes: [] },
      characters: [],
      chats: [],
      chatManifests: [],
      messages: [],
      messageManifests: [],
    },
    branches: { create: [], activate: [] },
    coldStorage: [],
    authorNotes: null,
    allowScriptWrite: options.allowScriptWrite,
  };

  const authorNoteRows: AuthorNoteRow[] = [];
  let allowScriptWrite = options.allowScriptWrite;
  let authorNoteSettingsSeen = false;

  for (const record of records) {
    switch (record.type) {
      case "meta": {
        if (record.formatVersion !== 1) {
          throw new StoragePayloadError(
            `Unsupported restore format version ${String(record.formatVersion)}`,
          );
        }
        // A queue that starts undeclared (0) takes its revision from this
        // record; once declared, the two must agree.
        // 미선언(0)으로 시작한 큐는 이 레코드에서 리비전을 가져옵니다. 이미
        // 선언되었다면 두 값이 일치해야 합니다.
        if (
          options.sourceRevision > 0 &&
          record.revision !== options.sourceRevision
        ) {
          throw new StoragePayloadError(
            `Restore revision ${record.revision} does not match the declared source revision ${options.sourceRevision}`,
          );
        }
        break;
      }
      case "setting": {
        plan.commit.root.upserts.push({ key: record.key, value: record.value });
        break;
      }
      case "plugin-storage": {
        plan.commit.pluginStorage ??= {
          upserts: [],
          deletes: [],
          clear: options.clearDatabase,
        };
        plan.commit.pluginStorage.upserts.push({
          key: record.key,
          value: record.value,
        });
        break;
      }
      case "preset": {
        plan.commit.presets ??= { upserts: [], deletes: [] };
        plan.commit.presets.upserts.push({
          id: record.id,
          position: record.position,
          data: requirePresetData(record.data),
        });
        break;
      }
      case "module": {
        plan.commit.modules ??= { upserts: [], deletes: [] };
        plan.commit.modules.upserts.push({
          id: record.id,
          position: record.position,
          data: requireObjectData(record.data, "module"),
        });
        break;
      }
      case "plugin": {
        const pluginData = requireObjectData(
          record.data,
          "plugin",
        ) as JsonObject;
        plan.commit.plugins ??= {
          upserts: [],
          deletes: [],
          scripts: [],
          enabled: [],
        };
        plan.commit.plugins.upserts.push({
          id: record.id,
          position: record.position,
          data: pluginData,
        });
        plan.commit.plugins.scripts ??= [];
        plan.commit.plugins.scripts.push({ id: record.id, script: record.script });
        if (typeof pluginData.enabled === "boolean") {
          plan.commit.plugins.enabled ??= [];
          plan.commit.plugins.enabled.push({
            id: record.id,
            enabled: pluginData.enabled,
          });
        }
        break;
      }
      case "character": {
        plan.commit.characters.push({
          id: record.id,
          position: record.position,
          data: record.data,
        });
        break;
      }
      case "chat": {
        plan.commit.chats.push({
          id: record.id,
          characterId: record.characterId,
          position: record.position,
          data: record.data,
        });
        break;
      }
      case "message": {
        plan.commit.messages.push({
          id: record.id,
          chatId: record.chatId,
          position: record.position,
          data: record.data,
        });
        break;
      }
      case "branch": {
        plan.branches.create.push({ chatId: record.chatId, data: record.data });
        break;
      }
      case "active-branch": {
        plan.branches.activate.push({
          chatId: record.chatId,
          branchId: record.branchId,
        });
        break;
      }
      case "author-note-settings": {
        allowScriptWrite = record.allowScriptWrite;
        authorNoteSettingsSeen = true;
        break;
      }
      case "author-note": {
        authorNoteRows.push({
          id: record.data.id,
          name: record.data.name,
          content: record.data.content,
          contentHash: record.data.contentHash,
          updatedAt: record.data.updatedAt,
        });
        break;
      }
      case "cold-storage": {
        plan.coldStorage.push({ key: record.key, value: record.value });
        break;
      }
    }
  }

  // `allowScriptWrite` is declared by its own record, which the caller folds in
  // before planning, so only the flag carried on the plan matters here.
  // `allowScriptWrite`는 별도 레코드가 선언하며 호출자가 계획 전에 반영하므로,
  // 여기서는 계획에 실린 값만 사용합니다.
  plan.allowScriptWrite = allowScriptWrite;

  if (
    authorNoteRows.length > 0 ||
    authorNoteSettingsSeen ||
    (options.clearDatabase && !options.authorNotesAlreadyCleared)
  ) {
    const clear = options.clearDatabase && !options.authorNotesAlreadyCleared;
    plan.authorNotes = {
      rows: authorNoteRows,
      allowScriptWrite,
      clear,
    };
    plan.commit.authorNotes = [
      {
        type: "restore",
        rows: authorNoteRows,
        allowScriptWrite,
        clear,
      },
    ];
  }

  return plan;
}
