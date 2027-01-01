import { z } from "zod";

export const chatTabSchema = z.strictObject({
  id: z.string().min(1),
  groupId: z.string().min(1),
  characterId: z.string().min(1),
  chatId: z.string().min(1),
  unread: z.boolean(),
  draft: z.string(),
  translatedDraft: z.string(),
  fileInput: z.array(z.string()),
  characterName: z.string().optional(),
  chatName: z.string().optional(),
});

export const chatTabListSchema = z.array(chatTabSchema);

export const chatTabGroupSchema = z.strictObject({
  id: z.string(),
  activeTabId: z.string().nullable(),
});

export const chatTabGroupListSchema = z.array(chatTabGroupSchema);
