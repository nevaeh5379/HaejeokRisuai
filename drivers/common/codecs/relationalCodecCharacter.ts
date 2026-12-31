// Legacy character splitter/rebuilder: flattens a character document into
// `character.*` rows and reassembles one from its relation rows.

import { z } from "zod";
import type {
  CharacterFields,
} from "../../../shared/protocol/domain/character.ts";
import type {
  GroupChatFields,
} from "../../../shared/protocol/domain/groupChat.ts";
import type { ChatFolder } from "../../../shared/protocol/domain/legacy/character.ts";
import {
  characterAssetRowSchema,
  characterAttributeRowSchema,
  characterBiasRowSchema,
  characterChatFolderRowSchema,
  characterCoreRowSchema,
  characterEmotionRowSchema,
  characterGreetingRowSchema,
  characterGroupMemberRowSchema,
  characterLoreRowSchema,
  characterModuleRowSchema,
  characterScriptRowSchema,
  characterSdRowSchema,
  characterTagRowSchema,
} from "../rowSchemas.ts";
import type {
  CharacterAssetRow,
  CharacterAttributeValueRow,
  CharacterBiasRow,
  CharacterChatFolderRow,
  CharacterCoreRow,
  CharacterEmotionRow,
  CharacterGreetingRow,
  CharacterGroupMemberRow,
  CharacterLoreRow,
  CharacterModuleRow,
  CharacterScriptRow,
  CharacterSdRow,
  CharacterSplit,
  CharacterTagRow,
} from "../relationalRows.ts";
import {
  customScriptSchema,
  triggerScriptPayloadSchema,
} from "../domainSchemas.ts";
import { characterAttributeRows } from "./attributeRows.ts";
import { rebuildLore, splitLore } from "./relationalCodecLore.ts";
import {
  CHARACTER_BIGINT_COLUMNS,
  characterScalars,
  type CharacterSplitInput,
} from "./relationalCodecFields.ts";
import {
  listOrEmpty,
  orNull,
  textOrEmpty,
} from "./relationalCodecCore.ts";

type RebuiltCharacter = Omit<Partial<CharacterFields>, "type" | "viewScreen"> &
  Omit<Partial<GroupChatFields>, keyof CharacterFields> & {
    type?: "character" | "group";
    chatFolders?: NonNullable<CharacterSplitInput["data"]["chatFolders"]>;
    viewScreen?:
      | "emotion"
      | "none"
      | "imggen"
      | "single"
      | "multiple"
      | "emp";
    chatPage?: number;
    chats?: object[];
  };

/** Related character row collections accepted by the rebuilder. 재조립기가 받는 관련 캐릭터 행 컬렉션. */
export type CharacterRebuildRelated = {
  attributes?: readonly CharacterAttributeValueRow[];
  tags?: readonly CharacterTagRow[];
  greetings?: readonly CharacterGreetingRow[];
  biases?: readonly CharacterBiasRow[];
  emotions?: readonly CharacterEmotionRow[];
  modules?: readonly CharacterModuleRow[];
  groupMembers?: readonly CharacterGroupMemberRow[];
  chatFolders?: readonly CharacterChatFolderRow[];
  scripts?: readonly CharacterScriptRow[];
  sdData?: readonly CharacterSdRow[];
  assets?: readonly CharacterAssetRow[];
  lore?: readonly CharacterLoreRow[];
  chats?: readonly object[];
};

const characterRebuildRowSchema = z
  .object(characterCoreRowSchema.shape)
  .partial();

type CharacterRebuildRow = z.infer<typeof characterRebuildRowSchema>;

const characterRebuildRelatedSchema = z.object({
  attributes: z.array(characterAttributeRowSchema).optional(),
  tags: z.array(characterTagRowSchema).optional(),
  greetings: z.array(characterGreetingRowSchema).optional(),
  biases: z.array(characterBiasRowSchema).optional(),
  emotions: z.array(characterEmotionRowSchema).optional(),
  modules: z.array(characterModuleRowSchema).optional(),
  groupMembers: z.array(characterGroupMemberRowSchema).optional(),
  chatFolders: z.array(characterChatFolderRowSchema).optional(),
  scripts: z.array(characterScriptRowSchema).optional(),
  sdData: z.array(characterSdRowSchema).optional(),
  assets: z.array(characterAssetRowSchema).optional(),
  lore: z.array(characterLoreRowSchema).optional(),
});

/**
 * Validates raw relation row collections at the read/migration boundary.
 * 읽기·마이그레이션 경계에서 원시 관계 행 컬렉션을 검증한다.
 *
 * @param source - Dynamic object carrying relation row arrays. 관계 행 배열을 담은 동적 객체.
 * @returns Concrete typed relation rows. 구체 타입 관계 행.
 */
export function parseCharacterRelatedRows(
  source: object,
): CharacterRebuildRelated {
  return characterRebuildRelatedSchema.parse(source);
}

/** Builds greeting rows for one typed greeting list. 타입된 인사말 목록 하나의 인사말 행을 생성한다. */
function greetingRows(
  id: string,
  list: readonly string[],
  greetingType: "alternate" | "group-only",
): CharacterGreetingRow[] {
  return list.map((content, position) => ({
    character_id: id,
    greeting_type: greetingType,
    position,
    content,
  }));
}

/** Builds group member rows from the typed member arrays. 타입된 멤버 배열에서 그룹 멤버 행을 생성한다. */
function groupMemberRows(
  id: string,
  data: CharacterSplitInput["data"],
): CharacterGroupMemberRow[] {
  const characters = listOrEmpty(data.characters);
  const talks = listOrEmpty(data.characterTalks);
  const actives = listOrEmpty(data.characterActive);
  return characters.map((characterId, position) => ({
    group_id: id,
    position,
    character_id: characterId,
    talk_weight: talks[position] ?? null,
    active: actives[position] ?? null,
  }));
}

/** Builds chat folder rows from typed character folder entries. 타입된 캐릭터 폴더 항목에서 채팅 폴더 행을 생성한다. */
function chatFolderRows(
  id: string,
  folders: readonly NonNullable<CharacterSplitInput["data"]["chatFolders"]>[number][],
): CharacterChatFolderRow[] {
  return folders.map((folder, position) => ({
    character_id: id,
    position,
    folder_id: folder.id,
    name: folder.name ?? null,
    color: folder.color ?? null,
    folded: folder.folded ?? false,
  }));
}

/** Builds custom script rows from typed custom script entries. 타입된 커스텀 스크립트 항목에서 스크립트 행을 생성한다. */
function customScriptRows(
  id: string,
  scripts: readonly NonNullable<CharacterSplitInput["data"]["customscript"]>[number][],
): CharacterScriptRow[] {
  return scripts.map((script, position) => ({
    character_id: id,
    script_kind: "custom",
    position,
    comment: script.comment,
    input_text: script.in,
    output_text: script.out,
    script_type: script.type,
    flag: orNull(script.flag),
    able_flag: orNull(script.ableFlag),
    trigger_payload: null,
  }));
}

/** Builds trigger script rows from typed trigger script entries. 타입된 트리거 스크립트 항목에서 스크립트 행을 생성한다. */
function triggerScriptRows(
  id: string,
  scripts: readonly NonNullable<CharacterSplitInput["data"]["triggerscript"]>[number][],
): CharacterScriptRow[] {
  return scripts.map((script, position) => ({
    character_id: id,
    script_kind: "trigger",
    position,
    comment: script.comment,
    input_text: null,
    output_text: null,
    script_type: script.type,
    flag: null,
    able_flag: null,
    trigger_payload: triggerScriptPayloadSchema.parse(script),
  }));
}

/** Builds asset rows from additional and character-card asset entries. 추가·캐릭터 카드 에셋 항목에서 에셋 행을 생성한다. */
function assetRows(id: string, data: CharacterSplitInput["data"]): CharacterAssetRow[] {
  const additional = listOrEmpty(data.additionalAssets).map(
    ([name, uri, extension], position): CharacterAssetRow => ({
      character_id: id,
      position,
      asset_source: "additional",
      asset_type: null,
      uri,
      name,
      extension,
      extra_value: null,
    }),
  );
  const offset = additional.length;
  const cards = listOrEmpty(data.ccAssets).map(
    (asset, position): CharacterAssetRow => ({
      character_id: id,
      position: offset + position,
      asset_source: "character-card",
      asset_type: asset.type,
      uri: asset.uri,
      name: asset.name,
      extension: asset.ext,
      extra_value: null,
    }),
  );
  return [...additional, ...cards];
}

/** Builds the scalar core row from typed character fields. 타입된 캐릭터 필드에서 스칼라 핵심 행을 생성한다. */
function characterCoreRow(row: CharacterSplitInput): CharacterCoreRow {
  const data = row.data;
  return {
    id: row.id,
    position: row.position,
    kind: data.type === "group" ? "group" : "character",
    name: textOrEmpty(data.name),
    first_message: textOrEmpty(data.firstMessage),
    chat_page: data.chatPage ?? 0,
    image: orNull(data.image),
    description: orNull(data.desc),
    notes: orNull(data.notes),
    creator_notes: orNull(data.creatorNotes),
    system_prompt: orNull(data.systemPrompt),
    post_history_instructions: orNull(data.postHistoryInstructions),
    personality: orNull(data.personality),
    scenario: orNull(data.scenario),
    example_message: orNull(data.exampleMessage),
    creator: orNull(data.creator),
    character_version: orNull(data.characterVersion),
    nickname: orNull(data.nickname),
    view_screen: orNull(data.viewScreen),
    first_message_index: orNull(data.firstMsgIndex),
    utility_bot: orNull(data.utilityBot),
    is_private: orNull(data.private),
    realm_id: orNull(data.realmId),
    license: orNull(data.license),
    default_variables: orNull(data.defaultVariables),
    additional_text: orNull(data.additionalText),
    translator_note: orNull(data.translatorNote),
    background_html: orNull(data.backgroundHTML),
    background_css: orNull(data.backgroundCSS),
    creation_time: orNull(data.creation_date),
    modification_time: orNull(data.modification_date),
    last_interaction_time: orNull(data.lastInteraction),
    trash_time: orNull(data.trashTime),
  };
}

/** Splits one character document into its relational rows. 캐릭터 문서 하나를 관계형 행으로 분해한다. */
export function splitCharacter(row: CharacterSplitInput): CharacterSplit {
  const data = row.data;
  return {
    core: characterCoreRow(row),
    attributes: characterAttributeRows(data),
    tags: listOrEmpty(data.tags).map((tag, position) => ({
      character_id: row.id,
      position,
      tag,
    })),
    greetings: [
      ...greetingRows(
        row.id,
        listOrEmpty(data.alternateGreetings),
        "alternate",
      ),
      ...greetingRows(
        row.id,
        listOrEmpty(data.group_only_greetings),
        "group-only",
      ),
    ],
    biases: listOrEmpty(data.bias).map(([phrase, bias], position) => ({
      character_id: row.id,
      position,
      phrase,
      bias,
    })),
    emotions: listOrEmpty(data.emotionImages).map(
      ([emotion, asset], position): CharacterEmotionRow => ({
        character_id: row.id,
        position,
        emotion,
        asset,
      }),
    ),
    modules: listOrEmpty(data.modules).map((moduleId, position) => ({
      character_id: row.id,
      position,
      module_id: moduleId,
    })),
    groupMembers: groupMemberRows(row.id, data),
    chatFolders: chatFolderRows(row.id, listOrEmpty(data.chatFolders)),
    scripts: [
      ...customScriptRows(row.id, listOrEmpty(data.customscript)),
      ...triggerScriptRows(row.id, listOrEmpty(data.triggerscript)),
    ],
    sdData: listOrEmpty(data.sdData).map(([key, value], position) => ({
      character_id: row.id,
      position,
      key,
      value,
    })),
    assets: assetRows(row.id, data),
    lore: splitLore({ character_id: row.id }, listOrEmpty(data.globalLore)),
  };
}

// ---------------------------------------------------------------- rebuild

/** Applies scalar columns from a parsed character row onto the rebuilt character. 파싱된 캐릭터 행의 스칼라 컬럼을 재조립 캐릭터에 적용한다. */
function applyScalarColumns(
  character: RebuiltCharacter,
  row: CharacterRebuildRow,
  shallow: boolean,
): RebuiltCharacter {
  let result = character;
  for (const [property, column] of Object.entries(characterScalars(shallow))) {
    const raw = row[column];
    if (raw === undefined || raw === null) continue;
    const value =
      CHARACTER_BIGINT_COLUMNS.has(column) ? Number(raw) : raw;
    result = { ...result, [property]: value };
  }
  return result;
}

/** Applies group member arrays onto the rebuilt character. 그룹 멤버 배열을 재조립 캐릭터에 적용한다. */
function applyGroupColumns(
  character: RebuiltCharacter,
  related: CharacterRebuildRelated,
): void {
  const members = listOrEmpty(related.groupMembers);
  character.characters = members.map((item) => item.character_id);
  character.characterTalks = members.map((item) =>
    item.talk_weight === null ? 0 : Number(item.talk_weight),
  );
  character.characterActive = members.map((item) => item.active ?? true);
}

/** Applies greeting arrays onto the rebuilt character. 인사말 배열을 재조립 캐릭터에 적용한다. */
function applyGreetingColumns(
  character: RebuiltCharacter,
  related: CharacterRebuildRelated,
): void {
  const greetings = listOrEmpty(related.greetings);
  character.alternateGreetings = greetings
    .filter((item) => item.greeting_type === "alternate")
    .map((item) => item.content);
  if (
    greetings.some((item) => item.greeting_type === "group-only")
  ) {
    character.group_only_greetings = greetings
      .filter((item) => item.greeting_type === "group-only")
      .map((item) => item.content);
  }
}

/** Applies bias, emotion, module, and SD-data pair columns onto the rebuilt character. 편향·감정·모듈·SD 데이터 쌍 컬럼을 재조립 캐릭터에 적용한다. */
function applyPairColumns(
  character: RebuiltCharacter,
  related: CharacterRebuildRelated,
): void {
  character.bias = listOrEmpty(related.biases).map(
    (item): [string, number] => [item.phrase, item.bias],
  );
  character.emotionImages = listOrEmpty(related.emotions).map(
    (item): [string, string] => [item.emotion, item.asset],
  );
  character.modules = listOrEmpty(related.modules).map((item) => item.module_id);
  character.sdData = listOrEmpty(related.sdData).map(
    (item): [string, string] => [item.key, item.value],
  );
}

/** Builds one custom script value from its stored script row. 저장된 스크립트 행에서 커스텀 스크립트 값 하나를 생성한다. */
function customScriptRow(
  item: CharacterScriptRow,
): z.infer<typeof customScriptSchema> {
  const row: {
    comment: string;
    in: string;
    out: string;
    type: string;
    flag?: string;
    ableFlag?: boolean;
  } = {
    comment: item.comment ?? "",
    in: item.input_text ?? "",
    out: item.output_text ?? "",
    type: item.script_type ?? "",
  };
  if (item.flag !== null) row.flag = item.flag;
  if (item.able_flag !== null) row.ableFlag = item.able_flag;
  return customScriptSchema.parse(row);
}

/** Applies custom and trigger scripts onto the rebuilt character. 커스텀·트리거 스크립트를 재조립 캐릭터에 적용한다. */
function applyScriptColumns(
  character: RebuiltCharacter,
  related: CharacterRebuildRelated,
): void {
  const scripts = listOrEmpty(related.scripts);
  character.customscript = scripts
    .filter((item) => item.script_kind === "custom")
    .map(customScriptRow);
  character.triggerscript = scripts
    .filter((item) => item.script_kind === "trigger")
    .map((item) => triggerScriptPayloadSchema.parse(item.trigger_payload));
}

/** Applies asset arrays onto the rebuilt character. 에셋 배열을 재조립 캐릭터에 적용한다. */
function applyAssetColumns(
  character: RebuiltCharacter,
  related: CharacterRebuildRelated,
): void {
  const assets = listOrEmpty(related.assets);
  const additional = assets
    .filter((item) => item.asset_source === "additional")
    .map(
      (item): [string, string, string] => [
        item.name ?? "",
        item.uri ?? "",
        item.extension ?? "",
      ],
    );
  if (additional.length) character.additionalAssets = additional;
  const cards = assets
    .filter((item) => item.asset_source === "character-card")
    .map((item) => ({
      type: item.asset_type ?? "",
      uri: item.uri ?? "",
      name: item.name ?? "",
      ext: item.extension ?? "",
    }));
  if (cards.length) character.ccAssets = cards;
}

/** Builds one chat folder value from its stored folder row. 저장된 폴더 행에서 채팅 폴더 값 하나를 생성한다. */
function chatFolderRow(item: CharacterChatFolderRow): ChatFolder {
  const row: ChatFolder = {
    id: item.folder_id,
    folded: item.folded,
  };
  if (item.name !== null) row.name = item.name;
  if (item.color !== null) row.color = item.color;
  return row;
}

type CharacterAttributeApplier = (
  character: RebuiltCharacter,
  row: CharacterAttributeValueRow,
) => RebuiltCharacter;

const CHARACTER_ATTRIBUTE_APPLIERS: readonly CharacterAttributeApplier[] = [
  (character, row) =>
    row.key === "illustration" ? { ...character, illustration: row.value } : character,
  (character, row) =>
    row.key === "newGenData" ? { ...character, newGenData: row.value } : character,
  (character, row) =>
    row.key === "removedQuotes" ? { ...character, removedQuotes: row.value } : character,
  (character, row) =>
    row.key === "loreSettings" ? { ...character, loreSettings: row.value } : character,
  (character, row) =>
    row.key === "loreExt" ? { ...character, loreExt: row.value } : character,
  (character, row) =>
    row.key === "additionalData" ? { ...character, additionalData: row.value } : character,
  (character, row) =>
    row.key === "ttsMode" ? { ...character, ttsMode: row.value } : character,
  (character, row) =>
    row.key === "ttsSpeech" ? { ...character, ttsSpeech: row.value } : character,
  (character, row) =>
    row.key === "voicevoxConfig" ? { ...character, voicevoxConfig: row.value } : character,
  (character, row) =>
    row.key === "naittsConfig" ? { ...character, naittsConfig: row.value } : character,
  (character, row) =>
    row.key === "gptSoVitsConfig" ? { ...character, gptSoVitsConfig: row.value } : character,
  (character, row) =>
    row.key === "fishSpeechConfig" ? { ...character, fishSpeechConfig: row.value } : character,
  (character, row) =>
    row.key === "supaMemory" ? { ...character, supaMemory: row.value } : character,
  (character, row) =>
    row.key === "additionalAssetFolders" ? { ...character, additionalAssetFolders: row.value } : character,
  (character, row) =>
    row.key === "additionalAssetFolderAssignments" ? { ...character, additionalAssetFolderAssignments: row.value } : character,
  (character, row) =>
    row.key === "ttsReadOnlyQuoted" ? { ...character, ttsReadOnlyQuoted: row.value } : character,
  (character, row) =>
    row.key === "replaceGlobalNote" ? { ...character, replaceGlobalNote: row.value } : character,
  (character, row) =>
    row.key === "reloadKeys" ? { ...character, reloadKeys: row.value } : character,
  (character, row) =>
    row.key === "oaiVoice" ? { ...character, oaiVoice: row.value } : character,
  (character, row) =>
    row.key === "oaiTTSConfig" ? { ...character, oaiTTSConfig: row.value } : character,
  (character, row) =>
    row.key === "virtualscript" ? { ...character, virtualscript: row.value } : character,
  (character, row) =>
    row.key === "scriptstate" ? { ...character, scriptstate: row.value } : character,
  (character, row) =>
    row.key === "depth_prompt" ? { ...character, depth_prompt: row.value } : character,
  (character, row) =>
    row.key === "extentions" ? { ...character, extentions: row.value } : character,
  (character, row) =>
    row.key === "largePortrait" ? { ...character, largePortrait: row.value } : character,
  (character, row) =>
    row.key === "lorePlus" ? { ...character, lorePlus: row.value } : character,
  (character, row) =>
    row.key === "inlayViewScreen" ? { ...character, inlayViewScreen: row.value } : character,
  (character, row) =>
    row.key === "hfTTS" ? { ...character, hfTTS: row.value } : character,
  (character, row) =>
    row.key === "vits" ? { ...character, vits: row.value } : character,
  (character, row) =>
    row.key === "imported" ? { ...character, imported: row.value } : character,
  (character, row) =>
    row.key === "source" ? { ...character, source: row.value } : character,
  (character, row) =>
    row.key === "onboarding" ? { ...character, onboarding: row.value } : character,
  (character, row) =>
    row.key === "lowLevelAccess" ? { ...character, lowLevelAccess: row.value } : character,
  (character, row) =>
    row.key === "hideChatIcon" ? { ...character, hideChatIcon: row.value } : character,
  (character, row) =>
    row.key === "doNotChangeSeperateModels" ? { ...character, doNotChangeSeperateModels: row.value } : character,
  (character, row) =>
    row.key === "escapeOutput" ? { ...character, escapeOutput: row.value } : character,
  (character, row) =>
    row.key === "prebuiltAssetCommand" ? { ...character, prebuiltAssetCommand: row.value } : character,
  (character, row) =>
    row.key === "prebuiltAssetStyle" ? { ...character, prebuiltAssetStyle: row.value } : character,
  (character, row) =>
    row.key === "prebuiltAssetExclude" ? { ...character, prebuiltAssetExclude: row.value } : character,
  (character, row) =>
    row.key === "moduleNamespace" ? { ...character, moduleNamespace: row.value } : character,
  (character, row) =>
    row.key === "coldstorage" ? { ...character, coldstorage: row.value } : character,
  (character, row) =>
    row.key === "coldStoragedChats" ? { ...character, coldStoragedChats: row.value } : character,
  (character, row) =>
    row.key === "customModuleToggle" ? { ...character, customModuleToggle: row.value } : character,
  (character, row) =>
    row.key === "autoMode" ? { ...character, autoMode: row.value } : character,
  (character, row) =>
    row.key === "useCharacterLore" ? { ...character, useCharacterLore: row.value } : character,
  (character, row) =>
    row.key === "suggestMessages" ? { ...character, suggestMessages: row.value } : character,
  (character, row) =>
    row.key === "orderByOrder" ? { ...character, orderByOrder: row.value } : character,
  (character, row) =>
    row.key === "oneAtTime" ? { ...character, oneAtTime: row.value } : character,
];

/** Applies concrete character/group attribute rows onto the rebuilt character. 구체 캐릭터·그룹 속성 행을 재조립 캐릭터에 적용한다. */
function applyAttributeRows(
  character: RebuiltCharacter,
  rows: readonly CharacterAttributeValueRow[],
): RebuiltCharacter {
  let result = character;
  for (const row of rows) {
    for (const apply of CHARACTER_ATTRIBUTE_APPLIERS) {
      result = apply(result, row);
    }
  }
  return result;
}

/** Applies deep relation columns onto the rebuilt character. 깊은 관계 컬럼을 재조립 캐릭터에 적용한다. */
function applyDeepColumns(
  character: RebuiltCharacter,
  related: CharacterRebuildRelated,
): RebuiltCharacter {
  const result: RebuiltCharacter = {
    ...character,
    firstMessage: character.firstMessage ?? "",
  };
  applyGreetingColumns(result, related);
  applyPairColumns(result, related);
  applyScriptColumns(result, related);
  applyAssetColumns(result, related);
  result.globalLore = listOrEmpty(related.lore).map(rebuildLore);
  return applyAttributeRows(result, listOrEmpty(related.attributes));
}

/** Reassembles one character from its core row, relations and attributes. 핵심 행·관계·속성에서 캐릭터 하나를 재조립한다. */
export function rebuildCharacter(
  row: object,
  related: CharacterRebuildRelated = {},
  options: { shallow?: boolean } = {},
): RebuiltCharacter {
  const parsedRow = characterRebuildRowSchema.parse(row);
  const shallow = options.shallow === true;
  let character: RebuiltCharacter = {};
  if (parsedRow.kind === "group") {
    character.type = "group";
    applyGroupColumns(character, related);
  }
  character = applyScalarColumns(character, parsedRow, shallow);
  character.name ??= "";
  character.chatPage ??= 0;
  character.tags = listOrEmpty(related.tags).map((item) => item.tag);
  character.chatFolders = listOrEmpty(related.chatFolders).map(chatFolderRow);
  if (!shallow) character = applyDeepColumns(character, related);
  character.chaId = parsedRow.id ?? "";
  character.chats = [...listOrEmpty(related.chats)];
  return character;
}
