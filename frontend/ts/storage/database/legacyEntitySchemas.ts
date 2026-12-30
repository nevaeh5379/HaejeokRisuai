import { z } from "zod";
import { triggerscriptSchema } from "../../character/cards/importTriggerSchema";

export const legacyLoreBookSchema = z.strictObject({
  key: z.string().default(""),
  secondkey: z.string().default(""),
  insertorder: z.number().default(0),
  comment: z.string().default(""),
  content: z.string().default(""),
  mode: z
    .enum(["multiple", "constant", "normal", "child", "folder"])
    .default("normal"),
  alwaysActive: z.boolean().default(false),
  selective: z.boolean().default(false),
  extentions: z
    .strictObject({ risu_case_sensitive: z.boolean() })
    .optional(),
  activationPercent: z.number().optional(),
  loreCache: z
    .strictObject({ key: z.string(), data: z.array(z.string()) })
    .optional(),
  useRegex: z.boolean().optional(),
  bookVersion: z.number().optional(),
  id: z.string().optional(),
  folder: z.string().optional(),
});

export const legacyCustomScriptSchema = z.strictObject({
  comment: z.string().default(""),
  in: z.string().default(""),
  out: z.string().default(""),
  type: z.string().default("editdisplay"),
  flag: z.string().optional(),
  ableFlag: z.boolean().optional(),
});

export const legacyMessageSchema = z.strictObject({
  role: z.enum(["user", "char"]).default("user"),
  data: z.string().default(""),
  chatId: z.string().optional(),
});

export const legacyChatSchema = z.strictObject({
  id: z.string().optional(),
  message: z.array(legacyMessageSchema).default(() => []),
  note: z.string().default(""),
  name: z.string().default("New Chat"),
  localLore: z.array(legacyLoreBookSchema).default(() => []),
  sdData: z.string().optional(),
  supaMemoryData: z.string().optional(),
  lastMemory: z.string().optional(),
  suggestMessages: z.array(z.string()).optional(),
  isStreaming: z.boolean().optional(),
  scriptstate: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
    .optional(),
  modules: z.array(z.string()).optional(),
  bindedPersona: z.string().optional(),
  fmIndex: z.number().optional(),
  folderId: z.string().optional(),
  lastDate: z.number().optional(),
  bookmarks: z.array(z.string()).optional(),
  bookmarkNames: z.record(z.string(), z.string()).optional(),
  messageOffset: z.number().optional(),
  messageTotal: z.number().optional(),
  messagesLoaded: z.boolean().optional(),
  messagesFullyLoaded: z.boolean().optional(),
  detailsLoaded: z.boolean().optional(),
});

export const legacyChatFolderSchema = z.strictObject({
  id: z.string().default(""),
  name: z.string().optional(),
  color: z.string().optional(),
  folded: z.boolean().default(false),
});

const stringPairSchema = z.tuple([z.string(), z.string()]);

export const legacyCharacterSchema = z.strictObject({
  type: z.literal("character").optional(),
  name: z.string().default("New Character"),
  image: z.string().optional(),
  firstMessage: z.string().default(""),
  desc: z.string().default(""),
  notes: z.string().default(""),
  chats: z.array(legacyChatSchema).default(() => []),
  chatFolders: z.array(legacyChatFolderSchema).default(() => []),
  chatPage: z.number().default(0),
  viewScreen: z.enum(["emotion", "none", "imggen"]).default("emotion"),
  bias: z.array(z.tuple([z.string(), z.number()])).default(() => []),
  emotionImages: z.array(stringPairSchema).default(() => []),
  globalLore: z.array(legacyLoreBookSchema).default(() => []),
  chaId: z.string().default(""),
  sdData: z.array(stringPairSchema).default(() => []),
  customscript: z.array(legacyCustomScriptSchema).default(() => []),
  triggerscript: z.array(triggerscriptSchema).default(() => []),
  utilityBot: z.boolean().default(false),
  exampleMessage: z.string().default(""),
  creatorNotes: z.string().default(""),
  systemPrompt: z.string().default(""),
  postHistoryInstructions: z.string().default(""),
  alternateGreetings: z.array(z.string()).default(() => []),
  tags: z.array(z.string()).default(() => []),
  creator: z.string().default(""),
  characterVersion: z.string().default(""),
  personality: z.string().default(""),
  scenario: z.string().default(""),
  firstMsgIndex: z.number().default(0),
  replaceGlobalNote: z.string().default(""),
  additionalText: z.string().default(""),
  detailsLoaded: z.boolean().optional(),
});

export const legacyGroupChatSchema = z.strictObject({
  type: z.literal("group"),
  image: z.string().optional(),
  firstMessage: z.string().default(""),
  chats: z.array(legacyChatSchema).default(() => []),
  chatFolders: z.array(legacyChatFolderSchema).default(() => []),
  chatPage: z.number().default(0),
  name: z.string().default("New Group"),
  viewScreen: z.enum(["single", "multiple", "none", "emp"]).default("single"),
  characters: z.array(z.string()).default(() => []),
  characterTalks: z.array(z.number()).default(() => []),
  characterActive: z.array(z.boolean()).default(() => []),
  globalLore: z.array(legacyLoreBookSchema).default(() => []),
  autoMode: z.boolean().default(false),
  useCharacterLore: z.boolean().default(false),
  emotionImages: z.array(stringPairSchema).default(() => []),
  customscript: z.array(legacyCustomScriptSchema).default(() => []),
  chaId: z.string().default(""),
});
