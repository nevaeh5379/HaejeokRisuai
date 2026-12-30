// Legacy character splitter/rebuilder: flattens a character document into
// `character.*` rows and reassembles one from its relation rows.

import { z } from "zod";
import type {
  character,
  ChatFolder,
  groupChat,
} from "../../shared/protocol/domain/legacy/character.ts";
import {
  rawCardAssetSchema,
  rawCharacterSourceSchema,
  rawChatFolderSchema,
  rawScriptSchema,
} from "../common/relationalCodecSchemas.ts";
import type {
  CharacterAssetRow,
  CharacterBiasRow,
  CharacterChatFolderRow,
  CharacterCoreRow,
  CharacterEmotionRow,
  CharacterGreetingRow,
  CharacterGroupMemberRow,
  CharacterScriptRow,
  CharacterSdRow,
  CharacterSplit,
} from "../common/relationalRows.ts";
import {
  customScriptSchema,
  triggerScriptPayloadSchema,
  type TriggerScriptPayload,
} from "../common/domainSchemas.ts";
import { withProperty } from "../common/fieldProjection.ts";
import { rebuildLore, splitLore } from "./relationalCodecLore.ts";
import {
  CHARACTER_BIGINT_COLUMNS,
  CHARACTER_SCALARS_INDEX,
  characterScalars,
  type CharacterSplitInput,
} from "./relationalCodecFields.ts";
import {
  applyAttributes,
  coreBoolean,
  coreNumber,
  coreText,
  decodeJson,
  itemField,
  itemText,
  mappedRows,
  nullableBoolean,
  nullableNumber,
  nullableText,
  relatedList,
  relationalList,
  remainingAttributeRows,
  requireNumber,
  requireText,
  splitSource,
  stringRows,
} from "./relationalCodecCore.ts";

const CONSUMED_KEYS = [
  "type",
  ...Object.keys(CHARACTER_SCALARS_INDEX),
  "tags",
  "alternateGreetings",
  "group_only_greetings",
  "bias",
  "emotionImages",
  "modules",
  "characters",
  "characterTalks",
  "characterActive",
  "chatFolders",
  "customscript",
  "triggerscript",
  "sdData",
  "additionalAssets",
  "ccAssets",
  "globalLore",
];

const biasEntrySchema = z.tuple([z.string(), z.number()]);
const pairEntrySchema = z.tuple([z.string(), z.string()]);
const RAW_CHARACTER_KEYS: ReadonlySet<string> = new Set(
  Object.keys(rawCharacterSourceSchema.shape),
);

function pickKnownFields(source: object, keys: ReadonlySet<string>): object {
  const entries: Array<[string, unknown]> = [];
  for (const [key, value] of Object.entries(source)) {
    if (keys.has(key)) entries.push([key, value]);
  }
  return Object.fromEntries(entries);
}

type RebuiltCharacter = Partial<
  Omit<character, "type" | "chats" | "viewScreen" | "triggerscript"> &
    Omit<groupChat, "type" | "chats" | "viewScreen">
> & {
  type?: "character" | "group";
  viewScreen?: string;
  chats?: object[];
  triggerscript?: TriggerScriptPayload[];
};

function greetingRows(
  id: string,
  source: object,
  property: string,
  greetingType: "alternate" | "group-only",
): CharacterGreetingRow[] {
  return stringRows(relationalList(source, property), (content, position) => ({
    character_id: id,
    greeting_type: greetingType,
    position,
    content,
  }));
}

function biasRows(id: string, list: unknown): CharacterBiasRow[] {
  return mappedRows(list, (item, position): CharacterBiasRow | null => {
    const parsed = biasEntrySchema.safeParse(item);
    if (!parsed.success) return null;
    return {
      character_id: id,
      position,
      phrase: parsed.data[0],
      bias: parsed.data[1],
    };
  });
}

function pairRows<T>(
  id: string,
  list: unknown,
  build: (characterId: string, position: number, a: string, b: string) => T,
): T[] {
  return mappedRows(list, (item, position) => {
    const parsed = pairEntrySchema.safeParse(item);
    if (!parsed.success) return null;
    return build(id, position, parsed.data[0], parsed.data[1]);
  });
}

function chatFolderRows(
  id: string,
  list: unknown,
): CharacterChatFolderRow[] {
  return mappedRows(
    list,
    (folder, position): CharacterChatFolderRow | null => {
      const parsed = rawChatFolderSchema.safeParse(folder);
      if (!parsed.success) return null;
      const data = parsed.data;
      const folderId = nullableText(data.id);
      if (folderId === null) return null;
      return {
        character_id: id,
        position,
        folder_id: folderId,
        name: nullableText(data.name),
        color: nullableText(data.color),
        folded: coreBoolean(data.folded, false),
      };
    },
  );
}

function scriptRows(
  id: string,
  list: unknown,
  kind: "custom" | "trigger",
): CharacterScriptRow[] {
  return mappedRows(
    list,
    (script, position): CharacterScriptRow | null => {
      const parsed = rawScriptSchema.safeParse(script);
      if (!parsed.success) return null;
      const data = parsed.data;
      return {
        character_id: id,
        script_kind: kind,
        position,
        comment: nullableText(data.comment),
        input_text: nullableText(data.in),
        output_text: nullableText(data.out),
        script_type: nullableText(data.type),
        flag: nullableText(data.flag),
        able_flag: nullableBoolean(data.ableFlag),
        trigger_payload:
          kind === "custom" ? null : triggerScriptPayloadSchema.parse(script),
      };
    },
  );
}

function tupleText(items: unknown, index: number): string | null {
  if (!Array.isArray(items)) return null;
  if (index < 0 || index >= items.length) return null;
  const value: unknown = items[index];
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  throw new Error("Expected asset text");
}

function additionalAssetRow(
  id: string,
  asset: unknown,
  position: number,
): CharacterAssetRow {
  return {
    character_id: id,
    position,
    asset_source: "additional",
    asset_type: null,
    uri: tupleText(asset, 1),
    name: tupleText(asset, 0),
    extension: tupleText(asset, 2),
    extra_value: null,
  };
}

function cardAssetRow(
  id: string,
  asset: unknown,
  position: number,
): CharacterAssetRow {
  const parsed = rawCardAssetSchema.safeParse(asset);
  const card = parsed.success ? parsed.data : {};
  return {
    character_id: id,
    position,
    asset_source: "character-card",
    asset_type: nullableText(card.type),
    uri: nullableText(card.uri),
    name: nullableText(card.name),
    extension: nullableText(card.ext),
    extra_value: null,
  };
}

function assetRows(id: string, source: object): CharacterAssetRow[] {
  const additional = mappedRows(
    relationalList(source, "additionalAssets"),
    (asset, position) => additionalAssetRow(id, asset, position),
  );
  const offset = additional.length;
  const cards = mappedRows(
    relationalList(source, "ccAssets"),
    (asset, position) => cardAssetRow(id, asset, offset + position),
  );
  return [...additional, ...cards];
}

function groupMemberRows(id: string, source: object): CharacterGroupMemberRow[] {
  const characters = relationalList(source, "characters");
  const talks = mappedRows(relationalList(source, "characterTalks"), (value) =>
    nullableNumber(value),
  );
  const actives = mappedRows(
    relationalList(source, "characterActive"),
    (value) => nullableBoolean(value),
  );
  return stringRows(characters, (characterId, position) => ({
    group_id: id,
    position,
    character_id: characterId,
    talk_weight: talks[position] ?? null,
    active: actives[position] ?? null,
  }));
}

function characterCoreRow(row: object, source: object): CharacterCoreRow {
  const parsed = rawCharacterSourceSchema.parse(
    pickKnownFields(source, RAW_CHARACTER_KEYS),
  );
  return {
    id: requireText(row, "id"),
    position: requireNumber(row, "position"),
    kind: parsed.type === "group" ? "group" : "character",
    name: coreText(parsed.name),
    first_message: coreText(parsed.firstMessage),
    chat_page: coreNumber(parsed.chatPage, 0),
    image: nullableText(parsed.image),
    description: nullableText(parsed.desc),
    notes: nullableText(parsed.notes),
    creator_notes: nullableText(parsed.creatorNotes),
    system_prompt: nullableText(parsed.systemPrompt),
    post_history_instructions: nullableText(parsed.postHistoryInstructions),
    personality: nullableText(parsed.personality),
    scenario: nullableText(parsed.scenario),
    example_message: nullableText(parsed.exampleMessage),
    creator: nullableText(parsed.creator),
    character_version: nullableText(parsed.characterVersion),
    nickname: nullableText(parsed.nickname),
    view_screen: nullableText(parsed.viewScreen),
    first_message_index: nullableNumber(parsed.firstMsgIndex),
    utility_bot: nullableBoolean(parsed.utilityBot),
    is_private: nullableBoolean(parsed.private),
    realm_id: nullableText(parsed.realmId),
    license: nullableText(parsed.license),
    default_variables: nullableText(parsed.defaultVariables),
    additional_text: nullableText(parsed.additionalText),
    translator_note: nullableText(parsed.translatorNote),
    background_html: nullableText(parsed.backgroundHTML),
    background_css: nullableText(parsed.backgroundCSS),
    creation_time: nullableNumber(parsed.creation_date),
    modification_time: nullableNumber(parsed.modification_date),
    last_interaction_time: nullableNumber(parsed.lastInteraction),
    trash_time: nullableNumber(parsed.trashTime),
  };
}

/** Splits one character document into its relational rows. */
export function splitCharacter(row: CharacterSplitInput): CharacterSplit {
  const source = splitSource(row.data);
  const parsed = rawCharacterSourceSchema.parse(
    pickKnownFields(source, RAW_CHARACTER_KEYS),
  );
  const consumed = new Set<string>(CONSUMED_KEYS);
  return {
    core: characterCoreRow(row, source),
    attributes: remainingAttributeRows(source, consumed),
    tags: stringRows(relationalList(source, "tags"), (tag, position) => ({
      character_id: row.id,
      position,
      tag,
    })),
    greetings: [
      ...greetingRows(row.id, source, "alternateGreetings", "alternate"),
      ...greetingRows(row.id, source, "group_only_greetings", "group-only"),
    ],
    biases: biasRows(row.id, relationalList(source, "bias")),
    emotions: pairRows(
      row.id,
      relationalList(source, "emotionImages"),
      (characterId, position, emotion, asset): CharacterEmotionRow => ({
        character_id: characterId,
        position,
        emotion,
        asset,
      }),
    ),
    modules: stringRows(relationalList(source, "modules"), (moduleId, position) => ({
      character_id: row.id,
      position,
      module_id: moduleId,
    })),
    groupMembers: groupMemberRows(row.id, source),
    chatFolders: chatFolderRows(row.id, relationalList(source, "chatFolders")),
    scripts: [
      ...scriptRows(row.id, relationalList(source, "customscript"), "custom"),
      ...scriptRows(row.id, relationalList(source, "triggerscript"), "trigger"),
    ],
    sdData: pairRows(
      row.id,
      relationalList(source, "sdData"),
      (characterId, position, key, value): CharacterSdRow => ({
        character_id: characterId,
        position,
        key,
        value,
      }),
    ),
    assets: assetRows(row.id, source),
    lore: splitLore({ character_id: row.id }, parsed.globalLore ?? []),
  };
}

// ---------------------------------------------------------------- rebuild

function applyScalarColumns(
  character: RebuiltCharacter,
  row: object,
  shallow: boolean,
): RebuiltCharacter {
  let result = character;
  const rowValues = new Map<string, unknown>(Object.entries(row));
  for (const [property, column] of Object.entries(characterScalars(shallow))) {
    const raw = rowValues.get(column);
    if (raw === null || raw === undefined) continue;
    const value = CHARACTER_BIGINT_COLUMNS.has(column) ? Number(raw) : raw;
    result = withProperty(result, property, value);
  }
  return result;
}

function applyGroupColumns(character: RebuiltCharacter, related: object): void {
  const members = relatedList(related, "groupMembers");
  character.characters = members.map((item) =>
    itemText(item, "character_id"),
  );
  character.characterTalks = members.map((item) => {
    const weight = itemField(item, "talk_weight");
    return weight === null ? 0 : Number(weight);
  });
  character.characterActive = members.map(
    (item) => nullableBoolean(itemField(item, "active")) ?? true,
  );
}

function applyGreetingColumns(character: RebuiltCharacter, related: object): void {
  const greetings = relatedList(related, "greetings");
  character.alternateGreetings = greetings
    .filter((item) => itemField(item, "greeting_type") === "alternate")
    .map((item) => itemText(item, "content"));
  if (
    greetings.some((item) => itemField(item, "greeting_type") === "group-only")
  ) {
    character.group_only_greetings = greetings
      .filter((item) => itemField(item, "greeting_type") === "group-only")
      .map((item) => itemText(item, "content"));
  }
}

function applyPairColumns(character: RebuiltCharacter, related: object): void {
  character.bias = relatedList(related, "biases").map(
    (item): [string, number] => [
      itemText(item, "phrase"),
      Number(itemField(item, "bias")),
    ],
  );
  character.emotionImages = relatedList(related, "emotions").map(
    (item): [string, string] => [
      itemText(item, "emotion"),
      itemText(item, "asset"),
    ],
  );
  character.modules = relatedList(related, "modules").map((item) =>
    itemText(item, "module_id"),
  );
  character.sdData = relatedList(related, "sdData").map(
    (item): [string, string] => [
      itemText(item, "key"),
      itemText(item, "value"),
    ],
  );
}

function customScriptRow(item: unknown): z.infer<typeof customScriptSchema> {
  const row: {
    comment: string;
    in: string;
    out: string;
    type: string;
    flag?: string;
    ableFlag?: boolean;
  } = {
    comment: nullableText(itemField(item, "comment")) ?? "",
    in: nullableText(itemField(item, "input_text")) ?? "",
    out: nullableText(itemField(item, "output_text")) ?? "",
    type: nullableText(itemField(item, "script_type")) ?? "",
  };
  const flag = nullableText(itemField(item, "flag"));
  if (flag !== null) row.flag = flag;
  const ableFlag = nullableBoolean(itemField(item, "able_flag"));
  if (ableFlag !== null) row.ableFlag = ableFlag;
  return customScriptSchema.parse(row);
}

function applyScriptColumns(character: RebuiltCharacter, related: object): void {
  const scripts = relatedList(related, "scripts");
  character.customscript = scripts
    .filter((item) => itemField(item, "script_kind") === "custom")
    .map(customScriptRow);
  character.triggerscript = scripts
    .filter((item) => itemField(item, "script_kind") === "trigger")
    .map((item) =>
      triggerScriptPayloadSchema.parse(
        decodeJson(itemField(item, "trigger_payload")),
      ),
    );
}

function applyAssetColumns(character: RebuiltCharacter, related: object): void {
  const assets = relatedList(related, "assets");
  const additional = assets
    .filter((item) => itemField(item, "asset_source") === "additional")
    .map(
      (item): [string, string, string] => [
        nullableText(itemField(item, "name")) ?? "",
        nullableText(itemField(item, "uri")) ?? "",
        nullableText(itemField(item, "extension")) ?? "",
      ],
    );
  if (additional.length) character.additionalAssets = additional;
  const cards = assets
    .filter((item) => itemField(item, "asset_source") === "character-card")
    .map((item) => ({
      type: nullableText(itemField(item, "asset_type")) ?? "",
      uri: nullableText(itemField(item, "uri")) ?? "",
      name: nullableText(itemField(item, "name")) ?? "",
      ext: nullableText(itemField(item, "extension")) ?? "",
    }));
  if (cards.length) character.ccAssets = cards;
}

function chatFolderRow(item: unknown): ChatFolder {
  const row: ChatFolder = {
    id: nullableText(itemField(item, "folder_id")) ?? "",
    folded: nullableBoolean(itemField(item, "folded")) ?? false,
  };
  const name = nullableText(itemField(item, "name"));
  if (name !== null) row.name = name;
  const color = nullableText(itemField(item, "color"));
  if (color !== null) row.color = color;
  return row;
}

function applyDeepColumns(
  character: RebuiltCharacter,
  related: object,
): RebuiltCharacter {
  character.firstMessage ??= "";
  applyGreetingColumns(character, related);
  applyPairColumns(character, related);
  applyScriptColumns(character, related);
  applyAssetColumns(character, related);
  character.globalLore = relatedList(related, "lore").map(rebuildLore);
  return applyAttributes(character, relatedList(related, "attributes"));
}

/** Reassembles one character from its core row, relations and attributes. */
export function rebuildCharacter(
  row: object,
  related: object,
  options: { shallow?: boolean } = {},
): RebuiltCharacter {
  let character: RebuiltCharacter = {};
  const shallow = options.shallow === true;
  const rowKind = itemField(row, "kind");
  const rowId = nullableText(itemField(row, "id"));
  if (rowKind === "group") {
    character.type = "group";
    applyGroupColumns(character, related);
  }
  character = applyScalarColumns(character, row, shallow);
  character.name ??= "";
  character.chatPage ??= 0;
  character.tags = relatedList(related, "tags").map((item) =>
    itemText(item, "tag"),
  );
  character.chatFolders = relatedList(related, "chatFolders").map(
    chatFolderRow,
  );
  if (!shallow) character = applyDeepColumns(character, related);
  character.chaId = rowId ?? "";
  character.chats = relatedList(related, "chats");
  return character;
}
