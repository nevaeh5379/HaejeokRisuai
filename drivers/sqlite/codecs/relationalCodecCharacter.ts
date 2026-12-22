// Legacy character splitter/rebuilder: flattens a character document into
// `character.*` rows and reassembles one from its relation rows.

import { z } from "zod";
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
} from "../../common/relationalRows.ts";
import type { JsonObject, JsonValue } from "../../../shared/protocol/json.ts";
import { decodeJsonValue } from "./jsonCodec.ts";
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
  itemField,
  jsonColumn,
  jsonValue,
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

const rawChatFolderSchema = z.looseObject({
  id: z.unknown().optional(),
  name: z.unknown().optional(),
  color: z.unknown().optional(),
  folded: z.unknown().optional(),
});

const rawScriptSchema = z.looseObject({
  comment: z.unknown().optional(),
  in: z.unknown().optional(),
  out: z.unknown().optional(),
  type: z.unknown().optional(),
  flag: z.unknown().optional(),
  ableFlag: z.unknown().optional(),
});

const rawCardAssetSchema = z.looseObject({
  type: z.unknown().optional(),
  uri: z.unknown().optional(),
  name: z.unknown().optional(),
  ext: z.unknown().optional(),
});

const rawCharacterSourceSchema = z.looseObject({
  type: z.unknown().optional(),
  name: z.unknown().optional(),
  firstMessage: z.unknown().optional(),
  chatPage: z.unknown().optional(),
  image: z.unknown().optional(),
  desc: z.unknown().optional(),
  notes: z.unknown().optional(),
  creatorNotes: z.unknown().optional(),
  systemPrompt: z.unknown().optional(),
  postHistoryInstructions: z.unknown().optional(),
  personality: z.unknown().optional(),
  scenario: z.unknown().optional(),
  exampleMessage: z.unknown().optional(),
  creator: z.unknown().optional(),
  characterVersion: z.unknown().optional(),
  nickname: z.unknown().optional(),
  viewScreen: z.unknown().optional(),
  firstMsgIndex: z.unknown().optional(),
  utilityBot: z.unknown().optional(),
  private: z.unknown().optional(),
  realmId: z.unknown().optional(),
  license: z.unknown().optional(),
  defaultVariables: z.unknown().optional(),
  additionalText: z.unknown().optional(),
  translatorNote: z.unknown().optional(),
  backgroundHTML: z.unknown().optional(),
  backgroundCSS: z.unknown().optional(),
  creation_date: z.unknown().optional(),
  modification_date: z.unknown().optional(),
  lastInteraction: z.unknown().optional(),
  trashTime: z.unknown().optional(),
});

const storedCharacterRowSchema = z.looseObject({
  id: z.unknown().optional(),
  kind: z.unknown().optional(),
});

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

function biasRows(id: string, list: readonly JsonValue[]): CharacterBiasRow[] {
  return mappedRows(list, (item, position): CharacterBiasRow | null => {
    if (!Array.isArray(item) || item.length < 2) return null;
    const phrase = item[0];
    const bias = item[1];
    if (typeof phrase !== "string" || typeof bias !== "number") return null;
    return { character_id: id, position, phrase, bias };
  });
}

function pairRows<T>(
  id: string,
  list: readonly JsonValue[],
  build: (characterId: string, position: number, a: string, b: string) => T,
): T[] {
  return mappedRows(list, (item, position) => {
    if (!Array.isArray(item) || item.length < 2) return null;
    const a = item[0];
    const b = item[1];
    if (typeof a !== "string" || typeof b !== "string") return null;
    return build(id, position, a, b);
  });
}

function chatFolderRows(
  id: string,
  list: readonly JsonValue[],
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
  list: readonly JsonValue[],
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
        trigger_payload: kind === "custom" ? null : jsonColumn(script),
      };
    },
  );
}

function tupleText(
  items: readonly JsonValue[],
  index: number,
): string | null {
  const value = items.at(index);
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  throw new Error("Expected asset text");
}

function additionalAssetRow(
  id: string,
  asset: JsonValue,
  position: number,
): CharacterAssetRow {
  const items = Array.isArray(asset) ? asset : [];
  return {
    character_id: id,
    position,
    asset_source: "additional",
    asset_type: null,
    uri: tupleText(items, 1),
    name: tupleText(items, 0),
    extension: tupleText(items, 2),
    extra_value: null,
  };
}

function cardAssetRow(
  id: string,
  asset: JsonValue,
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
  const additional = relationalList(source, "additionalAssets");
  const cards = relationalList(source, "ccAssets");
  const offset = additional.length;
  return [
    ...additional.map((asset, position) =>
      additionalAssetRow(id, asset, position),
    ),
    ...cards.map((asset, position) =>
      cardAssetRow(id, asset, offset + position),
    ),
  ];
}

function groupMemberRows(id: string, source: object): CharacterGroupMemberRow[] {
  const characters = relationalList(source, "characters");
  const talks = relationalList(source, "characterTalks");
  const actives = relationalList(source, "characterActive");
  return stringRows(characters, (characterId, position) => ({
    group_id: id,
    position,
    character_id: characterId,
    talk_weight: nullableNumber(talks[position]),
    active: nullableBoolean(actives[position]),
  }));
}

function characterCoreRow(row: object, source: object): CharacterCoreRow {
  const parsed = rawCharacterSourceSchema.parse(source);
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
    lore: splitLore({ character_id: row.id }, relationalList(source, "globalLore")),
  };
}

// ---------------------------------------------------------------- rebuild

function applyScalarColumns(
  character: JsonObject,
  row: object,
  shallow: boolean,
): void {
  const rowValues = new Map<string, unknown>(Object.entries(row));
  for (const [property, column] of Object.entries(characterScalars(shallow))) {
    const raw = rowValues.get(column);
    if (raw === null || raw === undefined) continue;
    character[property] = CHARACTER_BIGINT_COLUMNS.has(column)
      ? Number(raw)
      : jsonValue(raw);
  }
}

function applyGroupColumns(character: JsonObject, related: object): void {
  const members = relatedList(related, "groupMembers");
  character.characters = members.map((item) =>
    itemField(item, "character_id"),
  );
  character.characterTalks = members.map((item) => {
    const weight = itemField(item, "talk_weight");
    return weight === null ? 0 : Number(weight);
  });
  character.characterActive = members.map((item) =>
    itemField(item, "active") ?? true,
  );
}

function applyGreetingColumns(character: JsonObject, related: object): void {
  const greetings = relatedList(related, "greetings");
  character.alternateGreetings = greetings
    .filter((item) => itemField(item, "greeting_type") === "alternate")
    .map((item) => itemField(item, "content"));
  if (
    greetings.some((item) => itemField(item, "greeting_type") === "group-only")
  ) {
    character.group_only_greetings = greetings
      .filter((item) => itemField(item, "greeting_type") === "group-only")
      .map((item) => itemField(item, "content"));
  }
}

function applyPairColumns(character: JsonObject, related: object): void {
  character.bias = relatedList(related, "biases").map((item) => [
    itemField(item, "phrase"),
    Number(itemField(item, "bias")),
  ]);
  character.emotionImages = relatedList(related, "emotions").map((item) => [
    itemField(item, "emotion"),
    itemField(item, "asset"),
  ]);
  character.modules = relatedList(related, "modules").map((item) =>
    itemField(item, "module_id"),
  );
  character.sdData = relatedList(related, "sdData").map((item) => [
    itemField(item, "key"),
    itemField(item, "value"),
  ]);
}

function customScriptRow(item: unknown): JsonObject {
  const row: JsonObject = {
    comment: itemField(item, "comment") ?? "",
    in: itemField(item, "input_text") ?? "",
    out: itemField(item, "output_text") ?? "",
    type: itemField(item, "script_type") ?? "",
  };
  const flag = itemField(item, "flag");
  if (flag !== null) row.flag = flag;
  const ableFlag = itemField(item, "able_flag");
  if (ableFlag !== null) row.ableFlag = ableFlag;
  return row;
}

function applyScriptColumns(character: JsonObject, related: object): void {
  const scripts = relatedList(related, "scripts");
  character.customscript = scripts
    .filter((item) => itemField(item, "script_kind") === "custom")
    .map(customScriptRow);
  character.triggerscript = scripts
    .filter((item) => itemField(item, "script_kind") === "trigger")
    .map((item) =>
      jsonValue(decodeJsonValue(itemField(item, "trigger_payload"))),
    );
}

function applyAssetColumns(character: JsonObject, related: object): void {
  const assets = relatedList(related, "assets");
  const additional = assets
    .filter((item) => itemField(item, "asset_source") === "additional")
    .map((item) => [
      itemField(item, "name"),
      itemField(item, "uri"),
      itemField(item, "extension"),
    ]);
  if (additional.length) character.additionalAssets = additional;
  const cards = assets
    .filter((item) => itemField(item, "asset_source") === "character-card")
    .map((item) => ({
      type: itemField(item, "asset_type"),
      uri: itemField(item, "uri"),
      name: itemField(item, "name"),
      ext: itemField(item, "extension"),
    }));
  if (cards.length) character.ccAssets = cards;
}

function chatFolderRow(item: unknown): JsonObject {
  const row: JsonObject = { id: itemField(item, "folder_id") };
  const name = itemField(item, "name");
  if (name !== null) row.name = name;
  const color = itemField(item, "color");
  if (color !== null) row.color = color;
  row.folded = itemField(item, "folded");
  return row;
}

function applyDeepColumns(character: JsonObject, related: object): void {
  character.firstMessage ??= "";
  applyGreetingColumns(character, related);
  applyPairColumns(character, related);
  applyScriptColumns(character, related);
  applyAssetColumns(character, related);
  character.globalLore = relatedList(related, "lore").map(rebuildLore);
  applyAttributes(character, relatedList(related, "attributes"));
}

/** Reassembles one character from its core row, relations and attributes. */
export function rebuildCharacter(
  row: object,
  related: object,
  options: { shallow?: boolean } = {},
): JsonObject {
  const character: JsonObject = {};
  const shallow = options.shallow === true;
  const parsedRow = storedCharacterRowSchema.parse(row);
  if (parsedRow.kind === "group") {
    character.type = "group";
    applyGroupColumns(character, related);
  }
  applyScalarColumns(character, row, shallow);
  character.name ??= "";
  character.chatPage ??= 0;
  character.tags = relatedList(related, "tags").map((item) =>
    itemField(item, "tag"),
  );
  character.chatFolders = relatedList(related, "chatFolders").map(
    chatFolderRow,
  );
  if (!shallow) applyDeepColumns(character, related);
  character.chaId = jsonValue(parsedRow.id);
  character.chats = relatedList(related, "chats");
  return character;
}