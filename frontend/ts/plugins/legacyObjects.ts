import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { GroupChatFields } from "@risuai/protocol/domain/groupChat.ts";
import type { ChatBookmark, ChatFields } from "@risuai/protocol/domain/chat.ts";
import type {
  Message,
  RisuPersona as DomainPersona,
  triggerscript,
} from "@risuai/protocol/domain/database.ts";
import type {
  character,
  groupChat as LegacyGroup,
} from "@risuai/protocol/domain/legacy/character.ts";
import type {
  Chat as LegacyChat,
  Message as LegacyMessage,
} from "@risuai/protocol/domain/legacy/chat.ts";
import type { RisuModule } from "@risuai/protocol/domain/legacy/module.ts";
import type { RisuPersona } from "@risuai/protocol/domain/legacy/persona.ts";
import type { RisuPlugin } from "@risuai/protocol/domain/legacy/plugin.ts";
import type { botPreset } from "@risuai/protocol/domain/legacy/preset.ts";
import type { loreBook } from "@risuai/protocol/domain/legacy/lorebook.ts";
import type { triggerscript as LegacyTrigger } from "@risuai/protocol/domain/legacy/triggers.ts";
import type { RisuModule as DomainModule } from "@risuai/protocol/domain/modules.ts";
import type { PluginMetadata } from "@risuai/protocol/domain/pluginTypes.ts";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";

export type LegacyCharacter = character | LegacyGroup;
export type CharacterSnapshot = LegacyCharacter;

/**
 * Domain chat fields paired with hydrated messages for legacy conversion.
 * Kept strictly at the legacy conversion boundary.
 */
export interface DomainChatSnapshot extends Omit<
  ChatFields,
  "id" | "characterId" | "position"
> {
  id?: string;
  characterId?: string;
  position?: number;
  message: Message[];
}

function legacyMessage(value: Message): LegacyMessage {
  return {
    role: value.role,
    data: value.data,
    saying: value.saying,
    chatId: value.chatId,
    time: value.time,
    generationInfo: value.generationInfo && {
      model: value.generationInfo.model,
      generationId: value.generationInfo.generationId,
      inputTokens: value.generationInfo.inputTokens,
      outputTokens: value.generationInfo.outputTokens,
      maxContext: value.generationInfo.maxContext,
      stageTiming: value.generationInfo.stageTiming && {
        stage1: value.generationInfo.stageTiming.stage1,
        stage2: value.generationInfo.stageTiming.stage2,
        stage3: value.generationInfo.stageTiming.stage3,
        stage4: value.generationInfo.stageTiming.stage4,
      },
    },
    promptInfo: value.promptInfo && {
      promptName: value.promptInfo.promptName,
      promptToggles: value.promptInfo.promptToggles?.map((toggle) => ({
        key: toggle.key,
        value: toggle.value,
      })),
      promptText: value.promptInfo.promptText,
    },
    name: value.name,
    otherUser: value.otherUser,
    disabled: value.disabled,
    isComment: value.isComment,
  };
}

/** Upstream keeps a message id list and a separate name map. */
function toLegacyBookmarks(value?: readonly ChatBookmark[]) {
  return {
    bookmarks: value?.map((bookmark) => bookmark.messageId),
    bookmarkNames:
      value &&
      Object.fromEntries(
        value.map((bookmark) => [bookmark.messageId, bookmark.name ?? ""]),
      ),
  };
}

function fromLegacyBookmarks(
  bookmarks?: readonly string[],
  names?: { [messageId: string]: string },
): ChatBookmark[] | undefined {
  if (!bookmarks) return undefined;
  return bookmarks.map((messageId) => ({
    messageId,
    name: names?.[messageId] || undefined,
  }));
}

/**
 * Extracts string bookmark IDs from a runtime bookmarks value.
 * 런타임 북마크 값에서 문자열 북마크 ID를 추출함.
 *
 * @param bookmarks - Runtime bookmarks value. 런타임 북마크 값.
 * @returns String bookmark IDs. 문자열 북마크 ID들.
 */
function stringBookmarkIds(
  bookmarks: readonly (string | ChatBookmark)[],
): string[] {
  const ids: string[] = [];
  for (const bookmark of bookmarks) {
    if (typeof bookmark === "string") ids.push(bookmark);
  }
  return ids;
}

/**
 * Extracts domain bookmark records from a typed bookmarks array.
 * 타입이 있는 북마크 배열에서 도메인 북마크 레코드를 추출함.
 *
 * @param bookmarks - Typed bookmarks array. 타입이 있는 북마크 배열.
 * @returns Domain bookmark records. 도메인 북마크 레코드들.
 */
function domainBookmarks(
  bookmarks: readonly (string | ChatBookmark)[],
): ChatBookmark[] {
  const result: ChatBookmark[] = [];
  for (const bookmark of bookmarks) {
    if (typeof bookmark !== "string") result.push(bookmark);
  }
  return result;
}

/**
 * Converts either bookmark representation into legacy bookmark fields.
 * 두 가지 북마크 표현을 모두 레거시 북마크 필드로 변환함.
 *
 * @param value - Chat value carrying bookmarks. 북마크를 담은 채팅 값.
 * @returns Legacy bookmark fields. 레거시 북마크 필드.
 */
function legacyBookmarkFields(
  value: DomainChatSnapshot | LegacyChat,
): Pick<LegacyChat, "bookmarks" | "bookmarkNames"> {
  const bookmarks = value.bookmarks;
  if (!bookmarks) return toLegacyBookmarks();
  if (bookmarks.length === 0) return toLegacyBookmarks([]);
  if (typeof bookmarks[0] === "string") {
    return {
      bookmarks: stringBookmarkIds(bookmarks),
      bookmarkNames: "bookmarkNames" in value ? value.bookmarkNames : undefined,
    };
  }
  return toLegacyBookmarks(domainBookmarks(bookmarks));
}

function legacyChat(
  value: DomainChatSnapshot | LegacyChat,
  messages = value.message.map(legacyMessage),
): LegacyChat {
  const bookmarkFields = legacyBookmarkFields(value);
  return {
    message: messages,
    note: value.note,
    name: value.name,
    localLore: value.localLore.map(legacyLorebook),
    sdData: value.sdData,
    supaMemoryData: value.supaMemoryData,
    hypaV2Data: value.hypaV2Data,
    lastMemory: value.lastMemory,
    suggestMessages: value.suggestMessages,
    isStreaming: value.isStreaming,
    activeStreamingDisplayOptimizationMode:
      value.activeStreamingDisplayOptimizationMode,
    scriptstate: value.scriptstate,
    modules: value.modules,
    id: value.id,
    bindedPersona: value.bindedPersona,
    fmIndex: value.fmIndex,
    hypaV3Data: value.hypaV3Data,
    folderId: value.folderId,
    lastDate: value.lastDate,
    ...bookmarkFields,
    useLocallySetGlobalVariables: value.useLocallySetGlobalVariables,
    GLGlobalVariables: value.GLGlobalVariables,
    onboardingDone: value.onboardingDone,
  };
}

function legacyCharacter(
  value: character,
  chats = value.chats.map((chat) => legacyChat(chat)),
  triggers = value.triggerscript.map(legacyTrigger),
): character {
  return {
    type: value.type,
    name: value.name,
    image: value.image,
    firstMessage: value.firstMessage,
    desc: value.desc,
    notes: value.notes,
    chats,
    chatFolders: value.chatFolders,
    chatPage: value.chatPage,
    viewScreen: value.viewScreen,
    bias: value.bias,
    emotionImages: value.emotionImages,
    globalLore: value.globalLore.map(legacyLorebook),
    chaId: value.chaId,
    sdData: value.sdData,
    newGenData: value.newGenData,
    customscript: value.customscript,
    triggerscript: triggers,
    utilityBot: value.utilityBot,
    exampleMessage: value.exampleMessage,
    removedQuotes: value.removedQuotes,
    creatorNotes: value.creatorNotes,
    systemPrompt: value.systemPrompt,
    postHistoryInstructions: value.postHistoryInstructions,
    alternateGreetings: value.alternateGreetings,
    tags: value.tags,
    creator: value.creator,
    characterVersion: value.characterVersion,
    personality: value.personality,
    scenario: value.scenario,
    firstMsgIndex: value.firstMsgIndex,
    loreSettings: value.loreSettings,
    loreExt: value.loreExt,
    additionalData: value.additionalData,
    ttsMode: value.ttsMode,
    ttsSpeech: value.ttsSpeech,
    voicevoxConfig: value.voicevoxConfig,
    naittsConfig: value.naittsConfig,
    gptSoVitsConfig: value.gptSoVitsConfig,
    fishSpeechConfig: value.fishSpeechConfig,
    supaMemory: value.supaMemory,
    additionalAssets: value.additionalAssets,
    ttsReadOnlyQuoted: value.ttsReadOnlyQuoted,
    replaceGlobalNote: value.replaceGlobalNote,
    ...legacyCharacterSecondary(value),
  };
}

function legacyCharacterSecondary(value: character) {
  return {
    backgroundHTML: value.backgroundHTML,
    reloadKeys: value.reloadKeys,
    backgroundCSS: value.backgroundCSS,
    license: value.license,
    private: value.private,
    additionalText: value.additionalText,
    oaiVoice: value.oaiVoice,
    oaiTTSConfig: value.oaiTTSConfig,
    virtualscript: value.virtualscript,
    scriptstate: value.scriptstate,
    depth_prompt: value.depth_prompt,
    extentions: value.extentions,
    largePortrait: value.largePortrait,
    lorePlus: value.lorePlus,
    inlayViewScreen: value.inlayViewScreen,
    hfTTS: value.hfTTS,
    vits: value.vits,
    realmId: value.realmId,
    imported: value.imported,
    trashTime: value.trashTime,
    nickname: value.nickname,
    source: value.source,
    group_only_greetings: value.group_only_greetings,
    creation_date: value.creation_date,
    modification_date: value.modification_date,
    ccAssets: value.ccAssets,
    defaultVariables: value.defaultVariables,
    onboarding: value.onboarding,
    lowLevelAccess: value.lowLevelAccess,
    hideChatIcon: value.hideChatIcon,
    lastInteraction: value.lastInteraction,
    translatorNote: value.translatorNote,
    doNotChangeSeperateModels: value.doNotChangeSeperateModels,
    escapeOutput: value.escapeOutput,
    prebuiltAssetCommand: value.prebuiltAssetCommand,
    prebuiltAssetStyle: value.prebuiltAssetStyle,
    prebuiltAssetExclude: value.prebuiltAssetExclude,
    modules: value.modules,
    moduleNamespace: value.moduleNamespace,
    coldstorage: value.coldstorage,
    coldStoragedChats: value.coldStoragedChats,
    customModuleToggle: value.customModuleToggle,
  };
}

function legacyGroup(
  value: LegacyGroup,
  chats = value.chats.map((chat) => legacyChat(chat)),
): LegacyGroup {
  return {
    type: value.type,
    image: value.image,
    firstMessage: value.firstMessage,
    chats,
    chatFolders: value.chatFolders,
    chatPage: value.chatPage,
    name: value.name,
    viewScreen: value.viewScreen,
    characters: value.characters,
    characterTalks: value.characterTalks,
    characterActive: value.characterActive,
    globalLore: value.globalLore.map(legacyLorebook),
    autoMode: value.autoMode,
    useCharacterLore: value.useCharacterLore,
    emotionImages: value.emotionImages,
    customscript: value.customscript,
    chaId: value.chaId,
    alternateGreetings: value.alternateGreetings,
    creatorNotes: value.creatorNotes,
    removedQuotes: value.removedQuotes,
    firstMsgIndex: value.firstMsgIndex,
    loreSettings: value.loreSettings,
    supaMemory: value.supaMemory,
    ttsMode: value.ttsMode,
    suggestMessages: value.suggestMessages,
    orderByOrder: value.orderByOrder,
    backgroundHTML: value.backgroundHTML,
    reloadKeys: value.reloadKeys,
    backgroundCSS: value.backgroundCSS,
    oneAtTime: value.oneAtTime,
    virtualscript: value.virtualscript,
    lorePlus: value.lorePlus,
    ...legacyGroupSecondary(value),
  };
}

function legacyGroupSecondary(value: LegacyGroup) {
  return {
    trashTime: value.trashTime,
    nickname: value.nickname,
    defaultVariables: value.defaultVariables,
    lowLevelAccess: value.lowLevelAccess,
    hideChatIcon: value.hideChatIcon,
    lastInteraction: value.lastInteraction,
    voicevoxConfig: value.voicevoxConfig,
    ttsSpeech: value.ttsSpeech,
    naittsConfig: value.naittsConfig,
    oaiVoice: value.oaiVoice,
    oaiTTSConfig: value.oaiTTSConfig,
    hfTTS: value.hfTTS,
    vits: value.vits,
    gptSoVitsConfig: value.gptSoVitsConfig,
    fishSpeechConfig: value.fishSpeechConfig,
    ttsReadOnlyQuoted: value.ttsReadOnlyQuoted,
    exampleMessage: value.exampleMessage,
    systemPrompt: value.systemPrompt,
    replaceGlobalNote: value.replaceGlobalNote,
    additionalText: value.additionalText,
    personality: value.personality,
    scenario: value.scenario,
    translatorNote: value.translatorNote,
    additionalData: value.additionalData,
    depth_prompt: value.depth_prompt,
    additionalAssets: value.additionalAssets,
    utilityBot: value.utilityBot,
    license: value.license,
    realmId: value.realmId,
    prebuiltAssetCommand: value.prebuiltAssetCommand,
    prebuiltAssetStyle: value.prebuiltAssetStyle,
    prebuiltAssetExclude: value.prebuiltAssetExclude,
    modules: value.modules,
    coldstorage: value.coldstorage,
    coldStoragedChats: value.coldStoragedChats,
  };
}

function legacyModule(
  value: DomainModule,
  triggers = value.trigger?.map(legacyTrigger),
): RisuModule {
  return {
    name: value.name,
    description: value.description,
    lorebook: value.lorebook?.map(legacyLorebook),
    regex: value.regex,
    cjs: value.cjs,
    trigger: triggers,
    id: value.id,
    lowLevelAccess: value.lowLevelAccess,
    hideIcon: value.hideIcon,
    backgroundEmbedding: value.backgroundEmbedding,
    assets: value.assets,
    namespace: value.namespace,
    customModuleToggle: value.customModuleToggle,
    mcp: value.mcp && { url: value.mcp.url },
    icon: value.icon,
  };
}

function legacyPersona(
  value: DomainPersona,
  embeddedModule = value.embeddedModule && legacyModule(value.embeddedModule),
): RisuPersona {
  return {
    personaPrompt: value.personaPrompt,
    name: value.name,
    icon: value.icon,
    largePortrait: value.largePortrait,
    id: value.id,
    note: value.note,
    embeddedModule,
  };
}

function legacyPreset(value: PresetFields): botPreset {
  return {
    name: value.name,
    apiType: value.apiType,
    localNetworkMode: value.localNetworkMode,
    localNetworkTimeoutSec: value.localNetworkTimeoutSec,
    mainPrompt: value.mainPrompt,
    jailbreak: value.jailbreak,
    globalNote: value.globalNote,
    temperature: value.temperature,
    maxContext: value.maxContext,
    maxResponse: value.maxResponse,
    frequencyPenalty: value.frequencyPenalty,
    PresensePenalty: value.PresensePenalty,
    formatingOrder: value.formatingOrder,
    aiModel: value.aiModel,
    subModel: value.subModel,
    currentPluginProvider: value.currentPluginProvider,
    textgenWebUIStreamURL: value.textgenWebUIStreamURL,
    textgenWebUIBlockingURL: value.textgenWebUIBlockingURL,
    forceReplaceUrl: value.forceReplaceUrl,
    promptPreprocess: value.promptPreprocess,
    bias: value.bias,
    proxyRequestModel: value.proxyRequestModel,
    openrouterRequestModel: value.openrouterRequestModel,
    proxyKey: value.proxyKey,
    ooba: value.ooba,
    ainconfig: value.ainconfig,
    koboldURL: value.koboldURL,
    NAISettings: value.NAISettings,
    autoSuggestPrompt: value.autoSuggestPrompt,
    autoSuggestPrefix: value.autoSuggestPrefix,
    autoSuggestClean: value.autoSuggestClean,
    promptTemplate: value.promptTemplate ?? undefined,
    NAIadventure: value.NAIadventure,
    NAIappendName: value.NAIappendName,
    localStopStrings: value.localStopStrings,
    customProxyRequestModel: value.customProxyRequestModel,
    reverseProxyOobaArgs: value.reverseProxyOobaArgs,
    top_p: value.top_p,
    promptSettings: value.promptSettings,
    repetition_penalty: value.repetition_penalty,
    min_p: value.min_p,
    top_a: value.top_a,
    openrouterProvider: value.openrouterProvider,
    useInstructPrompt: value.useInstructPrompt,
    customPromptTemplateToggle: value.customPromptTemplateToggle,
    ...legacyPresetSecondary(value),
  };
}

function legacyPresetSecondary(value: PresetFields) {
  return {
    templateDefaultVariables: value.templateDefaultVariables,
    moduleIntergration: value.moduleIntergration,
    top_k: value.top_k,
    instructChatTemplate: value.instructChatTemplate,
    JinjaTemplate: value.JinjaTemplate,
    jsonSchemaEnabled: value.jsonSchemaEnabled,
    jsonSchema: value.jsonSchema,
    strictJsonSchema: value.strictJsonSchema,
    extractJson: value.extractJson,
    groupTemplate: value.groupTemplate,
    groupOtherBotRole: value.groupOtherBotRole,
    seperateParametersEnabled: value.seperateParametersEnabled,
    seperateParameters: value.seperateParameters,
    customAPIFormat: value.customAPIFormat,
    systemContentReplacement: value.systemContentReplacement,
    systemRoleReplacement: value.systemRoleReplacement,
    enableCustomFlags: value.enableCustomFlags,
    customFlags: value.customFlags,
    image: value.image,
    regex: value.regex,
    reasonEffort: value.reasonEffort,
    thinkingTokens: value.thinkingTokens ?? undefined,
    thinkingType: value.thinkingType,
    deepseekThinkingType: value.deepseekThinkingType,
    adaptiveThinkingEffort: value.adaptiveThinkingEffort,
    deepseekReasoningEffort: value.deepseekReasoningEffort,
    outputImageModal: value.outputImageModal,
    seperateModelsForAxModels: value.seperateModelsForAxModels,
    seperateModels: value.seperateModels,
    modelTools: value.modelTools,
    fallbackModels: value.fallbackModels,
    fallbackWhenBlankResponse: value.fallbackWhenBlankResponse,
    verbosity: value.verbosity,
    dynamicOutput: value.dynamicOutput,
  };
}

function legacyLorebook(value: loreBook): loreBook {
  return {
    key: value.key,
    secondkey: value.secondkey,
    insertorder: value.insertorder,
    comment: value.comment,
    content: value.content,
    mode: value.mode,
    alwaysActive: value.alwaysActive,
    selective: value.selective,
    extentions: value.extentions && {
      risu_case_sensitive: value.extentions.risu_case_sensitive,
    },
    activationPercent: value.activationPercent,
    loreCache: value.loreCache && {
      key: value.loreCache.key,
      data: value.loreCache.data,
    },
    useRegex: value.useRegex,
    bookVersion: value.bookVersion,
    id: value.id,
    folder: value.folder,
  };
}

function legacyPlugin(value: PluginMetadata & { script: string }): RisuPlugin {
  return {
    name: value.name,
    displayName: value.displayName,
    script: value.script,
    arguments: value.arguments,
    realArg: value.realArg,
    version: value.version,
    customLink: value.customLink.map((link) => ({
      link: link.link,
      hoverText: link.hoverText,
    })),
    argMeta: value.argMeta,
    versionOfPlugin: value.versionOfPlugin,
    updateURL: value.updateURL,
    enabled: value.enabled,
    allowedIPC: value.allowedIPC,
  };
}

function legacyTrigger(value: triggerscript): LegacyTrigger {
  return {
    comment: value.comment,
    type: value.type,
    conditions: value.conditions,
    effect: value.effect,
    lowLevelAccess: value.lowLevelAccess,
  };
}

/**
 * Builds a legacy Plugin V3 message object without deep cloning.
 * 깊은 복제 없이 레거시 Plugin V3 메시지 객체를 생성함.
 *
 * @param value - Domain message from SQL storage. SQL 저장소의 도메인 메시지.
 * @returns Legacy message object. 레거시 메시지 객체.
 */
export function buildLegacyMessage(value: Message): LegacyMessage {
  return legacyMessage(value);
}
export function toLegacyMessage(value: Message): LegacyMessage {
  return structuredClone(legacyMessage(value));
}
/**
 * Builds a legacy Plugin V3 chat object without deep cloning.
 * 깊은 복제 없이 레거시 Plugin V3 채팅 객체를 생성함.
 *
 * @param value - Chat fields from SQL storage. SQL 저장소의 채팅 필드.
 * @param messages - Ordered messages belonging to the chat. 채팅에 속한 정렬된 메시지 목록.
 * @returns Legacy chat object. 레거시 채팅 객체.
 */
export function buildLegacyChat(
  value: ChatFields,
  messages: readonly Message[],
): LegacyChat {
  return legacyChat({ ...value, message: [...messages] });
}
/**
 * Builds a legacy Plugin V3 chat object from a domain chat snapshot without
 * deep cloning.
 * 도메인 채팅 스냅샷으로부터 깊은 복제 없이 레거시 Plugin V3 채팅 객체를 생성함.
 *
 * @param value - Domain chat snapshot. 도메인 채팅 스냅샷.
 * @returns Legacy chat object. 레거시 채팅 객체.
 */
export function buildLegacyChatSnapshot(value: DomainChatSnapshot): LegacyChat {
  return legacyChat(value);
}
export function toLegacyChat(
  value: ChatFields,
  messages: readonly Message[],
): LegacyChat {
  return toLegacyChatSnapshot({ ...value, message: [...messages] });
}
export function toLegacyChatSnapshot(value: DomainChatSnapshot): LegacyChat {
  return structuredClone(legacyChat(value));
}
/**
 * Builds a legacy Plugin V3 character object from already-converted legacy chats
 * without re-mapping messages or deep cloning.
 * 이미 변환된 레거시 채팅 목록으로부터 메시지 재매핑이나 깊은 복제 없이
 * 레거시 Plugin V3 캐릭터 객체를 생성함.
 *
 * @param value - Character fields from SQL storage. SQL 저장소의 캐릭터 필드.
 * @param chats - Pre-converted legacy chats. 미리 변환된 레거시 채팅 목록.
 * @param chatFolders - Chat folders owned by this character. 이 캐릭터가 소유한 채팅 폴더 목록.
 * @param chatPage - Active chat page index. 활성 채팅 페이지 인덱스.
 * @returns Legacy character object. 레거시 캐릭터 객체.
 */
export function buildLegacyCharacter(
  value: CharacterFields,
  chats: LegacyChat[],
  chatFolders: character["chatFolders"],
  chatPage: number,
): character {
  return legacyCharacter({ ...value, chats, chatFolders, chatPage }, chats);
}
export function toLegacyCharacter(
  value: CharacterFields,
  chats: readonly LegacyChat[],
  chatFolders: character["chatFolders"],
  chatPage: number,
): character {
  return structuredClone(
    legacyCharacter({ ...value, chats: [...chats], chatFolders, chatPage }),
  );
}
/**
 * Builds a legacy Plugin V3 group chat object from already-converted legacy
 * chats without re-mapping messages or deep cloning.
 * 이미 변환된 레거시 채팅 목록으로부터 메시지 재매핑이나 깊은 복제 없이
 * 레거시 Plugin V3 그룹 채팅 객체를 생성함.
 *
 * @param value - Group chat fields from SQL storage. SQL 저장소의 그룹 채팅 필드.
 * @param chats - Pre-converted legacy chats. 미리 변환된 레거시 채팅 목록.
 * @param chatFolders - Chat folders owned by this group. 이 그룹이 소유한 채팅 폴더 목록.
 * @param chatPage - Active chat page index. 활성 채팅 페이지 인덱스.
 * @returns Legacy group chat object. 레거시 그룹 채팅 객체.
 */
export function buildLegacyGroup(
  value: GroupChatFields,
  chats: LegacyChat[],
  chatFolders: LegacyGroup["chatFolders"],
  chatPage: number,
): LegacyGroup {
  return legacyGroup({ ...value, chats, chatFolders, chatPage }, chats);
}
/**
 * Converts a SQL `GroupChatFields` record plus its chats and folders into a legacy
 * Plugin V3 `groupChat` object.
 * SQL `GroupChatFields` 레코드와 채팅·폴더 목록을 레거시 Plugin V3 `groupChat` 객체로 변환함.
 *
 * @param value - Group chat domain fields. 그룹 채팅 도메인 필드.
 * @param chats - Legacy chats owned by this group. 이 그룹이 소유한 레거시 채팅 목록.
 * @param chatFolders - Chat folders owned by this group. 이 그룹이 소유한 채팅 폴더 목록.
 * @param chatPage - Active chat page index. 활성 채팅 페이지 인덱스.
 * @returns Cloned legacy group chat object. 복제된 레거시 그룹 채팅 객체.
 */
export function toLegacyGroup(
  value: GroupChatFields,
  chats: readonly LegacyChat[],
  chatFolders: LegacyGroup["chatFolders"],
  chatPage: number,
): LegacyGroup {
  return structuredClone(
    legacyGroup({ ...value, chats: [...chats], chatFolders, chatPage }),
  );
}
export function toLegacyCharacterSnapshot(
  value: CharacterSnapshot,
): LegacyCharacter {
  return structuredClone(
    value.type === "group" ? legacyGroup(value) : legacyCharacter(value),
  );
}
export function toLegacyModule(value: DomainModule): RisuModule {
  return structuredClone(legacyModule(value));
}
export function toLegacyPersona(value: DomainPersona): RisuPersona {
  return structuredClone(legacyPersona(value));
}
export function toLegacyPreset(value: PresetFields): botPreset {
  return structuredClone(legacyPreset(value));
}
export function toLegacyLorebook(value: loreBook): loreBook {
  return structuredClone(legacyLorebook(value));
}
export function toLegacyPlugin(
  value: PluginMetadata,
  script: string,
): RisuPlugin {
  return structuredClone(legacyPlugin({ ...value, script }));
}

function applyMessage(value: LegacyMessage, current?: Message): Message {
  return { ...current, ...legacyMessage(value) };
}
function applyChat(
  value: LegacyChat,
  current?: DomainChatSnapshot,
): DomainChatSnapshot {
  const messages = new Map(
    current?.message.map((message) => [message.chatId, message]),
  );
  const nextMessages = value.message.map((message) =>
    applyMessage(
      message,
      message.chatId ? messages.get(message.chatId) : undefined,
    ),
  );
  const legacy = { ...legacyChat(value, nextMessages) };
  delete legacy.bookmarks;
  delete legacy.bookmarkNames;
  return {
    ...current,
    ...legacy,
    message: nextMessages,
    bookmarks: fromLegacyBookmarks(value.bookmarks, value.bookmarkNames),
  };
}
/**
 * Finds the stored trigger an incoming trigger should merge into.
 * 들어온 트리거가 병합될 저장된 트리거를 찾음.
 *
 * @param matching - Triggers with the same comment and type. 댓글과 유형이
 * 동일한 트리거들.
 * @param current - Stored triggers. 저장된 트리거들.
 * @param index - Incoming trigger index. 들어온 트리거 인덱스.
 * @param value - Incoming trigger. 들어온 트리거.
 * @returns Matching stored trigger, or `undefined`. 일치하는 저장된 트리거이거나
 * `undefined`.
 */
function previousTrigger(
  matching: readonly triggerscript[],
  current: readonly triggerscript[],
  index: number,
  value: LegacyTrigger,
): triggerscript | undefined {
  if (matching.length === 1) return matching[0];
  if (
    index < current.length &&
    current[index].comment === value.comment &&
    current[index].type === value.type
  ) {
    return current[index];
  }
  return undefined;
}

function applyTriggers(
  values: readonly LegacyTrigger[],
  current: readonly triggerscript[] = [],
): triggerscript[] {
  return values.map((value, index) => {
    const matching = current.filter(
      (trigger) =>
        trigger.comment === value.comment && trigger.type === value.type,
    );
    return {
      ...previousTrigger(matching, current, index, value),
      ...legacyTrigger(value),
    };
  });
}
function applyModule(value: RisuModule, current?: DomainModule): DomainModule {
  return {
    ...current,
    ...legacyModule(
      value,
      value.trigger && applyTriggers(value.trigger, current?.trigger),
    ),
  };
}
export function fromLegacyMessage(
  value: LegacyMessage,
  current?: Message,
): Message {
  return structuredClone(applyMessage(value, current));
}
export function fromLegacyChat(
  value: LegacyChat,
  current?: DomainChatSnapshot,
): DomainChatSnapshot {
  return structuredClone(applyChat(value, current));
}
/**
 * Indexes current chats by ID for merging incoming chats.
 * 들어온 채팅 병합을 위해 현재 채팅을 ID로 인덱싱함.
 *
 * @param current - Current character snapshot, if any. 현재 캐릭터 스냅샷이
 * 있으면 그 스냅샷.
 * @returns Map from chat ID to current chat. 채팅 ID에서 현재 채팅으로의 맵.
 */
function indexChatsById(
  current: CharacterSnapshot | undefined,
): Map<string, LegacyChat> {
  const chats = new Map<string, LegacyChat>();
  for (const chat of current?.chats ?? []) {
    if (chat.id) chats.set(chat.id, chat);
  }
  return chats;
}

/**
 * Merges incoming chats against current chats by ID.
 * ID 기준으로 들어온 채팅을 현재 채팅과 병합함.
 *
 * @param value - Incoming legacy character. 들어온 레거시 캐릭터.
 * @param chatsById - Current chats indexed by ID. ID로 인덱싱된 현재 채팅들.
 * @returns Merged legacy chats. 병합된 레거시 채팅들.
 */
function mergeIncomingChats(
  value: LegacyCharacter,
  chatsById: Map<string, LegacyChat>,
): LegacyChat[] {
  return value.chats.map((chat) => {
    const existing = chat.id ? chatsById.get(chat.id) : undefined;
    const merged = applyChat(
      chat,
      existing
        ? {
            ...existing,
            bookmarks: fromLegacyBookmarks(
              existing.bookmarks,
              existing.bookmarkNames,
            ),
          }
        : undefined,
    );
    return legacyChat(merged, merged.message);
  });
}

/**
 * Builds a merged legacy group character.
 * 병합된 레거시 그룹 캐릭터를 만듦.
 *
 * @param value - Incoming group character. 들어온 그룹 캐릭터.
 * @param current - Current snapshot, if any. 현재 스냅샷이 있으면 그 스냅샷.
 * @param nextChats - Merged chats. 병합된 채팅들.
 * @returns Merged group character. 병합된 그룹 캐릭터.
 */
function buildMergedGroup(
  value: LegacyGroup,
  current: CharacterSnapshot | undefined,
  nextChats: LegacyChat[],
): LegacyGroup {
  return {
    ...(current?.type === "group" ? current : undefined),
    ...legacyGroup(value, nextChats),
  };
}

/**
 * Builds a merged legacy single character.
 * 병합된 레거시 단일 캐릭터를 만듦.
 *
 * @param value - Incoming character. 들어온 캐릭터.
 * @param current - Current snapshot, if any. 현재 스냅샷이 있으면 그 스냅샷.
 * @param nextChats - Merged chats. 병합된 채팅들.
 * @returns Merged character. 병합된 캐릭터.
 */
function buildMergedCharacter(
  value: character,
  current: CharacterSnapshot | undefined,
  nextChats: LegacyChat[],
): character {
  return {
    ...(current?.type !== "group" ? current : undefined),
    ...legacyCharacter(
      value,
      nextChats,
      applyTriggers(
        value.triggerscript,
        current?.type !== "group" ? current?.triggerscript : undefined,
      ),
    ),
  };
}

export function fromLegacyCharacter(
  value: LegacyCharacter,
  current?: CharacterSnapshot,
): CharacterSnapshot {
  const nextChats = mergeIncomingChats(value, indexChatsById(current));
  return structuredClone(
    value.type === "group"
      ? buildMergedGroup(value, current, nextChats)
      : buildMergedCharacter(value, current, nextChats),
  );
}
export function fromLegacyModule(
  value: RisuModule,
  current?: DomainModule,
): DomainModule {
  return structuredClone(applyModule(value, current));
}
export function fromLegacyPersona(
  value: RisuPersona,
  current?: DomainPersona,
): DomainPersona {
  return structuredClone({
    ...current,
    ...legacyPersona(
      value,
      value.embeddedModule &&
        applyModule(value.embeddedModule, current?.embeddedModule),
    ),
  });
}
