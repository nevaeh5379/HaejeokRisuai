import type { ISqlStorage } from "../../shared/storage/src/sqlStorage.ts";
import type { PluginMetadata, PluginScript } from "../../shared/protocol/domain/pluginTypes.ts";
import type { BranchGraphWrite, StorageEntry } from "../../shared/protocol/domain/storageWrites.ts";
import type { SettingFields } from "../../shared/protocol/domain/setting.ts";
import { settingPatchSchema } from "../../shared/protocol/domain/settingSchema.ts";
import { NO_AUTHOR_NOTE } from "../../shared/protocol/src/authorNotes.ts";
import type { CreateRows } from "./writes/records.ts";
import type { RestoreRecord } from "../../shared/protocol/domain/restoreRecord.ts";
import { StoragePayloadError } from "./storageErrors.ts";

export const RESTORE_APPLY_BATCH_RECORDS = 500;

export interface RestoreBatchPlan {
  settings: Partial<SettingFields>;
  characters: CreateRows<"character">[number][];
  groups: CreateRows<"group">[number][];
  chats: CreateRows<"chat">[number][];
  messages: CreateRows<"message">[number][];
  presets: CreateRows<"preset">[number][];
  modules: CreateRows<"module">[number][];
  notes: CreateRows<"authorNote">[number][];
  allowScriptWrite?: boolean;
  plugins: PluginMetadata[];
  scripts: PluginScript[];
  pluginStorage: StorageEntry[];
  coldStorage: StorageEntry[];
  graph: BranchGraphWrite;
}

/** Adds a setting to the current patch in place. 현재 패치에 설정을 직접 추가한다. */
function setField<K extends keyof SettingFields>(
  patch: Partial<SettingFields>,
  key: K,
  value: SettingFields[K],
): void {
  patch[key] = value;
}

/** Checks the backup header and collects system settings. 백업 헤더를 확인하고 시스템 설정을 수집한다. */
function collectRecord(plan: RestoreBatchPlan, row: RestoreRecord, sourceRevision: number): void {
  switch (row.type) {
    case "meta":
      if (sourceRevision > 0 && row.revision !== sourceRevision) {
        throw new StoragePayloadError(
          `Restore revision ${row.revision} does not match the declared source revision ${sourceRevision}`,
        );
      }
      break;
    case "setting":
      setField(plan.settings, row.key, row.value);
      break;
    case "author-note":
      if (row.data.id !== NO_AUTHOR_NOTE) plan.notes.push(row.data);
      break;
    case "author-note-settings":
      plan.allowScriptWrite = row.allowScriptWrite;
      break;
    case "cold-storage":
      plan.coldStorage.push({ key: row.key, value: row.value });
      break;
    default:
      collectCatalog(plan, row);
  }
}

/** Collects ordered catalog rows and plugin data. 정렬된 카탈로그 행과 플러그인 데이터를 수집한다. */
type CatalogRecord = Exclude<
  RestoreRecord,
  { type: "meta" | "setting" | "author-note" | "author-note-settings" | "cold-storage" }
>;
type ConversationRecord = Extract<
  RestoreRecord,
  { type: "character" | "chat" | "message" | "branch" | "active-branch" }
>;
type GraphRecord = Extract<
  RestoreRecord,
  { type: "branch" | "active-branch" }
>;

function collectCatalog(plan: RestoreBatchPlan, row: CatalogRecord): void {
  switch (row.type) {
    case "preset":
      plan.presets.push({
        ...row.data,
        id: row.id,
        position: row.position,
        name: row.data.name ?? "",
      });
      break;
    case "module":
      plan.modules.push({
        ...row.data,
        id: row.id,
        position: row.position,
        name: row.data.name ?? "",
      });
      break;
    case "plugin":
      plan.plugins.push({ ...row.data, id: row.id, position: row.position });
      plan.scripts.push({ pluginId: row.id, script: row.script });
      break;
    case "plugin-storage":
      plan.pluginStorage.push({ key: row.key, value: row.value });
      break;
    default:
      collectConversation(plan, row);
  }
}

/** Collects conversation records in source order. 원본 순서대로 대화 레코드를 수집한다. */
function collectConversation(plan: RestoreBatchPlan, row: ConversationRecord): void {
  switch (row.type) {
    case "character": {
      const fields = {
        chaId: row.id,
        position: row.position,
        name: row.data.name ?? "",
      };
      if (row.data.type === "group") plan.groups.push({ ...row.data, ...fields });
      else plan.characters.push({ ...row.data, ...fields });
      break;
    }
    case "chat":
      plan.chats.push({
        ...row.data,
        id: row.id,
        characterId: row.characterId,
        position: row.position,
        name: row.data.name ?? "",
      });
      break;
    case "message":
      plan.messages.push(row);
      break;
    default:
      collectGraph(plan, row);
  }
}

/** Returns a non-empty identifier string, or `null` when empty or absent. 비어 있지 않은 식별자 문자열을 반환하며 없거나 빈 문자열이면 `null`을 반환한다. */
function nonEmptyId(value: string | null | undefined): string | null {
  return value && value.length > 0 ? value : null;
}

/** Collects graph metadata for the final link pass. 최종 연결 단계에 사용할 그래프 메타데이터를 수집한다. */
function collectGraph(plan: RestoreBatchPlan, row: GraphRecord): void {
  switch (row.type) {
    case "branch":
      plan.graph.branches.push({
        chatId: row.chatId,
        id: row.data.id,
        reason: row.data.reason,
        parentBranchId: nonEmptyId(row.data.parentBranchId),
        forkMessageId: nonEmptyId(row.data.forkMessageId),
        headMessageId: nonEmptyId(row.data.headMessageId),
        createdAt: row.data.createdAt ?? 0,
      });
      break;
    case "active-branch":
      plan.graph.activeBranches.push({
        chatId: row.chatId,
        branchId: row.branchId,
      });
      break;
  }
}

/** Partitions validated staging rows without copying nested documents. 검증된 스테이징 행을 중첩 문서 복사 없이 분류한다. */
export function planRestoreBatch(
  records: readonly RestoreRecord[],
  sourceRevision: number,
): RestoreBatchPlan {
  const plan: RestoreBatchPlan = {
    settings: {},
    characters: [],
    groups: [],
    chats: [],
    messages: [],
    presets: [],
    modules: [],
    notes: [],
    plugins: [],
    scripts: [],
    pluginStorage: [],
    coldStorage: [],
    graph: { branches: [], activeBranches: [] },
  };
  for (const row of records) {
    collectRecord(plan, row, sourceRevision);
  }
  plan.settings = settingPatchSchema.parse(plan.settings);
  return plan;
}

/** Applies one bounded batch through the public domain APIs. 공개 도메인 API를 통해 제한된 배치 하나를 적용한다. */
export async function writeRestoreBatch(storage: ISqlStorage, plan: RestoreBatchPlan): Promise<void> {
  if (Object.keys(plan.settings).length) await storage.setting.setMany(plan.settings);
  if (plan.presets.length) await storage.preset.createMany(plan.presets);
  if (plan.modules.length) await storage.module.createMany(plan.modules);
  if (plan.plugins.length) await storage.plugin.upsertMany(plan.plugins);
  if (plan.scripts.length) await storage.plugin.script.upsertMany(plan.scripts);
  if (plan.pluginStorage.length) await storage.pluginCustomStorage.setMany(plan.pluginStorage);
  if (plan.notes.length) await storage.authorNote.createMany(plan.notes);
  if (plan.allowScriptWrite !== undefined) await storage.authorNote.scriptWrite.set(plan.allowScriptWrite);
  await writeConversations(storage, plan);
}

/** Writes parents before their dependent conversations. 상위 레코드를 먼저 기록하고 종속 대화를 기록한다. */
async function writeConversations(storage: ISqlStorage, plan: RestoreBatchPlan): Promise<void> {
  if (plan.characters.length) await storage.character.createMany(plan.characters);
  if (plan.groups.length) await storage.group.createMany(plan.groups);
  if (plan.chats.length) await storage.chat.createMany(plan.chats);
  if (plan.messages.length) await storage.message.createMany(plan.messages);
  if (plan.coldStorage.length) await storage.coldStorage.setMany(plan.coldStorage);
}
