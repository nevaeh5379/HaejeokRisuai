import { safeStructuredClone } from "../../util/polyfill";
import type { CharacterCardV3, LorebookEntry } from "@risuai/ccardlib";
import type { JsonValue } from "@risuai/protocol/json.ts";
import type { charBookExtensions } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { charBookEntry, CharacterCardV2Risu } from "./types";

export type RisuaiV2Extensions = NonNullable<
  CharacterCardV2Risu["data"]["extensions"]["risuai"]
> & { vits: Record<string, string> };

export type CharacterCardV2RisuWithExtensions = Omit<
  CharacterCardV2Risu,
  "data"
> & {
  data: Omit<CharacterCardV2Risu["data"], "extensions"> & {
    extensions: Omit<
      CharacterCardV2Risu["data"]["extensions"],
      "risuai"
    > & {
      risuai: RisuaiV2Extensions;
    };
  };
};

// Extended LorebookEntry with Risuai specific fields
export type RisuLorebookEntry = LorebookEntry & {
  mode?: string;
  folder?: string;
};

/** Shared LorebookEntry fields built from one legacy lorebook entry.
 * 하나의 레거시 loreBook 엔트리에서 생성되는 LorebookEntry 공통 필드입니다. */
type BaseLoreFields = {
  keys: string[];
  secondary_keys: string[] | undefined;
  content: string;
  extensions: charBookExtensions;
  enabled: true;
  insertion_order: number;
  constant: boolean;
  selective: boolean;
  name: string;
  comment: string;
  case_sensitive: boolean;
};

/**
 * Builds the shared LorebookEntry fields from one legacy lorebook entry.
 * 하나의 레거시 loreBook 엔트리에서 LorebookEntry 공통 필드를 생성합니다.
 */
function buildLorebookBase(
  lore: character["globalLore"][number],
): BaseLoreFields {
  const ext: {
    risu_case_sensitive?: boolean;
    risu_activationPercent?: number;
    risu_loreCache?: { key: string; data: string[] };
  } = safeStructuredClone(lore.extentions ?? {});
  const caseSensitive = ext.risu_case_sensitive ?? false;
  ext.risu_activationPercent = lore.activationPercent;
  ext.risu_loreCache = lore.loreCache;

  return {
    keys: lore.key.split(",").map((r) => r.trim()),
    secondary_keys: lore.selective
      ? lore.secondkey.split(",").map((r) => r.trim())
      : undefined,
    content: lore.content,
    extensions: ext,
    enabled: true,
    insertion_order: lore.insertorder,
    constant: lore.alwaysActive,
    selective: lore.selective,
    name: lore.comment,
    comment: lore.comment,
    case_sensitive: caseSensitive,
  };
}

/**
 * Builds the Risu v2 extension payload of a card.
 * 카드의 Risu v2 확장 페이로드를 생성합니다.
 */
function buildRisuaiV2Extensions(char: character): RisuaiV2Extensions {
  return {
    // emotions: char.emotionImages,
    bias: char.bias,
    viewScreen: char.viewScreen,
    customScripts: char.customscript,
    utilityBot: char.utilityBot,
    sdData: char.sdData,
    // additionalAssets: char.additionalAssets,
    backgroundHTML: char.backgroundHTML,
    license: char.license,
    triggerscript: char.triggerscript,
    additionalText: char.additionalText,
    virtualscript: "", //removed dude to security issue
    largePortrait: char.largePortrait,
    lorePlus: char.lorePlus,
    inlayViewScreen: char.inlayViewScreen,
    newGenData: char.newGenData,
    vits: {},
  };
}

/**
 * Applies the fullWordMatching mirror onto the character's lore extensions.
 * 전역 단어 일치 미러를 캐릭터의 로어 확장에 적용합니다.
 */
function syncLoreExtFullWordMatching(char: character): void {
  char.loreExt ??= {};

  char.loreExt.risu_fullWordMatching =
    char.loreSettings?.fullWordMatching ?? false;
}

/**
 * Builds the shared character_book payload of a card.
 * 카드의 공통 character_book 페이로드를 생성합니다.
 */
function buildCharacterBook<T>(char: character, entries: T[]) {
  return {
    scan_depth: char.loreSettings?.scanDepth,
    token_budget: char.loreSettings?.tokenBudget,
    recursive_scanning: char.loreSettings?.recursiveScanning,
    extensions: char.loreExt ?? {},
    entries,
  };
}

/**
 * Builds the creator/version metadata fields of a card.
 * 카드의 제작자/버전 메타데이터 필드를 생성합니다.
 */
function buildCardMeta(char: character) {
  return {
    creator: char.additionalData?.creator ?? "",
    character_version: `${char.additionalData?.character_version}` || "",
  };
}

export function createBaseV2(char: character) {
  const charBook: charBookEntry[] = [];
  for (const lore of char.globalLore) {
    charBook.push({
      ...buildLorebookBase(lore),
      mode: lore.mode,
      folder: lore.folder,
    });
  }
  syncLoreExtFullWordMatching(char);

  const extraExtensions: { [key: string]: JsonValue | undefined } = {};
  for (const key in char.extentions) {
    if (key === "risuai" || key === "depth_prompt") continue;
    extraExtensions[key] = char.extentions[key];
  }

  const card: CharacterCardV2RisuWithExtensions = {
    spec: "chara_card_v2",
    spec_version: "2.0",
    data: {
      name: char.name,
      description: char.desc,
      personality: char.personality,
      scenario: char.scenario,
      first_mes: char.firstMessage,
      mes_example: char.exampleMessage,
      creator_notes: char.creatorNotes,
      system_prompt: char.systemPrompt,
      post_history_instructions: char.replaceGlobalNote,
      alternate_greetings: char.alternateGreetings,
      character_book: buildCharacterBook(char, charBook),
      tags: char.tags,
      ...buildCardMeta(char),
      extensions: {
        risuai: buildRisuaiV2Extensions(char),
        depth_prompt: char.depth_prompt,
        ...extraExtensions,
      },
    },
  };

  return card;
}

/** Typed Risu v3 extension payload of a card. 카드의 타입 지정 Risu v3 확장 페이로드입니다. */
export type RisuaiV3Extensions = {
  bias?: [string, number][];
  viewScreen?: character["viewScreen"];
  customScripts?: character["customscript"];
  utilityBot?: boolean;
  sdData?: [string, string][];
  backgroundHTML?: string;
  license?: string;
  triggerscript?: character["triggerscript"];
  additionalText?: string;
  virtualscript?: string;
  largePortrait?: boolean;
  lorePlus?: boolean;
  inlayViewScreen?: boolean;
  newGenData?: character["newGenData"];
  vits?: Record<string, string>;
  lowLevelAccess?: boolean;
  defaultVariables?: string;
  prebuiltAssetCommand?: boolean | string;
  prebuiltAssetExclude?: string[];
  prebuiltAssetStyle?: string;
  toggles?: string;
  moduleNamespace?: string;
  hideChatIcon?: boolean;
  onboarding?: character["onboarding"];
};

/**
 * Builds the Risu v3 extension payload of a card.
 * 카드의 Risu v3 확장 페이로드를 생성합니다.
 */
function buildRisuaiV3Extensions(char: character): RisuaiV3Extensions {
  return {
    bias: char.bias,
    viewScreen: char.viewScreen,
    customScripts: char.customscript,
    utilityBot: char.utilityBot,
    sdData: char.sdData,
    backgroundHTML: char.backgroundHTML,
    license: char.license,
    triggerscript: char.triggerscript,
    additionalText: char.additionalText,
    virtualscript: "", //removed dude to security issue
    largePortrait: char.largePortrait,
    lorePlus: char.lorePlus,
    inlayViewScreen: char.inlayViewScreen,
    newGenData: char.newGenData,
    vits: {},
    lowLevelAccess: char.lowLevelAccess ?? false,
    defaultVariables: char.defaultVariables ?? "",
    prebuiltAssetCommand: char.prebuiltAssetCommand ?? "",
    prebuiltAssetExclude: char.prebuiltAssetExclude ?? [],
    prebuiltAssetStyle: char.prebuiltAssetStyle ?? "",
    toggles: char.customModuleToggle ?? "",
    moduleNamespace: char.moduleNamespace,
    hideChatIcon: char.hideChatIcon ?? false,
    onboarding: char.onboarding,
  };
}

/** Result of building a v3 card: the card plus its typed Risu extensions.
 * v3 카드 빌드 결과: 카드와 타입 지정 Risu 확장 페이로드입니다. */
export type BaseV3Build = {
  card: CharacterCardV3;
  risuai: RisuaiV3Extensions;
};

/**
 * Collects the v3 card asset list from the character's stored assets.
 * 캐릭터의 저장된 에셋으로 v3 카드 에셋 목록을 수집합니다.
 */
function collectV3Assets(
  char: character,
): Array<{ type: string; uri: string; name: string; ext: string }> {
  const assets = safeStructuredClone(char.ccAssets ?? []);

  if (char.additionalAssets) {
    for (const asset of char.additionalAssets) {
      assets.push({
        type: "x-risu-asset",
        uri: asset[1],
        name: asset[0],
        ext: asset[2] || "png",
      });
    }
  }

  for (const asset of char.emotionImages) {
    assets.push({
      type: "emotion",
      uri: asset[1],
      name: asset[0],
      ext: "png",
    });
  }

  if (!assets.some((asset) => asset.type === "icon" && asset.name === "main")) {
    assets.push({
      type: "icon",
      uri: "ccdefault:",
      name: "main",
      ext: "png",
    });
  }
  return assets;
}

/**
 * Collects the v3 lorebook entries from the character's global lore.
 * 캐릭터의 전역 로어에서 v3 loreBook 엔트리를 수집합니다.
 */
function collectV3Lorebook(char: character): RisuLorebookEntry[] {
  const charBook: RisuLorebookEntry[] = [];
  for (const lore of char.globalLore) {
    charBook.push({
      ...buildLorebookBase(lore),
      use_regex: lore.useRegex ?? false,
      mode: lore.mode,
      folder: lore.folder,
    });
  }
  return charBook;
}

/**
 * Builds the v3-only optional metadata fields.
 * v3 전용 선택적 메타데이터 필드를 생성합니다.
 */
function buildV3Meta(char: character) {
  return {
    group_only_greetings: char.group_only_greetings ?? [],
    nickname: char.nickname ?? "",
    source: char.source ?? [],
    creation_date: char.creation_date ?? 0,
  };
}

/**
 * Builds the v3 card and its typed Risu extensions.
 * v3 카드와 타입 지정 Risu 확장 페이로드를 빌드합니다.
 */
export function buildBaseV3(char: character): BaseV3Build {
  const assets = collectV3Assets(char);
  const charBook = collectV3Lorebook(char);
  syncLoreExtFullWordMatching(char);

  const risuai = buildRisuaiV3Extensions(char);
  const extensions: CharacterCardV3["data"]["extensions"] = {
    risuai,
    depth_prompt: char.depth_prompt,
  };

  if (char.extentions) {
    for (const key in char.extentions) {
      if (key === "risuai" || key === "depth_prompt") continue;
      extensions[key] = char.extentions[key];
    }
  }

  const card: CharacterCardV3 = {
    spec: "chara_card_v3",
    spec_version: "3.0",
    data: {
      name: char.name,
      description: char.desc,
      personality: char.personality,
      scenario: char.scenario,
      first_mes: char.firstMessage,
      mes_example: char.exampleMessage,
      creator_notes: char.creatorNotes,
      system_prompt: char.systemPrompt,
      post_history_instructions: char.replaceGlobalNote,
      alternate_greetings: char.alternateGreetings,
      character_book: buildCharacterBook(char, charBook),
      tags: char.tags,
      ...buildCardMeta(char),
      extensions,
      ...buildV3Meta(char),
      modification_date: Math.floor(Date.now() / 1000),
      assets: assets,
    },
  };

  return { card, risuai };
}

export function createBaseV3(char: character): CharacterCardV3 {
  return buildBaseV3(char).card;
}
