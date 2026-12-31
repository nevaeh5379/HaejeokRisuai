import { illustrationSchema } from "../src/illustration.ts";
import { z } from "zod";
import { storedModulePayloadSchema } from "./moduleSchema.ts";
import { presetSchema } from "./presetSchema.ts";

const nullableString = z.string().nullish();
const nullableNumber = z.number().nullish();
const coercibleNumber = z.union([z.number(), z.string()]).nullish();
const coercibleBoolean = z
  .union([z.boolean(), z.number(), z.string()])
  .nullish();
const stringList = z.array(z.string()).nullish();

const loreBookEntrySchema = z.strictObject({
  key: z.string(),
  secondkey: z.string(),
  insertorder: z.number(),
  comment: z.string(),
  content: z.string(),
  mode: z.enum(["multiple", "constant", "normal", "child", "folder"]),
  alwaysActive: z.boolean(),
  selective: z.boolean(),
  extentions: z
    .strictObject({ risu_case_sensitive: z.boolean().optional() })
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

export const characterDataSchema = z.strictObject({
  type: z.enum(["character", "group"]).nullish(),
  chaId: nullableString,
  name: nullableString,
  image: nullableString,
  firstMessage: nullableString,
  desc: nullableString,
  notes: nullableString,
  creatorNotes: nullableString,
  systemPrompt: nullableString,
  postHistoryInstructions: nullableString,
  personality: nullableString,
  scenario: nullableString,
  exampleMessage: nullableString,
  creator: nullableString,
  characterVersion: nullableString,
  nickname: nullableString,
  viewScreen: nullableString,
  realmId: nullableString,
  license: nullableString,
  defaultVariables: nullableString,
  additionalText: nullableString,
  translatorNote: nullableString,
  backgroundHTML: nullableString,
  backgroundCSS: nullableString,
  chatPage: coercibleNumber,
  firstMsgIndex: coercibleNumber,
  creation_date: coercibleNumber,
  modification_date: coercibleNumber,
  lastInteraction: coercibleNumber,
  trashTime: coercibleNumber,
  utilityBot: coercibleBoolean,
  private: coercibleBoolean,
  removedQuotes: coercibleBoolean,
  supaMemory: coercibleBoolean,
  lorePlus: coercibleBoolean,
  inlayViewScreen: coercibleBoolean,
  largePortrait: coercibleBoolean,
  ttsReadOnlyQuoted: coercibleBoolean,
  lowLevelAccess: coercibleBoolean,
  hideChatIcon: coercibleBoolean,
  doNotChangeSeperateModels: coercibleBoolean,
  escapeOutput: coercibleBoolean,
  prebuiltAssetCommand: coercibleBoolean,
  prebuiltAssetStyle: nullableString,
  autoMode: coercibleBoolean,
  useCharacterLore: coercibleBoolean,
  orderByOrder: coercibleBoolean,
  oneAtTime: coercibleBoolean,
  source: stringList,
  alternateGreetings: stringList,
  group_only_greetings: stringList,
  tags: stringList,
  characters: stringList,
  characterTalks: z.array(z.number()).nullish(),
  characterActive: z.array(z.boolean()).nullish(),
  modules: stringList,
  coldStoragedChats: stringList,
  suggestMessages: stringList,
  prebuiltAssetExclude: stringList,
  replaceGlobalNote: nullableString,
  bias: z.array(z.tuple([z.string(), z.number()])).nullish(),
  emotionImages: z.array(z.tuple([z.string(), z.string()])).nullish(),
  sdData: z.array(z.tuple([z.string(), z.string()])).nullish(),
  chatFolders: z
    .array(
      z.strictObject({
        id: z.string(),
        name: z.string().nullish(),
        color: z.string().nullish(),
        folded: z.boolean().nullish(),
      }),
    )
    .nullish(),
  globalLore: z.array(loreBookEntrySchema).nullish(),
  customscript: z
    .array(
      z.strictObject({
        comment: z.string(),
        in: z.string(),
        out: z.string(),
        type: z.string(),
        flag: z.string().optional(),
        ableFlag: z.boolean().optional(),
      }),
    )
    .nullish(),
  triggerscript: z
    .array(
      z.strictObject({
        comment: z.string(),
        type: z.enum([
          "start",
          "manual",
          "output",
          "input",
          "display",
          "request",
        ]),
        conditions: z.array(
          z.strictObject({
            type: z.string(),
            var: z.string().optional(),
            value: z.string().optional(),
            operator: z.string().optional(),
            type2: z.string().optional(),
            depth: z.number().optional(),
            matchType: z.string().optional(),
          }),
        ),
        effect: z.array(
          z.strictObject({
            type: z.string(),
            var: z.string().optional(),
            value: z.string().optional(),
            operator: z.string().optional(),
            valueType: z.string().optional(),
            indent: z.number().optional(),
            code: z.string().optional(),
            inputVar: z.string().optional(),
            outputVar: z.string().optional(),
            prompt: z.string().optional(),
            model: z.string().optional(),
            role: z.string().optional(),
            index: z.string().optional(),
            indexType: z.string().optional(),
            source: z.string().optional(),
            sourceType: z.string().optional(),
            target: z.string().optional(),
            targetType: z.string().optional(),
            result: z.string().optional(),
            resultType: z.string().optional(),
            regex: z.string().optional(),
            regexType: z.string().optional(),
            flags: z.string().optional(),
            flagsType: z.string().optional(),
            replacement: z.string().optional(),
            replacementType: z.string().optional(),
            delimiter: z.string().optional(),
            delimiterType: z.string().optional(),
            search: z.string().optional(),
            searchType: z.string().optional(),
            start: z.string().optional(),
            startType: z.string().optional(),
            end: z.string().optional(),
            endType: z.string().optional(),
            command: z.string().optional(),
            alertType: z.string().optional(),
            message: z.string().optional(),
            messageType: z.string().optional(),
            name: z.string().optional(),
            nameType: z.string().optional(),
          }),
        ),
        lowLevelAccess: z.boolean().optional(),
      }),
    )
    .nullish(),
  additionalAssets: z
    .array(z.tuple([z.string(), z.string(), z.string()]))
    .nullish(),
  ccAssets: z
    .array(
      z.strictObject({
        type: z.string(),
        uri: z.string(),
        name: z.string(),
        ext: z.string(),
      }),
    )
    .nullish(),
  depth_prompt: z
    .strictObject({
      depth: z.number(),
      prompt: z.string(),
    })
    .nullish(),
  ttsMode: nullableString,
  ttsSpeech: nullableString,
  oaiVoice: nullableString,
  virtualscript: nullableString,
  detailsLoaded: coercibleBoolean,
});
export type SqlCharacterData = z.infer<typeof characterDataSchema>;

export const chatDataSchema = z.strictObject({
  characterId: nullableString,
  position: nullableNumber,
  lastDate: coercibleNumber,
  activeBranchId: nullableString,
  globalAuthorNoteId: nullableString,
  id: nullableString,
  name: nullableString,
  note: nullableString,
  sdData: nullableString,
  supaMemoryData: nullableString,
  lastMemory: nullableString,
  bindedPersona: nullableString,
  folderId: nullableString,
  activeBtwSessionId: nullableString,
  fmIndex: coercibleNumber,
  isStreaming: coercibleBoolean,
  useLocallySetGlobalVariables: coercibleBoolean,
  onboardingDone: coercibleBoolean,
  activeStreamingDisplayOptimizationMode: z
    .enum(["off", "balanced", "strong"])
    .nullish(),
  suggestMessages: stringList,
  modules: stringList,
  localLore: z.array(loreBookEntrySchema).nullish(),
  scriptstate: z
    .record(
      z.string(),
      z.union([z.string(), z.number(), z.boolean(), z.null()]),
    )
    .nullish(),
  GLGlobalVariables: z.record(z.string(), z.string()).nullish(),
  messageOffset: coercibleNumber,
  messageTotal: coercibleNumber,
  messagesLoaded: coercibleBoolean,
  messagesFullyLoaded: coercibleBoolean,
  detailsLoaded: coercibleBoolean,
});
export type SqlChatData = z.infer<typeof chatDataSchema>;

export const messageGenerationInfoSchema = z
  .strictObject({
    model: nullableString,
    generationId: nullableString,
    inputTokens: coercibleNumber,
    outputTokens: coercibleNumber,
    maxContext: coercibleNumber,
    stageTiming: z
      .strictObject({
        stage1: coercibleNumber,
        stage2: coercibleNumber,
        stage3: coercibleNumber,
        stage4: coercibleNumber,
      })
      .nullish(),
  })
  .nullish();

const messagePromptInfoSchema = z
  .strictObject({
    promptName: nullableString,
    promptToggles: z
      .array(z.strictObject({ key: z.string(), value: z.string().nullish() }))
      .nullish(),
  })
  .nullish();

export const messageDataSchema = z.strictObject({
  illustrations: z.array(illustrationSchema).optional(),
  chatId: nullableString,
  role: z.enum(["user", "char"]).nullish(),
  data: nullableString,
  saying: nullableString,
  name: nullableString,
  time: coercibleNumber,
  otherUser: coercibleBoolean,
  isComment: coercibleBoolean,
  disabled: z.union([z.boolean(), z.literal("allBefore")]).nullish(),
  generationInfo: messageGenerationInfoSchema,
  promptInfo: messagePromptInfoSchema,
});
export type SqlMessageData = z.infer<typeof messageDataSchema>;

export const presetDataSchema = z.strictObject({
  ...presetSchema.partial().shape,
  id: z.string().optional(),
  position: z.number().optional(),
  name: z.string().optional(),
  image: z.string().optional(),
  openAIKey: z.string().optional(),
  forceReplaceUrl2: z.string().optional(),
});

export const moduleDataSchema = storedModulePayloadSchema;

export const pluginDataSchema = z.strictObject({
  id: z.string().optional(),
  position: z.number().optional(),
  name: z.string(),
  displayName: z.string().nullish(),
  arguments: z
    .record(
      z.string(),
      z.union([z.literal("int"), z.literal("string"), z.array(z.string())]),
    )
    .nullish(),
  realArg: z.record(z.string(), z.union([z.number(), z.string()])).nullish(),
  version: z
    .union([z.literal(1), z.literal(2), z.literal("2.1"), z.literal("3.0")])
    .nullish(),
  customLink: z
    .array(
      z.strictObject({ link: z.string(), hoverText: z.string().optional() }),
    )
    .nullish(),
  argMeta: z.record(z.string(), z.record(z.string(), z.string())).nullish(),
  versionOfPlugin: z.string().nullish(),
  updateURL: z.string().nullish(),
  enabled: z.boolean().nullish(),
  allowedIPC: z.array(z.string()).nullish(),
});
export type SqlPluginData = z.infer<typeof pluginDataSchema>;
