// Concrete attribute-row builders shared by the relational splitters.
// 관계형 분해기가 공유하는 구체 속성 행 생성기.

import type {
  CharacterFields,
} from "../../../shared/protocol/domain/character.ts";
import type { ChatFields } from "../../../shared/protocol/domain/chat.ts";
import type { GroupChatFields } from "../../../shared/protocol/domain/groupChat.ts";
import type { MessageFields } from "../../../shared/protocol/domain/message.ts";
import type {
  CharacterAttributeKey,
  CharacterAttributeValueRow,
  ChatAttributeKey,
  ChatAttributeValueRow,
  GroupAttributeKey,
  MessageAttributeValueRow,
} from "../relationalRows.ts";

/** Partial character/group document consumed by the attribute builders. 속성 생성기가 소비하는 부분 캐릭터·그룹 문서. */
export type CharacterAttributeSource = Partial<
  Pick<CharacterFields, CharacterAttributeKey>
> &
  Partial<Pick<GroupChatFields, GroupAttributeKey>>;

/** Partial chat document consumed by the attribute builders. 속성 생성기가 소비하는 부분 채팅 문서. */
export type ChatAttributeSource = Partial<
  Pick<ChatFields, ChatAttributeKey>
>;

type CharacterAttributeBuilderMap = {
  [K in CharacterAttributeKey]: (
    data: CharacterAttributeSource,
  ) => { key: K; value: NonNullable<CharacterFields[K]> } | null;
} & {
  [K in Exclude<GroupAttributeKey, CharacterAttributeKey>]: (
    data: CharacterAttributeSource,
  ) => { key: K; value: NonNullable<GroupChatFields[K]> } | null;
};

const CHARACTER_ATTRIBUTE_BUILDERS: CharacterAttributeBuilderMap = {
  illustration: (data) =>
    data.illustration === undefined
      ? null
      : { key: "illustration", value: data.illustration },
  newGenData: (data) =>
    data.newGenData === undefined
      ? null
      : { key: "newGenData", value: data.newGenData },
  removedQuotes: (data) =>
    data.removedQuotes === undefined
      ? null
      : { key: "removedQuotes", value: data.removedQuotes },
  loreSettings: (data) =>
    data.loreSettings === undefined
      ? null
      : { key: "loreSettings", value: data.loreSettings },
  loreExt: (data) =>
    data.loreExt === undefined
      ? null
      : { key: "loreExt", value: data.loreExt },
  additionalData: (data) =>
    data.additionalData === undefined
      ? null
      : { key: "additionalData", value: data.additionalData },
  ttsMode: (data) =>
    data.ttsMode === undefined
      ? null
      : { key: "ttsMode", value: data.ttsMode },
  ttsSpeech: (data) =>
    data.ttsSpeech === undefined
      ? null
      : { key: "ttsSpeech", value: data.ttsSpeech },
  voicevoxConfig: (data) =>
    data.voicevoxConfig === undefined
      ? null
      : { key: "voicevoxConfig", value: data.voicevoxConfig },
  naittsConfig: (data) =>
    data.naittsConfig === undefined
      ? null
      : { key: "naittsConfig", value: data.naittsConfig },
  gptSoVitsConfig: (data) =>
    data.gptSoVitsConfig === undefined
      ? null
      : { key: "gptSoVitsConfig", value: data.gptSoVitsConfig },
  fishSpeechConfig: (data) =>
    data.fishSpeechConfig === undefined
      ? null
      : { key: "fishSpeechConfig", value: data.fishSpeechConfig },
  supaMemory: (data) =>
    data.supaMemory === undefined
      ? null
      : { key: "supaMemory", value: data.supaMemory },
  additionalAssetFolders: (data) =>
    data.additionalAssetFolders === undefined
      ? null
      : { key: "additionalAssetFolders", value: data.additionalAssetFolders },
  additionalAssetFolderAssignments: (data) =>
    data.additionalAssetFolderAssignments === undefined
      ? null
      : {
          key: "additionalAssetFolderAssignments",
          value: data.additionalAssetFolderAssignments,
        },
  ttsReadOnlyQuoted: (data) =>
    data.ttsReadOnlyQuoted === undefined
      ? null
      : { key: "ttsReadOnlyQuoted", value: data.ttsReadOnlyQuoted },
  replaceGlobalNote: (data) =>
    data.replaceGlobalNote === undefined
      ? null
      : { key: "replaceGlobalNote", value: data.replaceGlobalNote },
  reloadKeys: (data) =>
    data.reloadKeys === undefined
      ? null
      : { key: "reloadKeys", value: data.reloadKeys },
  oaiVoice: (data) =>
    data.oaiVoice === undefined
      ? null
      : { key: "oaiVoice", value: data.oaiVoice },
  oaiTTSConfig: (data) =>
    data.oaiTTSConfig === undefined
      ? null
      : { key: "oaiTTSConfig", value: data.oaiTTSConfig },
  virtualscript: (data) =>
    data.virtualscript === undefined
      ? null
      : { key: "virtualscript", value: data.virtualscript },
  scriptstate: (data) =>
    data.scriptstate === undefined
      ? null
      : { key: "scriptstate", value: data.scriptstate },
  depth_prompt: (data) =>
    data.depth_prompt === undefined
      ? null
      : { key: "depth_prompt", value: data.depth_prompt },
  extentions: (data) =>
    data.extentions === undefined
      ? null
      : { key: "extentions", value: data.extentions },
  largePortrait: (data) =>
    data.largePortrait === undefined
      ? null
      : { key: "largePortrait", value: data.largePortrait },
  lorePlus: (data) =>
    data.lorePlus === undefined
      ? null
      : { key: "lorePlus", value: data.lorePlus },
  inlayViewScreen: (data) =>
    data.inlayViewScreen === undefined
      ? null
      : { key: "inlayViewScreen", value: data.inlayViewScreen },
  hfTTS: (data) =>
    data.hfTTS === undefined ? null : { key: "hfTTS", value: data.hfTTS },
  vits: (data) =>
    data.vits === undefined ? null : { key: "vits", value: data.vits },
  imported: (data) =>
    data.imported === undefined
      ? null
      : { key: "imported", value: data.imported },
  source: (data) =>
    data.source === undefined ? null : { key: "source", value: data.source },
  onboarding: (data) =>
    data.onboarding === undefined
      ? null
      : { key: "onboarding", value: data.onboarding },
  lowLevelAccess: (data) =>
    data.lowLevelAccess === undefined
      ? null
      : { key: "lowLevelAccess", value: data.lowLevelAccess },
  hideChatIcon: (data) =>
    data.hideChatIcon === undefined
      ? null
      : { key: "hideChatIcon", value: data.hideChatIcon },
  doNotChangeSeperateModels: (data) =>
    data.doNotChangeSeperateModels === undefined
      ? null
      : {
          key: "doNotChangeSeperateModels",
          value: data.doNotChangeSeperateModels,
        },
  escapeOutput: (data) =>
    data.escapeOutput === undefined
      ? null
      : { key: "escapeOutput", value: data.escapeOutput },
  prebuiltAssetCommand: (data) =>
    data.prebuiltAssetCommand === undefined
      ? null
      : { key: "prebuiltAssetCommand", value: data.prebuiltAssetCommand },
  prebuiltAssetStyle: (data) =>
    data.prebuiltAssetStyle === undefined
      ? null
      : { key: "prebuiltAssetStyle", value: data.prebuiltAssetStyle },
  prebuiltAssetExclude: (data) =>
    data.prebuiltAssetExclude === undefined
      ? null
      : { key: "prebuiltAssetExclude", value: data.prebuiltAssetExclude },
  moduleNamespace: (data) =>
    data.moduleNamespace === undefined
      ? null
      : { key: "moduleNamespace", value: data.moduleNamespace },
  coldstorage: (data) =>
    data.coldstorage === undefined
      ? null
      : { key: "coldstorage", value: data.coldstorage },
  coldStoragedChats: (data) =>
    data.coldStoragedChats === undefined
      ? null
      : { key: "coldStoragedChats", value: data.coldStoragedChats },
  customModuleToggle: (data) =>
    data.customModuleToggle === undefined
      ? null
      : { key: "customModuleToggle", value: data.customModuleToggle },
  autoMode: (data) =>
    data.autoMode === undefined
      ? null
      : { key: "autoMode", value: data.autoMode },
  useCharacterLore: (data) =>
    data.useCharacterLore === undefined
      ? null
      : { key: "useCharacterLore", value: data.useCharacterLore },
  suggestMessages: (data) =>
    data.suggestMessages === undefined
      ? null
      : { key: "suggestMessages", value: data.suggestMessages },
  orderByOrder: (data) =>
    data.orderByOrder === undefined
      ? null
      : { key: "orderByOrder", value: data.orderByOrder },
  oneAtTime: (data) =>
    data.oneAtTime === undefined
      ? null
      : { key: "oneAtTime", value: data.oneAtTime },
};

type ChatAttributeBuilderMap = {
  [K in ChatAttributeKey]: (
    data: ChatAttributeSource,
  ) => { key: K; value: NonNullable<ChatFields[K]> } | null;
};

const CHAT_ATTRIBUTE_BUILDERS: ChatAttributeBuilderMap = {
  globalAuthorNoteId: (data) =>
    data.globalAuthorNoteId === undefined
      ? null
      : { key: "globalAuthorNoteId", value: data.globalAuthorNoteId },
  useLocallySetGlobalVariables: (data) =>
    data.useLocallySetGlobalVariables === undefined
      ? null
      : {
          key: "useLocallySetGlobalVariables",
          value: data.useLocallySetGlobalVariables,
        },
  GLGlobalVariables: (data) =>
    data.GLGlobalVariables === undefined
      ? null
      : { key: "GLGlobalVariables", value: data.GLGlobalVariables },
  onboardingDone: (data) =>
    data.onboardingDone === undefined
      ? null
      : { key: "onboardingDone", value: data.onboardingDone },
  btwSessions: (data) =>
    data.btwSessions === undefined
      ? null
      : { key: "btwSessions", value: data.btwSessions },
  activeBtwSessionId: (data) =>
    data.activeBtwSessionId === undefined
      ? null
      : { key: "activeBtwSessionId", value: data.activeBtwSessionId },
};

/**
 * Collects concrete attribute rows from a character/group document.
 * 캐릭터·그룹 문서에서 구체 속성 행을 수집한다.
 *
 * @param data - Character or group fields to inspect. 검사할 캐릭터·그룹 필드.
 * @returns Attribute value rows for the defined fields. 정의된 필드의 속성 값 행.
 */
export function characterAttributeRows(
  data: CharacterAttributeSource,
): CharacterAttributeValueRow[] {
  const rows: CharacterAttributeValueRow[] = [];
  for (const build of Object.values(CHARACTER_ATTRIBUTE_BUILDERS)) {
    const row = build(data);
    if (row) rows.push(row);
  }
  return rows;
}

/**
 * Collects concrete attribute rows from a chat document.
 * 채팅 문서에서 구체 속성 행을 수집한다.
 *
 * @param data - Chat fields to inspect. 검사할 채팅 필드.
 * @returns Attribute value rows for the defined fields. 정의된 필드의 속성 값 행.
 */
export function chatAttributeRows(
  data: ChatAttributeSource,
): ChatAttributeValueRow[] {
  const rows: ChatAttributeValueRow[] = [];
  for (const build of Object.values(CHAT_ATTRIBUTE_BUILDERS)) {
    const row = build(data);
    if (row) rows.push(row);
  }
  return rows;
}

/**
 * Builds the single message attribute row for illustrations when present.
 * 일러스트레이션이 존재하면 단일 메시지 속성 행을 생성한다.
 *
 * @param data - Message fields to inspect. 검사할 메시지 필드.
 * @returns One illustrations attribute row, or an empty list. 일러스트레이션 속성 행 또는 빈 목록.
 */
export function messageAttributeRows(
  data: Partial<MessageFields>,
): MessageAttributeValueRow[] {
  const rows: MessageAttributeValueRow[] = [];
  if (data.illustrations !== undefined) {
    rows.push({ key: "illustrations", value: data.illustrations });
  }
  const breakdown = data.generationInfo?.contextBreakdown;
  if (breakdown !== undefined) {
    rows.push({
      key: "generationInfo.contextBreakdown",
      value: breakdown,
    });
  }
  return rows;
}
