import type { MessageFields } from "../../../shared/protocol/domain/message.ts";
import type { IPluginStorage } from "../../../shared/protocol/domain/pluginStorage.ts";
import type { ISqlStorage } from "../../../shared/storage/src/sqlStorageContracts.ts";
import { projectRuntimeFields } from "../../../drivers/common/fieldProjection.ts";
import type { StorageTrpcClient } from "./trpcClient.ts";

/**
 * Returns a fresh default `MessageFields` base for projecting partial reads.
 * 부분 읽기를 투영하기 위한 새 기본 `MessageFields` 객체를 반환함.
 */
function messageFieldsBase(): MessageFields {
  return {
    illustrations: [],
    role: "user",
    data: "",
    saying: "",
    chatId: "",
    time: 0,
    generationInfo: {},
    promptInfo: {},
    name: "",
    otherUser: false,
    disabled: false,
    isComment: false,
  };
}

/**
 * Creates the `table` domain backed by tRPC.
 * tRPC에 기반한 `table` 도메인을 생성함.
 */
export function createTableDomain(
  trpc: StorageTrpcClient,
): ISqlStorage["table"] {
  return {
    list: () => trpc.table.list.query(),
    data: (table, options) => trpc.table.data.query({ table, options }),
  };
}

/**
 * Creates the `stats` domain backed by tRPC.
 * tRPC에 기반한 `stats` 도메인을 생성함.
 */
export function createStatsDomain(
  trpc: StorageTrpcClient,
): ISqlStorage["stats"] {
  return {
    tokenUsage: () => trpc.stats.tokenUsage.query(),
    botChats: () => trpc.stats.botChats.query(),
  };
}

/**
 * Creates the `revision` domain backed by tRPC.
 * tRPC에 기반한 `revision` 도메인을 생성함.
 */
export function createRevisionDomain(
  trpc: StorageTrpcClient,
  noteRevision: (revision: number) => void,
): ISqlStorage["revision"] {
  return {
    list: (limit) => trpc.revision.list.query({ limit }),
    details: (revisionId) => trpc.revision.details.query({ revisionId }),
    diff: (baseId, targetId) => trpc.revision.diff.query({ baseId, targetId }),
    previewRestore: (revisionId) =>
      trpc.revision.previewRestore.query({ revisionId }),
    restore: async (revisionId) => {
      const res = await trpc.revision.restore.mutate({ revisionId });
      noteRevision(res.revision);
      return res;
    },
  };
}

/**
 * Creates the `message` domain backed by tRPC.
 * tRPC에 기반한 `message` 도메인을 생성함.
 */
export function createMessageDomain(
  trpc: StorageTrpcClient,
): ISqlStorage["message"] {
  return {
    createMany: (rows, removals = []) =>
      trpc.message.createMany.mutate({
        rows: [...rows],
        removals: [...removals],
      }),
    create: (chatId, message) =>
      trpc.message.create.mutate({ chatId, message }),
    delete: (id) => trpc.message.delete.mutate({ id }),
    list: (chatId) => trpc.message.list.query({ chatId }),
    read: async <K extends keyof MessageFields>(
      id: string,
      ...keys: [K, ...K[]]
    ) => {
      const row = await trpc.message.read.query({
        id,
        keys: [keys[0], ...keys.slice(1)],
      });
      return projectRuntimeFields(messageFieldsBase(), row, keys);
    },
    readMany: async <K extends keyof MessageFields>(
      ids: readonly string[],
      keys: readonly [K, ...K[]],
    ) => {
      if (ids.length === 0) return [];
      const rows = await trpc.message.readMany.query({
        ids: [...ids],
        keys: [keys[0], ...keys.slice(1)],
      });
      return rows.map((row) =>
        projectRuntimeFields(messageFieldsBase(), row, keys),
      );
    },
    update: (id, patch, expectedRevision) =>
      trpc.message.update.mutate({ id, patch, expectedRevision }),
    page: (chatId, before, limit) =>
      trpc.message.page.query({ chatId, before, limit }),
    search: (query, scope, limit) =>
      trpc.message.search.query({ query, scope, limit }),
  };
}

/**
 * Creates the `branch` domain backed by tRPC.
 * tRPC에 기반한 `branch` 도메인을 생성함.
 */
export function createBranchDomain(
  trpc: StorageTrpcClient,
): ISqlStorage["branch"] {
  return {
    list: (chatId) => trpc.branch.list.query({ chatId }),
    graph: (chatId) => trpc.branch.graph.query({ chatId }),
    graphPage: (chatId, offset, limit) =>
      trpc.branch.graphPage.query({ chatId, offset, limit }),
    messages: (chatId, branchId, options) =>
      trpc.branch.messages.query({ chatId, branchId, options }),
    replaceGraphs: (input) => trpc.branch.replaceGraphs.mutate(input),
    upsertLinks: (links) => trpc.branch.upsertLinks.mutate([...links]),
    create: (input) => trpc.branch.create.mutate(input),
    activate: (chatId, branchId) =>
      trpc.branch.activate.mutate({ chatId, branchId }),
  };
}

/**
 * Creates the `plugin` domain backed by tRPC.
 * tRPC에 기반한 `plugin` 도메인을 생성함.
 */
export function createPluginDomain(trpc: StorageTrpcClient): IPluginStorage {
  return {
    script: {
      load: (pluginId) => trpc.plugin.script.load.query({ pluginId }),
      upsert: (script) => trpc.plugin.script.upsert.mutate(script),
      upsertMany: (scripts) =>
        trpc.plugin.script.upsertMany.mutate({ scripts: [...scripts] }),
    },
    load: (pluginId) => trpc.plugin.load.query({ pluginId }),
    loadAll: (options) => trpc.plugin.loadAll.query({ options }),
    loadAllWithScripts: (options) =>
      trpc.plugin.loadAllWithScripts.query({ options }),
    upsert: (plugin) => trpc.plugin.upsert.mutate(plugin),
    upsertMany: (plugins) =>
      trpc.plugin.upsertMany.mutate({ plugins: [...plugins] }),
    delete: (pluginId) => trpc.plugin.delete.mutate({ pluginId }),
    deleteMany: (pluginIds) =>
      trpc.plugin.deleteMany.mutate({ pluginIds: [...pluginIds] }),
    patchArguments: (id, patch) =>
      trpc.plugin.patchArguments.mutate({ id, patch }),
    setEnabled: (pluginId, enabled) =>
      trpc.plugin.setEnabled.mutate({ pluginId, enabled }),
    reorder: (pluginIds) =>
      trpc.plugin.reorder.mutate({ pluginIds: [...pluginIds] }),
  };
}

/**
 * Creates the `lorebook` domain backed by tRPC.
 * tRPC에 기반한 `lorebook` 도메인을 생성함.
 */
export function createLorebookDomain(
  trpc: StorageTrpcClient,
): ISqlStorage["lorebook"] {
  return {
    count: () => trpc.lorebook.count.query(),
    list: (options) => trpc.lorebook.list.query(options),
    read: (position) => trpc.lorebook.read.query({ position }),
    update: (position, patch) =>
      trpc.lorebook.update.mutate({ position, patch }),
    create: (name) => trpc.lorebook.create.mutate({ name }),
    delete: (position) => trpc.lorebook.delete.mutate({ position }),
    move: (position, to) => trpc.lorebook.move.mutate({ position, to }),
  };
}

/**
 * Creates the `prompt` domain backed by tRPC.
 * tRPC에 기반한 `prompt` 도메인을 생성함.
 */
export function createPromptDomain(
  trpc: StorageTrpcClient,
): ISqlStorage["prompt"] {
  return {
    read: () => trpc.prompt.read.query(),
    update: (patch) => trpc.prompt.update.mutate(patch),
  };
}

/**
 * Creates the `script` domain backed by tRPC.
 * tRPC에 기반한 `script` 도메인을 생성함.
 */
export function createScriptDomain(
  trpc: StorageTrpcClient,
): ISqlStorage["script"] {
  return {
    count: () => trpc.script.count.query(),
    list: (options) => trpc.script.list.query(options),
    read: (position) => trpc.script.read.query({ position }),
    update: (position, patch) => trpc.script.update.mutate({ position, patch }),
    create: (value, position) => trpc.script.create.mutate({ value, position }),
    delete: (position) => trpc.script.delete.mutate({ position }),
    move: (position, to) => trpc.script.move.mutate({ position, to }),
  };
}

/**
 * Creates the `pluginCustomStorage` domain backed by tRPC.
 * tRPC에 기반한 `pluginCustomStorage` 도메인을 생성함.
 */
export function createPluginCustomStorageDomain(
  trpc: StorageTrpcClient,
): ISqlStorage["pluginCustomStorage"] {
  return {
    count: () => trpc.pluginCustomStorage.count.query(),
    keys: (options) => trpc.pluginCustomStorage.keys.query(options),
    get: (key) => trpc.pluginCustomStorage.get.query({ key }),
    setMany: (entries) => trpc.pluginCustomStorage.setMany.mutate([...entries]),
    set: (key, value) => trpc.pluginCustomStorage.set.mutate({ key, value }),
    delete: (key) => trpc.pluginCustomStorage.delete.mutate({ key }),
    clear: () => trpc.pluginCustomStorage.clear.mutate(),
  };
}

/**
 * Creates the `coldStorage` domain backed by tRPC.
 * tRPC에 기반한 `coldStorage` 도메인을 생성함.
 */
export function createColdStorageDomain(
  trpc: StorageTrpcClient,
): ISqlStorage["coldStorage"] {
  return {
    count: () => trpc.coldStorage.count.query(),
    keys: (options) => trpc.coldStorage.keys.query(options),
    get: (key) => trpc.coldStorage.get.query({ key }),
    setMany: (entries) => trpc.coldStorage.setMany.mutate([...entries]),
    set: (key, value) => trpc.coldStorage.set.mutate({ key, value }),
    delete: (keys) => trpc.coldStorage.delete.mutate({ keys: [...keys] }),
    prune: (retainedKeys) =>
      trpc.coldStorage.prune.mutate({ retainedKeys: [...retainedKeys] }),
  };
}

/**
 * Creates the `restore` domain backed by tRPC.
 * tRPC에 기반한 `restore` 도메인을 생성함.
 */
export function createRestoreDomain(
  trpc: StorageTrpcClient,
  noteRevision: (revision: number) => void,
): ISqlStorage["restore"] {
  return {
    begin: (input) => trpc.restore.begin.mutate(input),
    append: (records) => trpc.restore.append.mutate({ records: [...records] }),
    apply: async () => {
      const res = await trpc.restore.applyStaged.mutate();
      noteRevision(res.revision);
      return res;
    },
    abort: () => trpc.restore.abort.mutate(),
    status: () => trpc.restore.status.query(),
  };
}

/**
 * Creates the `assetCatalog` domain backed by tRPC.
 * tRPC에 기반한 `assetCatalog` 도메인을 생성함.
 */
export function createAssetCatalogDomain(
  trpc: StorageTrpcClient,
): ISqlStorage["assetCatalog"] {
  return {
    state: () => trpc.assetCatalog.state.query(),
    page: (prefix, options) =>
      trpc.assetCatalog.page.query({ prefix, options }),
    count: (prefix) => trpc.assetCatalog.count.query({ prefix }),
    stats: () => trpc.assetCatalog.stats.query(),
    upsert: (entries) =>
      trpc.assetCatalog.upsert.mutate({ entries: [...entries] }),
    remove: (keys) => trpc.assetCatalog.remove.mutate({ keys: [...keys] }),
    replace: (prefix, entries) =>
      trpc.assetCatalog.replace.mutate({ prefix, entries: [...entries] }),
    replaceAll: (entries, sourceId) =>
      trpc.assetCatalog.replaceAll.mutate({ entries: [...entries], sourceId }),
  };
}
