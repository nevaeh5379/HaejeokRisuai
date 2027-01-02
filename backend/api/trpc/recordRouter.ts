import { z } from "zod";
import { createStorageRouter, storageProcedure } from "./init.ts";
import {
  authorNoteListKeySchema,
  authorNoteUpdateSchema,
  characterFieldKeySchema,
  characterCreateSchema,
  groupCreateSchema,
  characterUpdateSchema,
  chatFieldKeySchema,
  chatCreateSchema,
  chatFolderUpdateSchema,
  chatUpdateSchema,
  groupChatFieldKeySchema,
  groupChatUpdateSchema,
  messageFieldKeySchema,
  messagePatchSchema,
  messageSchema,
  messageSearchScopeSchema,
  moduleFieldKeySchema,
  moduleUpdateSchema,
  optionalPagingOptionsSchema,
  pagingOptionsSchema,
  personaFieldKeySchema,
  personaUpdateSchema,
  presetFieldKeySchema,
  presetUpdateSchema,
  settingKeySchema,
  settingPatchSchema,
} from "./schemas.ts";

/**
 * tRPC routers for record-oriented `ISqlStorage` domains.
 * 레코드 중심 `ISqlStorage` 도메인을 위한 tRPC 라우터 묶음.
 */
export const recordTrpcRouters = {
  character: createStorageRouter({
    count: storageProcedure.query(({ ctx }) => ctx.storage.character.count()),
    list: storageProcedure
      .input(pagingOptionsSchema)
      .query(({ ctx, input }) => ctx.storage.character.list(input)),
    searchByTag: storageProcedure
      .input(z.strictObject({ tag: z.string(), limit: z.number().optional() }))
      .query(({ ctx, input }) => ctx.storage.character.searchByTag(input.tag, input.limit)),
    searchByName: storageProcedure
      .input(z.strictObject({ name: z.string(), limit: z.number().optional() }))
      .query(({ ctx, input }) => ctx.storage.character.searchByName(input.name, input.limit)),
    load: storageProcedure.input(z.strictObject({ id: z.string() })).query(async ({ ctx, input }) => {
      const handle = await ctx.storage.character.load(input.id);
      return { id: handle.id };
    }),
    createMany: storageProcedure
      .input(z.array(characterCreateSchema.extend({ name: z.string() })))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.character.createMany(input);
        ctx.emitMutation({
          action: "character-create-many",
          charactersChanged: true,
          characterIds: input.flatMap((row) => (row.chaId ? [row.chaId] : [])),
        });
      }),
    create: storageProcedure
      .input(
        z.strictObject({
          name: z.string(),
          initial: characterCreateSchema.optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const handle = await ctx.storage.character.create(input.name, input.initial);
        ctx.emitMutation({
          action: "character-create",
          characterIds: [handle.id],
          charactersChanged: true,
        });
        return { id: handle.id };
      }),
    read: storageProcedure
      .input(
        z.strictObject({
          id: z.string(),
          keys: z.tuple([characterFieldKeySchema], characterFieldKeySchema),
        }),
      )
      .query(({ ctx, input }) => ctx.storage.character.read(input.id, ...input.keys)),
    readMany: storageProcedure
      .input(
        z.strictObject({
          ids: z.array(z.string()),
          keys: z.array(characterFieldKeySchema),
        }),
      )
      .query(({ ctx, input }) => ctx.storage.character.readMany(input.ids, input.keys)),
    update: storageProcedure
      .input(z.strictObject({ id: z.string(), patch: characterUpdateSchema }))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.character.update(input.id, input.patch);
        ctx.emitMutation({
          action: "character-update",
          characterIds: [input.id],
          charactersChanged: true,
        });
      }),
    delete: storageProcedure.input(z.strictObject({ id: z.string() })).mutation(async ({ ctx, input }) => {
      await ctx.storage.character.delete(input.id);
      ctx.emitMutation({
        action: "character-delete",
        characterIds: [input.id],
        charactersChanged: true,
      });
    }),
    position: createStorageRouter({
      max: storageProcedure.query(({ ctx }) => ctx.storage.character.position.max()),
    }),
  }),

  group: createStorageRouter({
    load: storageProcedure.input(z.strictObject({ id: z.string() })).query(async ({ ctx, input }) => {
      const handle = await ctx.storage.group.load(input.id);
      return { id: handle.id };
    }),
    createMany: storageProcedure
      .input(z.array(groupCreateSchema.extend({ name: z.string() })))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.group.createMany(input);
        ctx.emitMutation({
          action: "group-create-many",
          charactersChanged: true,
          characterIds: input.flatMap((row) => (row.chaId ? [row.chaId] : [])),
        });
      }),
    create: storageProcedure
      .input(
        z.strictObject({
          name: z.string(),
          initial: groupCreateSchema.optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const handle = await ctx.storage.group.create(input.name, input.initial);
        ctx.emitMutation({
          action: "group-create",
          characterIds: [handle.id],
          charactersChanged: true,
        });
        return { id: handle.id };
      }),
    read: storageProcedure
      .input(
        z.strictObject({
          id: z.string(),
          keys: z.tuple([groupChatFieldKeySchema], groupChatFieldKeySchema),
        }),
      )
      .query(({ ctx, input }) => ctx.storage.group.read(input.id, ...input.keys)),
    readMany: storageProcedure
      .input(
        z.strictObject({
          ids: z.array(z.string()),
          keys: z.array(groupChatFieldKeySchema),
        }),
      )
      .query(({ ctx, input }) => ctx.storage.group.readMany(input.ids, input.keys)),
    update: storageProcedure
      .input(z.strictObject({ id: z.string(), patch: groupChatUpdateSchema }))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.group.update(input.id, input.patch);
        ctx.emitMutation({
          action: "group-update",
          characterIds: [input.id],
          charactersChanged: true,
        });
      }),
    delete: storageProcedure.input(z.strictObject({ id: z.string() })).mutation(async ({ ctx, input }) => {
      await ctx.storage.group.delete(input.id);
      ctx.emitMutation({
        action: "group-delete",
        characterIds: [input.id],
        charactersChanged: true,
      });
    }),
  }),

  chat: createStorageRouter({
    load: storageProcedure.input(z.strictObject({ id: z.string() })).query(async ({ ctx, input }) => {
      const handle = await ctx.storage.chat.load(input.id);
      return { id: handle.id };
    }),
    read: storageProcedure
      .input(
        z.strictObject({
          id: z.string(),
          keys: z.tuple([chatFieldKeySchema], chatFieldKeySchema),
        }),
      )
      .query(({ ctx, input }) => ctx.storage.chat.read(input.id, ...input.keys)),
    readMany: storageProcedure
      .input(
        z.strictObject({
          ids: z.array(z.string()),
          keys: z.tuple([chatFieldKeySchema], chatFieldKeySchema),
        }),
      )
      .query(({ ctx, input }) => ctx.storage.chat.readMany(input.ids, input.keys)),
    update: storageProcedure
      .input(z.strictObject({ id: z.string(), patch: chatUpdateSchema }))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.chat.update(input.id, input.patch);
        ctx.emitMutation({
          action: "chat-update",
          chatIds: [input.id],
          charactersChanged: false,
          chatsChanged: true,
        });
      }),
    count: storageProcedure
      .input(z.strictObject({ characterId: z.string() }))
      .query(({ ctx, input }) => ctx.storage.chat.count(input.characterId)),
    list: storageProcedure
      .input(
        z.strictObject({
          characterId: z.string(),
          options: optionalPagingOptionsSchema,
        }),
      )
      .query(({ ctx, input }) => ctx.storage.chat.list(input.characterId, input.options)),
    createMany: storageProcedure
      .input(z.array(chatCreateSchema.extend({ name: z.string() })))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.chat.createMany(input);
        ctx.emitMutation({
          action: "chat-create-many",
          chatsChanged: true,
          chatIds: input.flatMap((row) => (row.id ? [row.id] : [])),
          characterIds: [...new Set(input.map((row) => row.characterId))],
        });
      }),
    create: storageProcedure
      .input(
        z.strictObject({
          characterId: z.string(),
          name: z.string(),
          initial: chatUpdateSchema.optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const handle = await ctx.storage.chat.create(input.characterId, input.name, input.initial);
        ctx.emitMutation({
          action: "chat-create",
          characterIds: [input.characterId],
          charactersChanged: true,
          chatsChanged: true,
          chatIds: [handle.id],
        });
        return { id: handle.id };
      }),
    delete: storageProcedure.input(z.strictObject({ id: z.string() })).mutation(async ({ ctx, input }) => {
      await ctx.storage.chat.delete(input.id);
      ctx.emitMutation({
        action: "chat-delete",
        chatIds: [input.id],
        charactersChanged: false,
        chatsChanged: true,
      });
    }),
    move: storageProcedure
      .input(z.strictObject({ id: z.string(), position: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.chat.move(input.id, input.position);
        ctx.emitMutation({
          action: "chat-move",
          chatIds: [input.id],
          charactersChanged: false,
          chatsChanged: true,
        });
      }),
    listRecent: storageProcedure
      .input(
        z.strictObject({
          limit: z.number().optional(),
          activeChatId: z.string().optional(),
        }),
      )
      .query(({ ctx, input }) => ctx.storage.chat.listRecent(input.limit, input.activeChatId)),
    position: createStorageRouter({
      max: storageProcedure
        .input(z.strictObject({ id: z.string() }))
        .query(({ ctx, input }) => ctx.storage.chat.position.max(input.id)),
    }),
    folder: createStorageRouter({
      list: storageProcedure
        .input(z.strictObject({ characterId: z.string() }))
        .query(({ ctx, input }) => ctx.storage.chat.folder.list(input.characterId)),
      create: storageProcedure
        .input(
          z.strictObject({
            characterId: z.string(),
            name: z.string(),
            position: z.number().optional(),
          }),
        )
        .mutation(async ({ ctx, input }) => {
          const folder = await ctx.storage.chat.folder.create(
            input.characterId,
            input.name,
            input.position,
          );
          ctx.emitMutation({
            action: "chat-folder-create",
            characterIds: [input.characterId],
            charactersChanged: true,
            chatsChanged: true,
          });
          return folder;
        }),
      update: storageProcedure
        .input(
          z.strictObject({
            characterId: z.string(),
            folderId: z.string(),
            patch: chatFolderUpdateSchema,
          }),
        )
        .mutation(async ({ ctx, input }) => {
          await ctx.storage.chat.folder.update(input.characterId, input.folderId, input.patch);
          ctx.emitMutation({
            action: "chat-folder-update",
            characterIds: [input.characterId],
            charactersChanged: true,
            chatsChanged: true,
          });
        }),
      delete: storageProcedure
        .input(z.strictObject({ characterId: z.string(), folderId: z.string() }))
        .mutation(async ({ ctx, input }) => {
          await ctx.storage.chat.folder.delete(input.characterId, input.folderId);
          ctx.emitMutation({
            action: "chat-folder-delete",
            characterIds: [input.characterId],
            charactersChanged: true,
            chatsChanged: true,
          });
        }),
      move: storageProcedure
        .input(
          z.strictObject({
            characterId: z.string(),
            folderId: z.string(),
            position: z.number(),
          }),
        )
        .mutation(async ({ ctx, input }) => {
          await ctx.storage.chat.folder.move(input.characterId, input.folderId, input.position);
          ctx.emitMutation({
            action: "chat-folder-move",
            characterIds: [input.characterId],
            charactersChanged: true,
            chatsChanged: true,
          });
        }),
    }),
  }),

  message: createStorageRouter({
    createMany: storageProcedure
      .input(
        z.strictObject({
          rows: z.array(
            z.strictObject({
              id: z.string().min(1),
              chatId: z.string().min(1),
              position: z.number().int().nonnegative(),
              data: messageSchema.partial(),
            }),
          ),
          removals: z.array(z.strictObject({ chatId: z.string(), ids: z.array(z.string()) })),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.message.createMany(input.rows, input.removals);
        const chatIds = new Set(input.rows.map((row) => row.chatId));
        for (const row of input.removals) chatIds.add(row.chatId);
        ctx.emitMutation({
          action: "message-create-many",
          chatIds: [...chatIds],
        });
      }),
    create: storageProcedure
      .input(
        z.strictObject({
          chatId: z.string(),
          message: messageSchema.partial().extend({
            id: z.string().min(1).optional(),
            position: z.number().int().nonnegative().optional(),
            role: messageSchema.shape.role,
            data: z.string(),
          }),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const created = await ctx.storage.message.create(input.chatId, input.message);
        ctx.emitMutation({
          action: "message-create",
          chatIds: [input.chatId],
          charactersChanged: false,
          chatsChanged: false,
        });
        return created;
      }),
    delete: storageProcedure.input(z.strictObject({ id: z.string() })).mutation(async ({ ctx, input }) => {
      await ctx.storage.message.delete(input.id);
      ctx.emitMutation({ action: "message-delete", chatsChanged: false });
    }),
    list: storageProcedure
      .input(z.strictObject({ chatId: z.string() }))
      .query(({ ctx, input }) => ctx.storage.message.list(input.chatId)),
    read: storageProcedure
      .input(
        z.strictObject({
          id: z.string(),
          keys: z.tuple([messageFieldKeySchema], messageFieldKeySchema),
        }),
      )
      .query(({ ctx, input }) => ctx.storage.message.read(input.id, ...input.keys)),
    readMany: storageProcedure
      .input(
        z.strictObject({
          ids: z.array(z.string()),
          keys: z.tuple([messageFieldKeySchema], messageFieldKeySchema),
        }),
      )
      .query(({ ctx, input }) => ctx.storage.message.readMany(input.ids, input.keys)),
    update: storageProcedure
      .input(
        z.strictObject({
          id: z.string(),
          patch: messagePatchSchema,
          expectedRevision: z.number().int().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.message.update(input.id, input.patch, input.expectedRevision);
        ctx.emitMutation({ action: "message-update", chatsChanged: false });
      }),
    page: storageProcedure
      .input(
        z.strictObject({
          chatId: z.string(),
          before: z.number().optional(),
          limit: z.number(),
        }),
      )
      .query(({ ctx, input }) => ctx.storage.message.page(input.chatId, input.before, input.limit)),
    search: storageProcedure
      .input(
        z.strictObject({
          query: z.string(),
          scope: messageSearchScopeSchema,
          limit: z.number().optional(),
        }),
      )
      .query(({ ctx, input }) => ctx.storage.message.search(input.query, input.scope, input.limit)),
  }),

  authorNote: createStorageRouter({
    load: storageProcedure.input(z.strictObject({ id: z.string() })).query(async ({ ctx, input }) => {
      const handle = await ctx.storage.authorNote.load(input.id);
      return { id: handle.id };
    }),
    read: storageProcedure
      .input(z.strictObject({ id: z.string() }))
      .query(({ ctx, input }) => ctx.storage.authorNote.read(input.id)),
    update: storageProcedure
      .input(z.strictObject({ id: z.string(), patch: authorNoteUpdateSchema }))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.authorNote.update(input.id, input.patch);
        ctx.emitMutation({ action: "author-note-update" });
      }),
    createMany: storageProcedure
      .input(z.array(authorNoteUpdateSchema.extend({ name: z.string() })))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.authorNote.createMany(input);
        ctx.emitMutation({
          action: "authorNote-create-many",
          rootChanged: true,
        });
      }),
    create: storageProcedure
      .input(
        z.strictObject({
          name: z.string(),
          initial: authorNoteUpdateSchema.optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const handle = await ctx.storage.authorNote.create(input.name, input.initial);
        ctx.emitMutation({ action: "author-note-create" });
        return { id: handle.id };
      }),
    delete: storageProcedure.input(z.strictObject({ id: z.string() })).mutation(async ({ ctx, input }) => {
      await ctx.storage.authorNote.delete(input.id);
      ctx.emitMutation({ action: "author-note-delete" });
    }),
    count: storageProcedure.query(({ ctx }) => ctx.storage.authorNote.count()),
    list: storageProcedure
      .input(
        z.strictObject({
          options: pagingOptionsSchema,
          keys: z.array(authorNoteListKeySchema),
        }),
      )
      .query(({ ctx, input }) => ctx.storage.authorNote.list(input.options, ...input.keys)),
    scriptWrite: createStorageRouter({
      get: storageProcedure.query(({ ctx }) => ctx.storage.authorNote.scriptWrite.get()),
      set: storageProcedure
        .input(z.strictObject({ enabled: z.boolean() }))
        .mutation(async ({ ctx, input }) => {
          await ctx.storage.authorNote.scriptWrite.set(input.enabled);
          ctx.emitMutation({ action: "author-note-script-write" });
        }),
    }),
  }),

  persona: createStorageRouter({
    load: storageProcedure.input(z.strictObject({ id: z.string() })).query(async ({ ctx, input }) => {
      const handle = await ctx.storage.persona.load(input.id);
      return { id: handle.id };
    }),
    read: storageProcedure
      .input(z.strictObject({ id: z.string() }))
      .query(({ ctx, input }) => ctx.storage.persona.read(input.id)),
    update: storageProcedure
      .input(z.strictObject({ id: z.string(), patch: personaUpdateSchema }))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.persona.update(input.id, input.patch);
        ctx.emitMutation({ action: "persona-update", rootChanged: true });
      }),
    create: storageProcedure
      .input(
        z.strictObject({
          name: z.string(),
          initial: personaUpdateSchema.optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const handle = await ctx.storage.persona.create(input.name, input.initial);
        ctx.emitMutation({ action: "persona-create", rootChanged: true });
        return { id: handle.id };
      }),
    delete: storageProcedure.input(z.strictObject({ id: z.string() })).mutation(async ({ ctx, input }) => {
      await ctx.storage.persona.delete(input.id);
      ctx.emitMutation({ action: "persona-delete", rootChanged: true });
    }),
    count: storageProcedure.query(({ ctx }) => ctx.storage.persona.count()),
    list: storageProcedure
      .input(
        z.strictObject({
          options: pagingOptionsSchema,
          keys: z.array(personaFieldKeySchema),
        }),
      )
      .query(({ ctx, input }) => ctx.storage.persona.list(input.options, ...input.keys)),
    move: storageProcedure
      .input(z.strictObject({ id: z.string(), position: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.persona.move(input.id, input.position);
        ctx.emitMutation({ action: "persona-move", rootChanged: true });
      }),
    active: createStorageRouter({
      get: storageProcedure.query(async ({ ctx }) => {
        const handle = await ctx.storage.persona.active.get();
        return handle ? { id: handle.id } : null;
      }),
      set: storageProcedure.input(z.strictObject({ id: z.string() })).mutation(async ({ ctx, input }) => {
        await ctx.storage.persona.active.set(input.id);
        ctx.emitMutation({ action: "persona-activate", rootChanged: true });
      }),
    }),
  }),

  preset: createStorageRouter({
    load: storageProcedure.input(z.strictObject({ id: z.string() })).query(async ({ ctx, input }) => {
      const handle = await ctx.storage.preset.load(input.id);
      return { id: handle.id };
    }),
    read: storageProcedure
      .input(
        z.strictObject({
          id: z.string(),
          keys: z.tuple([presetFieldKeySchema], presetFieldKeySchema),
        }),
      )
      .query(({ ctx, input }) => ctx.storage.preset.read(input.id, ...input.keys)),
    update: storageProcedure
      .input(z.strictObject({ id: z.string(), patch: presetUpdateSchema }))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.preset.update(input.id, input.patch);
        ctx.emitMutation({ action: "preset-update", presetsChanged: true });
      }),
    createMany: storageProcedure
      .input(z.array(presetUpdateSchema.extend({ name: z.string() })))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.preset.createMany(input);
        ctx.emitMutation({
          action: "preset-create-many",
          presetsChanged: true,
        });
      }),
    create: storageProcedure
      .input(
        z.strictObject({
          name: z.string(),
          initial: presetUpdateSchema.optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const handle = await ctx.storage.preset.create(input.name, input.initial);
        ctx.emitMutation({ action: "preset-create", presetsChanged: true });
        return { id: handle.id };
      }),
    delete: storageProcedure.input(z.strictObject({ id: z.string() })).mutation(async ({ ctx, input }) => {
      await ctx.storage.preset.delete(input.id);
      ctx.emitMutation({ action: "preset-delete", presetsChanged: true });
    }),
    count: storageProcedure.query(({ ctx }) => ctx.storage.preset.count()),
    list: storageProcedure
      .input(
        z.strictObject({
          options: pagingOptionsSchema,
          keys: z.array(presetFieldKeySchema),
        }),
      )
      .query(({ ctx, input }) => ctx.storage.preset.list(input.options, ...input.keys)),
    move: storageProcedure
      .input(z.strictObject({ id: z.string(), position: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.preset.move(input.id, input.position);
        ctx.emitMutation({ action: "preset-move", presetsChanged: true });
      }),
    active: createStorageRouter({
      get: storageProcedure.query(async ({ ctx }) => {
        const handle = await ctx.storage.preset.active.get();
        return handle ? { id: handle.id } : null;
      }),
      set: storageProcedure.input(z.strictObject({ id: z.string() })).mutation(async ({ ctx, input }) => {
        await ctx.storage.preset.active.set(input.id);
        ctx.emitMutation({ action: "preset-activate", presetsChanged: true });
      }),
    }),
  }),

  module: createStorageRouter({
    load: storageProcedure.input(z.strictObject({ id: z.string() })).query(async ({ ctx, input }) => {
      const handle = await ctx.storage.module.load(input.id);
      return { id: handle.id };
    }),
    read: storageProcedure
      .input(z.strictObject({ id: z.string() }))
      .query(({ ctx, input }) => ctx.storage.module.read(input.id)),
    readMany: storageProcedure
      .input(z.strictObject({ ids: z.array(z.string()) }))
      .query(({ ctx, input }) => ctx.storage.module.readMany(input.ids)),
    update: storageProcedure
      .input(z.strictObject({ id: z.string(), patch: moduleUpdateSchema }))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.module.update(input.id, input.patch);
        ctx.emitMutation({ action: "module-update", modulesChanged: true });
      }),
    createMany: storageProcedure
      .input(z.array(moduleUpdateSchema.extend({ name: z.string() })))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.module.createMany(input);
        ctx.emitMutation({
          action: "module-create-many",
          modulesChanged: true,
        });
      }),
    create: storageProcedure
      .input(
        z.strictObject({
          name: z.string(),
          initial: moduleUpdateSchema.optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const handle = await ctx.storage.module.create(input.name, input.initial);
        ctx.emitMutation({ action: "module-create", modulesChanged: true });
        return { id: handle.id };
      }),
    delete: storageProcedure.input(z.strictObject({ id: z.string() })).mutation(async ({ ctx, input }) => {
      await ctx.storage.module.delete(input.id);
      ctx.emitMutation({ action: "module-delete", modulesChanged: true });
    }),
    count: storageProcedure.query(({ ctx }) => ctx.storage.module.count()),
    list: storageProcedure
      .input(
        z.strictObject({
          options: pagingOptionsSchema,
          keys: z.array(moduleFieldKeySchema),
        }),
      )
      .query(({ ctx, input }) => ctx.storage.module.list(input.options, ...input.keys)),
    move: storageProcedure
      .input(z.strictObject({ id: z.string(), position: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.module.move(input.id, input.position);
        ctx.emitMutation({ action: "module-move", modulesChanged: true });
      }),
  }),

  setting: createStorageRouter({
    getMany: storageProcedure
      .input(z.strictObject({ keys: z.array(settingKeySchema) }))
      .query(({ ctx, input }) => ctx.storage.setting.getMany(input.keys)),
    setMany: storageProcedure.input(settingPatchSchema).mutation(async ({ ctx, input }) => {
      await ctx.storage.setting.setMany(input);
      ctx.emitMutation({
        action: "setting-update",
        rootChanged: true,
        rootUpsertKeys: Object.keys(input),
      });
    }),
    delete: storageProcedure
      .input(z.strictObject({ key: settingKeySchema }))
      .mutation(async ({ ctx, input }) => {
        await ctx.storage.setting.delete(input.key);
        ctx.emitMutation({
          action: "setting-delete",
          rootChanged: true,
          rootDeleteKeys: [input.key],
        });
      }),
    keys: storageProcedure.query(({ ctx }) => ctx.storage.setting.keys()),
  }),
};
