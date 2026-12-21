import { z } from "zod";
import {
  triggerscriptSchema,
} from "../../character/cards/importTriggerSchema";
import {
  defaultArray,
  defaultBoolean,
  defaultNumber,
  defaultPicklist,
  defaultString,
  defaultStringArray,
} from "./normalization/zodDefaults";

export const legacyLoreBookSchema = z.looseObject({
  key: defaultString(),
  secondkey: defaultString(),
  insertorder: defaultNumber(0),
  comment: defaultString(),
  content: defaultString(),
  mode: defaultPicklist(
    ["multiple", "constant", "normal", "child", "folder"],
    "normal",
  ),
  alwaysActive: defaultBoolean(false),
  selective: defaultBoolean(false),
  extentions: z
    .looseObject({ risu_case_sensitive: z.boolean() })
    .optional(),
  activationPercent: z.number().optional(),
  loreCache: z
    .looseObject({ key: z.string(), data: z.array(z.string()) })
    .optional(),
  useRegex: z.boolean().optional(),
  bookVersion: z.number().optional(),
  id: z.string().optional(),
  folder: z.string().optional(),
});

export const legacyCustomScriptSchema = z.looseObject({
  comment: defaultString(),
  in: defaultString(),
  out: defaultString(),
  type: defaultString("editdisplay"),
  flag: z.string().optional(),
  ableFlag: z.boolean().optional(),
});

export const legacyMessageSchema = z.looseObject({
  role: defaultPicklist(["user", "char"], "user"),
  data: defaultString(),
  chatId: z.string().optional(),
});

export const legacyChatSchema = z.looseObject({
  message: defaultArray(legacyMessageSchema),
  note: defaultString(),
  name: defaultString("New Chat"),
  localLore: defaultArray(legacyLoreBookSchema),
});

export const legacyChatFolderSchema = z.looseObject({
  id: defaultString(),
  name: z.string().optional(),
  color: z.string().optional(),
  folded: defaultBoolean(false),
});

const stringPairSchema = z.tuple([z.string(), z.string()]);

export const legacyCharacterSchema = z.looseObject({
  type: z.literal("character").optional(),
  name: defaultString("New Character"),
  image: z.string().optional(),
  firstMessage: defaultString(),
  desc: defaultString(),
  notes: defaultString(),
  chats: defaultArray(legacyChatSchema),
  chatFolders: defaultArray(legacyChatFolderSchema),
  chatPage: defaultNumber(0),
  viewScreen: defaultPicklist(["emotion", "none", "imggen"], "emotion"),
  bias: defaultArray(z.tuple([z.string(), z.number()])),
  emotionImages: defaultArray(stringPairSchema),
  globalLore: defaultArray(legacyLoreBookSchema),
  chaId: defaultString(),
  sdData: defaultArray(stringPairSchema),
  customscript: defaultArray(legacyCustomScriptSchema),
  triggerscript: defaultArray(triggerscriptSchema),
  utilityBot: defaultBoolean(false),
  exampleMessage: defaultString(),
  creatorNotes: defaultString(),
  systemPrompt: defaultString(),
  postHistoryInstructions: defaultString(),
  alternateGreetings: defaultStringArray(),
  tags: defaultStringArray(),
  creator: defaultString(),
  characterVersion: defaultString(),
  personality: defaultString(),
  scenario: defaultString(),
  firstMsgIndex: defaultNumber(0),
  replaceGlobalNote: defaultString(),
  additionalText: defaultString(),
});

export const legacyGroupChatSchema = z.looseObject({
  type: z.literal("group"),
  image: z.string().optional(),
  firstMessage: defaultString(),
  chats: defaultArray(legacyChatSchema),
  chatFolders: defaultArray(legacyChatFolderSchema),
  chatPage: defaultNumber(0),
  name: defaultString("New Group"),
  viewScreen: defaultPicklist(
    ["single", "multiple", "none", "emp"],
    "single",
  ),
  characters: defaultStringArray(),
  characterTalks: defaultArray(z.number()),
  characterActive: defaultArray(z.boolean()),
  globalLore: defaultArray(legacyLoreBookSchema),
  autoMode: defaultBoolean(false),
  useCharacterLore: defaultBoolean(false),
  emotionImages: defaultArray(stringPairSchema),
  customscript: defaultArray(legacyCustomScriptSchema),
  chaId: defaultString(),
});
