import {
  branchGraphWriteSchema,
  branchLinkSchema,
  storageEntrySchema,
} from "../../../shared/protocol/domain/storageWrites.ts";
import { z } from "zod";
import { createStorageRouter, storageProcedure } from "./init.ts";
import {
  assetCatalogInputSchema,
  branchCreateInputSchema,
  branchMessagesOptionsSchema,
  customScriptPatchSchema,
  customScriptSchema,
  lorebookUpdateSchema,
  pagingOptionsSchema,
  pluginLoadOptionsSchema,
  pluginMetadataSchema,
  pluginRealArgSchema,
  pluginScriptSchema,
  promptUpdateSchema,
  replaceDatabaseInputSchema,
  restoreRecordSchema,
  tableDataOptionsSchema,
} from "./schemas.ts";

/**
 * tRPC routers for system, admin, and auxiliary `ISqlStorage` domains.
 * 시스템·관리·보조 `ISqlStorage` 도메인을 위한 tRPC 라우터 묶음.
 */
export const systemTrpcRouters = {
  root: createStorageRouter({
    isEnabled: storageProcedure.query(({ ctx }) => ctx.storage.isEnabled()),
    getRevision: storageProcedure.query(({ ctx }) => ctx.storage.getRevision()),
    getState: storageProcedure.query(({ ctx }) => ctx.storage.getState()),
    init: storageProcedure.mutation(({ ctx }) => ctx.storage.init()),
    close: storageProcedure.mutation(({ ctx }) => ctx.storage.close()),
    getStorageSyncSummary: storageProcedure.query(({ ctx }) =>
      ctx.storage.getStorageSyncSummary(),
    ),
    exportSnapshot: storageProcedure.query(({ ctx }) =>
      ctx.storage.exportSnapshot(),
    ),
    reset: storageProcedure.mutation(async ({ ctx }) => {
      await ctx.storage.reset();
      ctx.emitMutation({ action: "database-reset", replaceAll: true });
      return ctx.storage.getRevision();
    }),
    replace: storageProcedure
      .input(replaceDatabaseInputSchema)
      .mutation(async ({ ctx, input }) => {
        const replaced = await ctx.storage.replace(input);
        ctx.emitMutation({ action: "database-replace", replaceAll: true });
        return replaced;
      }),
  }),

  table: createStorageRouter({
    list: storageProcedure.query(({ ctx }) => ctx.storage.table.list()),
    data: storageProcedure
      .input(
        z.strictObject({
          table: z.string(),
          options: tableDataOptionsSchema,
        }),
      )
      .query(({ ctx, input }) =>
        ctx.storage.table.data(input.table, input.options),
      ),
  }),

  stats: createStorageRouter({
    tokenUsage: storageProcedure.query(({ ctx }) =>
      ctx.storage.stats.tokenUsage(),
    ),
    botChats: storageProcedure.query(({ ctx }) => ctx.storage.stats.botChats()),
  }),

  revision: createStorageRouter({
    list: storageProcedure
      .input(z.strictObject({ limit: z.number().optional() }))
      .query(({ ctx, input }) => ctx.storage.revision.list(input.limit)),
    details: storageProcedure
      .input(z.strictObject({ revisionId: z.number() }))
      .query(({ ctx, input }) =>
        ctx.storage.revision.details(input.revisionId),
      ),
    diff: storageProcedure
      .input(z.strictObject({ baseId: z.number(), targetId: z.number() }))
      .query(({ ctx, input }) =>
        ctx.storage.revision.diff(input.baseId, input.targetId),
      ),
    previewRestore: storageProcedure
      .input(z.strictObject({ revisionId: z.number() }))
      .query(({ ctx, input }) =>
        ctx.storage.revision.previewRestore(input.revisionId),
      ),
    restore: storageProcedure
      .input(z.strictObject({ revisionId: z.number() }))
      .mutation(({ ctx, input }) =>
        ctx.storage.revision.restore(input.revisionId),
      ),
  }),

  branch: createStorageRouter({
    replaceGraphs: storageProcedure
      .input(branchGraphWriteSchema)
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.branch.replaceGraphs(input);
        ctx.emitMutation({
          action: "chat-branch-replace",
          chatsChanged: true,
          chatIds: [...new Set(input.branches.map((row) => row.chatId))],
        });
      }),
    upsertLinks: storageProcedure
      .input(z.array(branchLinkSchema))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.branch.upsertLinks(input);
        ctx.emitMutation({
          action: "chat-branch-links",
          chatIds: [...new Set(input.map((row) => row.chatId))],
        });
      }),
    list: storageProcedure
      .input(z.strictObject({ chatId: z.string() }))
      .query(({ ctx, input }) => ctx.storage.branch.list(input.chatId)),
    graph: storageProcedure
      .input(z.strictObject({ chatId: z.string() }))
      .query(({ ctx, input }) => ctx.storage.branch.graph(input.chatId)),
    graphPage: storageProcedure
      .input(
        z.strictObject({
          chatId: z.string(),
          offset: z.number(),
          limit: z.number(),
        }),
      )
      .query(({ ctx, input }) =>
        ctx.storage.branch.graphPage(input.chatId, input.offset, input.limit),
      ),
    messages: storageProcedure
      .input(
        z.strictObject({
          chatId: z.string(),
          branchId: z.string(),
          options: branchMessagesOptionsSchema,
        }),
      )
      .query(({ ctx, input }) =>
        ctx.storage.branch.messages(
          input.chatId,
          input.branchId,
          input.options,
        ),
      ),
    create: storageProcedure
      .input(branchCreateInputSchema)
      .mutation(async ({ ctx, input }) => {
        const created = await ctx.storage.branch.create(input);
        ctx.emitMutation({
          action: "chat-branch-create",
          chatIds: [input.chatId],
          charactersChanged: false,
          chatsChanged: true,
        });
        return created;
      }),
    activate: storageProcedure
      .input(z.strictObject({ chatId: z.string(), branchId: z.string() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.branch.activate(input.chatId, input.branchId);
        ctx.emitMutation({
          action: "chat-branch-activate",
          chatIds: [input.chatId],
          charactersChanged: false,
          chatsChanged: true,
        });
      }),
  }),

  plugin: createStorageRouter({
    load: storageProcedure
      .input(z.strictObject({ pluginId: z.string() }))
      .query(({ ctx, input }) => ctx.storage.plugin.load(input.pluginId)),
    loadAll: storageProcedure
      .input(z.strictObject({ options: pluginLoadOptionsSchema }))
      .query(({ ctx, input }) => ctx.storage.plugin.loadAll(input.options)),
    loadAllWithScripts: storageProcedure
      .input(z.strictObject({ options: pluginLoadOptionsSchema }))
      .query(({ ctx, input }) =>
        ctx.storage.plugin.loadAllWithScripts(input.options),
      ),
    upsert: storageProcedure
      .input(pluginMetadataSchema)
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.plugin.upsert(input);
        ctx.emitMutation({ action: "plugin-upsert", pluginsChanged: true });
      }),
    upsertMany: storageProcedure
      .input(z.strictObject({ plugins: z.array(pluginMetadataSchema) }))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.plugin.upsertMany(input.plugins);
        ctx.emitMutation({ action: "plugin-upsert", pluginsChanged: true });
      }),
    delete: storageProcedure
      .input(z.strictObject({ pluginId: z.string() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.plugin.delete(input.pluginId);
        ctx.emitMutation({ action: "plugin-delete", pluginsChanged: true });
      }),
    deleteMany: storageProcedure
      .input(z.strictObject({ pluginIds: z.array(z.string()) }))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.plugin.deleteMany(input.pluginIds);
        ctx.emitMutation({ action: "plugin-delete", pluginsChanged: true });
      }),
    patchArguments: storageProcedure
      .input(z.strictObject({ id: z.string(), patch: pluginRealArgSchema }))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.plugin.patchArguments(input.id, input.patch);
        ctx.emitMutation({ action: "plugin-upsert", pluginsChanged: true });
      }),
    setEnabled: storageProcedure
      .input(z.strictObject({ pluginId: z.string(), enabled: z.boolean() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.plugin.setEnabled(input.pluginId, input.enabled);
        ctx.emitMutation({
          action: "plugin-toggle",
          pluginsChanged: true,
          pluginEnabled: input.enabled,
        });
      }),
    reorder: storageProcedure
      .input(z.strictObject({ pluginIds: z.array(z.string()) }))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.plugin.reorder(input.pluginIds);
        ctx.emitMutation({ action: "plugin-reorder", pluginsChanged: true });
      }),
    script: createStorageRouter({
      load: storageProcedure
        .input(z.strictObject({ pluginId: z.string() }))
        .query(({ ctx, input }) =>
          ctx.storage.plugin.script.load(input.pluginId),
        ),
      upsert: storageProcedure
        .input(pluginScriptSchema)
        .mutation(async ({ ctx, input }) => {
          await ctx.storage.plugin.script.upsert(input);
          ctx.emitMutation({
            action: "plugin-script-upsert",
            pluginsChanged: true,
          });
        }),
      upsertMany: storageProcedure
        .input(z.strictObject({ scripts: z.array(pluginScriptSchema) }))
        .mutation(async ({ ctx, input }) => {
          await ctx.storage.plugin.script.upsertMany(input.scripts);
          ctx.emitMutation({
            action: "plugin-script-upsert",
            pluginsChanged: true,
          });
        }),
    }),
  }),

  lorebook: createStorageRouter({
    count: storageProcedure.query(({ ctx }) => ctx.storage.lorebook.count()),
    list: storageProcedure
      .input(pagingOptionsSchema)
      .query(({ ctx, input }) => ctx.storage.lorebook.list(input)),
    read: storageProcedure
      .input(z.strictObject({ position: z.number() }))
      .query(({ ctx, input }) => ctx.storage.lorebook.read(input.position)),
    update: storageProcedure
      .input(
        z.strictObject({ position: z.number(), patch: lorebookUpdateSchema }),
      )
      .mutation(({ ctx, input }) =>
        ctx.storage.lorebook.update(input.position, input.patch),
      ),
    create: storageProcedure
      .input(z.strictObject({ name: z.string() }))
      .mutation(({ ctx, input }) => ctx.storage.lorebook.create(input.name)),
    delete: storageProcedure
      .input(z.strictObject({ position: z.number() }))
      .mutation(({ ctx, input }) =>
        ctx.storage.lorebook.delete(input.position),
      ),
    move: storageProcedure
      .input(z.strictObject({ position: z.number(), to: z.number() }))
      .mutation(({ ctx, input }) =>
        ctx.storage.lorebook.move(input.position, input.to),
      ),
  }),

  prompt: createStorageRouter({
    read: storageProcedure.query(({ ctx }) => ctx.storage.prompt.read()),
    update: storageProcedure
      .input(promptUpdateSchema)
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.prompt.update(input);
        ctx.emitMutation({ action: "prompt-update", rootChanged: true });
      }),
  }),

  script: createStorageRouter({
    count: storageProcedure.query(({ ctx }) => ctx.storage.script.count()),
    list: storageProcedure
      .input(pagingOptionsSchema)
      .query(({ ctx, input }) => ctx.storage.script.list(input)),
    read: storageProcedure
      .input(z.strictObject({ position: z.number() }))
      .query(({ ctx, input }) => ctx.storage.script.read(input.position)),
    update: storageProcedure
      .input(
        z.strictObject({
          position: z.number(),
          patch: customScriptPatchSchema,
        }),
      )
      .mutation(({ ctx, input }) =>
        ctx.storage.script.update(input.position, input.patch),
      ),
    create: storageProcedure
      .input(
        z.strictObject({
          value: customScriptSchema,
          position: z.number().optional(),
        }),
      )
      .mutation(({ ctx, input }) =>
        ctx.storage.script.create(input.value, input.position),
      ),
    delete: storageProcedure
      .input(z.strictObject({ position: z.number() }))
      .mutation(({ ctx, input }) => ctx.storage.script.delete(input.position)),
    move: storageProcedure
      .input(z.strictObject({ position: z.number(), to: z.number() }))
      .mutation(({ ctx, input }) =>
        ctx.storage.script.move(input.position, input.to),
      ),
  }),

  pluginCustomStorage: createStorageRouter({
    setMany: storageProcedure
      .input(z.array(storageEntrySchema))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.pluginCustomStorage.setMany(input);
        ctx.emitMutation({
          action: "pluginCustomStorage-set-many",
          pluginStorageUpsertKeys: input.map((row) => row.key),
        });
      }),
    count: storageProcedure.query(({ ctx }) =>
      ctx.storage.pluginCustomStorage.count(),
    ),
    keys: storageProcedure
      .input(pagingOptionsSchema)
      .query(({ ctx, input }) => ctx.storage.pluginCustomStorage.keys(input)),
    get: storageProcedure
      .input(z.strictObject({ key: z.string() }))
      .query(({ ctx, input }) =>
        ctx.storage.pluginCustomStorage.get(input.key),
      ),
    set: storageProcedure
      .input(z.strictObject({ key: z.string(), value: z.string() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.pluginCustomStorage.set(input.key, input.value);
        ctx.emitMutation({
          action: "plugin-storage-set",
          pluginStorageUpsertKeys: [input.key],
        });
      }),
    delete: storageProcedure
      .input(z.strictObject({ key: z.string() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.pluginCustomStorage.delete(input.key);
        ctx.emitMutation({
          action: "plugin-storage-delete",
          pluginStorageDeleteKeys: [input.key],
        });
      }),
    clear: storageProcedure.mutation(async ({ ctx }) => {
      await ctx.storage.pluginCustomStorage.clear();
      ctx.emitMutation({
        action: "plugin-storage-clear",
        pluginStorageCleared: true,
      });
    }),
  }),

  coldStorage: createStorageRouter({
    setMany: storageProcedure
      .input(z.array(storageEntrySchema))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.coldStorage.setMany(input);
        ctx.emitMutation({ action: "coldStorage-set-many" });
      }),
    count: storageProcedure.query(({ ctx }) => ctx.storage.coldStorage.count()),
    keys: storageProcedure
      .input(pagingOptionsSchema)
      .query(({ ctx, input }) => ctx.storage.coldStorage.keys(input)),
    get: storageProcedure
      .input(z.strictObject({ key: z.string() }))
      .query(({ ctx, input }) => ctx.storage.coldStorage.get(input.key)),
    set: storageProcedure
      .input(z.strictObject({ key: z.string(), value: z.string() }))
      .mutation(({ ctx, input }) =>
        ctx.storage.coldStorage.set(input.key, input.value),
      ),
    delete: storageProcedure
      .input(z.strictObject({ keys: z.array(z.string()) }))
      .mutation(({ ctx, input }) => ctx.storage.coldStorage.delete(input.keys)),
    prune: storageProcedure
      .input(z.strictObject({ retainedKeys: z.array(z.string()) }))
      .mutation(({ ctx, input }) =>
        ctx.storage.coldStorage.prune(input.retainedKeys),
      ),
  }),

  restore: createStorageRouter({
    begin: storageProcedure
      .input(
        z.strictObject({
          sourceRevision: z.number(),
          recordCount: z.number(),
        }),
      )
      .mutation(({ ctx, input }) => ctx.storage.restore.begin(input)),
    append: storageProcedure
      .input(z.strictObject({ records: z.array(restoreRecordSchema) }))
      .mutation(({ ctx, input }) => ctx.storage.restore.append(input.records)),
    applyStaged: storageProcedure.mutation(async ({ ctx }) => {
      const result = await ctx.storage.restore.apply();
      ctx.emitMutation({ action: "database-restore", replaceAll: true });
      return result;
    }),
    abort: storageProcedure.mutation(({ ctx }) => ctx.storage.restore.abort()),
    status: storageProcedure.query(({ ctx }) => ctx.storage.restore.status()),
  }),

  assetCatalog: createStorageRouter({
    state: storageProcedure.query(({ ctx }) =>
      ctx.storage.assetCatalog.state(),
    ),
    page: storageProcedure
      .input(
        z.strictObject({ prefix: z.string(), options: pagingOptionsSchema }),
      )
      .query(({ ctx, input }) =>
        ctx.storage.assetCatalog.page(input.prefix, input.options),
      ),
    count: storageProcedure
      .input(z.strictObject({ prefix: z.string().optional() }))
      .query(({ ctx, input }) => ctx.storage.assetCatalog.count(input.prefix)),
    stats: storageProcedure.query(({ ctx }) =>
      ctx.storage.assetCatalog.stats(),
    ),
    upsert: storageProcedure
      .input(z.strictObject({ entries: z.array(assetCatalogInputSchema) }))
      .mutation(({ ctx, input }) =>
        ctx.storage.assetCatalog.upsert(input.entries),
      ),
    remove: storageProcedure
      .input(z.strictObject({ keys: z.array(z.string()) }))
      .mutation(({ ctx, input }) =>
        ctx.storage.assetCatalog.remove(input.keys),
      ),
    replace: storageProcedure
      .input(
        z.strictObject({
          prefix: z.string(),
          entries: z.array(assetCatalogInputSchema),
        }),
      )
      .mutation(({ ctx, input }) =>
        ctx.storage.assetCatalog.replace(input.prefix, input.entries),
      ),
    replaceAll: storageProcedure
      .input(
        z.strictObject({
          entries: z.array(assetCatalogInputSchema),
          sourceId: z.string().nullable().optional(),
        }),
      )
      .mutation(({ ctx, input }) =>
        ctx.storage.assetCatalog.replaceAll(input.entries, input.sourceId),
      ),
  }),
};
