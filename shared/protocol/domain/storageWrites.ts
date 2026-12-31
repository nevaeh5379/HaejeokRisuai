import { z } from "zod";
import type { CharacterUpdate } from "./character.ts";
import type { GroupChatUpdate } from "./groupChat.ts";
import type { ChatUpdate } from "./chat.ts";
import type { MessageFields } from "./message.ts";

/** Base HTTP path where the storage tRPC router is mounted. 저장소 tRPC 라우터가 마운트되는 기본 HTTP 경로. */
export const STORAGE_TRPC_ENDPOINT = "/api/v1/trpc";

type CharacterOrder = {
  position?: number;
  chatFolders?: {
    id: string;
    name?: string;
    color?: string;
    folded?: boolean;
  }[];
};
export type CharacterCreate = CharacterUpdate & CharacterOrder;
export type GroupCreate = GroupChatUpdate & CharacterOrder;
export type ChatCreate = ChatUpdate;
export type MessageCreate = Partial<MessageFields> & {
  role: MessageFields["role"];
  data: string;
  id?: string;
  position?: number;
};
export type MessageWrite = {
  chatId: string;
  id: string;
  position: number;
  data: Partial<MessageFields>;
};
export type MessageRemoval = { chatId: string; ids: string[] };

const id = z.string().min(1);
export const storageEntrySchema = z.strictObject({
  key: z.string(),
  value: z.string(),
});
export type StorageEntry = z.infer<typeof storageEntrySchema>;
export const branchRowSchema = z.strictObject({
  chatId: id,
  id,
  parentBranchId: id.nullable(),
  forkMessageId: id.nullable(),
  headMessageId: id.nullable(),
  reason: z.enum(["root", "manual", "reroll"]),
  createdAt: z.number().int(),
});
export const branchLinkSchema = z.strictObject({
  chatId: id,
  messageId: id,
  parentMessageId: id.nullable(),
  originBranchId: id,
});
export const branchGraphWriteSchema = z.strictObject({
  branches: z.array(branchRowSchema),
  activeBranches: z.array(z.strictObject({ chatId: id, branchId: id })),
});
export type BranchGraphWrite = z.infer<typeof branchGraphWriteSchema>;
export type BranchLink = z.infer<typeof branchLinkSchema>;
