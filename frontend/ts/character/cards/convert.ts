import { v4 as uuidv4 } from "uuid";
import { defaultSdDataFunc } from "../../storage/presets/presetDefaults";
import type { JsonValue } from "@risuai/protocol/json.ts";
import type {
  charBookExtensions,
  loreBook,
  loreSettings,
} from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type {
  charBookEntry,
  CharacterBook,
  CharacterCardV2Risu,
  OldTavernChar,
} from "./types";

/** Result of converting an optional character book. 선택적 캐릭터북 변환 결과입니다. */
type CharbookConversion = {
  lorebook: loreBook[];
  loresettings: loreSettings | undefined;
  loreExt: charBookExtensions | undefined;
};

/**
 * Converts the optional character book attached to an off-spec card.
 * 오프 스펙 카드에 첨부된 선택적 캐릭터북을 변환합니다.
 */
function convertOptionalCharbook(
  charbook: CharacterBook | null | undefined,
): CharbookConversion {
  const empty: CharbookConversion = {
    lorebook: [],
    loresettings: undefined,
    loreExt: undefined,
  };
  if (!charbook) return empty;
  return convertCharbook({ ...empty, charbook });
}

export function convertOffSpecCards(
  charaData: OldTavernChar | CharacterCardV2Risu,
  imgp: string | undefined = undefined,
): character {
  const data = charaData.spec_version === "2.0" ? charaData.data : charaData;
  const charbook =
    charaData.spec_version === "2.0" ? charaData.data.character_book : null;
  const converted = convertOptionalCharbook(charbook);

  return {
    name: data.name,
    firstMessage: data.first_mes,
    desc: data.description,
    notes: "",
    chats: [
      {
        message: [],
        note: "",
        name: "Chat 1",
        localLore: [],
      },
    ],
    chatPage: 0,
    image: imgp,
    emotionImages: [],
    bias: [],
    globalLore: converted.lorebook,
    viewScreen: "none",
    chaId: uuidv4(),
    sdData: defaultSdDataFunc(),
    utilityBot: false,
    customscript: [],
    exampleMessage: data.mes_example,
    creatorNotes: "",
    systemPrompt:
      charaData.spec_version === "2.0"
        ? charaData.data.system_prompt
        : "",
    postHistoryInstructions:
      charaData.spec_version === "2.0"
        ? charaData.data.post_history_instructions
        : "",
    alternateGreetings: [],
    tags: [],
    creator: "",
    characterVersion: "",
    personality: data.personality,
    scenario: data.scenario,
    firstMsgIndex: -1,
    replaceGlobalNote: "",
    triggerscript: [],
    additionalText: "",
    loreExt: converted.loreExt,
    loreSettings: converted.loresettings,
    chatFolders: [],
  };
}

/**
 * Narrows a raw entry mode string to the known lorebook mode union.
 * 원시 모드 문자열을 잘 알려진 loreBook 모드 유니온으로 좁힙니다.
 */
function toLoreMode(mode: string | undefined): loreBook["mode"] {
  if (mode === "multiple") return "multiple";
  if (mode === "constant") return "constant";
  if (mode === "normal") return "normal";
  if (mode === "child") return "child";
  if (mode === "folder") return "folder";
  return "normal";
}

/**
 * Narrows a JSON value to a number, undefined for any other value.
 * JSON 값을 숫자로 좁히며, 그 외 값에는 undefined를 반환합니다.
 */
function jsonNumber(value: JsonValue | undefined): number | undefined {
  return typeof value === "number" ? value : undefined;
}

/**
 * Narrows a JSON value to a lore cache object, null when malformed.
 * JSON 값을 loreBook 캐시 객트로 좁히며, 잘못된 경우 undefined를 반환합니다.
 */
function toLoreCache(value: JsonValue | undefined): loreBook["loreCache"] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const key = value.key;
  const data = value.data;
  if (typeof key !== "string" || !Array.isArray(data)) return undefined;
  const entries: string[] = [];
  for (const item of data) {
    if (typeof item !== "string") return undefined;
    entries.push(item);
  }
  return { key, data: entries };
}

/**
 * Prefixes each key with a marker line, prepending the result to content.
 * 각 키에 마커 줄을 붙여 결과를 콘텐츠 앞에 추가합니다.
 */
function applyKeyMarkers(
  keys: string[],
  marker: string,
  content: string,
): string {
  let next = content;
  for (const key of keys) {
    next = `${marker} ${key}\n` + next;
  }
  return next;
}

/**
 * Applies selective-key logic markers, mutating the entry in place.
 * 선택적 키 논리 마커를 적용하며 엔트리를 제자리에서 변경합니다.
 */
function applySelectiveLogic(book: charBookEntry, content: string): string {
  const extensions = book.extensions;
  if (
    typeof extensions.selectiveLogic !== "number" ||
    !book.secondary_keys ||
    book.secondary_keys.length === 0
  ) {
    return content;
  }

  if (
    extensions.selectiveLogic === 1 ||
    extensions.selectiveLogic === 2 ||
    extensions.selectiveLogic === 3
  ) {
    book.selective = false;
  }

  switch (extensions.selectiveLogic) {
    case 1:
      return `@@exclude_keys_all ${book.secondary_keys.join(",")}\n` + content;
    case 2:
      return applyKeyMarkers(book.secondary_keys, "@@exclude_keys", content);
    case 3:
      return applyKeyMarkers(book.secondary_keys, "@@additional_keys", content);
    default:
      return content;
  }
}

/**
 * Migrates probability and position extension markers into the content.
 * 확률 및 위치 확장 마커를 콘텐츠로 변환합니다.
 */
function migratePositionMarkers(book: charBookEntry, content: string): string {
  let next = content;
  const extensions = book.extensions;

  if (
    extensions.useProbability &&
    extensions.probability !== undefined &&
    extensions.probability !== 100
  ) {
    next = `@@probability ${extensions.probability}\n` + next;
    delete extensions.useProbability;
    delete extensions.probability;
  }
  if (
    extensions.position === 4 &&
    typeof extensions.depth === "number" &&
    typeof extensions.role === "number"
  ) {
    next =
      `@@depth ${extensions.depth}\n@@role ${["system", "user", "assistant"][extensions.role]}\n` +
      next;
    delete extensions.position;
    delete extensions.depth;
    delete extensions.role;
  }
  return next;
}

/**
 * Migrates legacy entry extensions into content markers, mutating in place.
 * 레거시 엔트리 확장 콘텐츠를 마커로 변환하며 제자리에서 변경합니다.
 */
function migrateEntryContent(book: charBookEntry, content: string): string {
  let next = migratePositionMarkers(book, content);
  const extensions = book.extensions;

  next = applySelectiveLogic(book, next);
  if (typeof extensions.delay === "number" && extensions.delay > 0) {
    next = `@@activate_only_after ${extensions.delay}\n` + next;
    delete extensions.delay;
  }
  if (extensions.match_whole_words === true) {
    next = `@@match_full_word\n` + next;
    delete extensions.match_whole_words;
  }
  if (extensions.match_whole_words === false) {
    next = `@@match_partial_word\n` + next;
    delete extensions.match_whole_words;
  }
  return next;
}

/**
 * Builds a legacy lorebook entry from a character book entry.
 * 캐릭터북 엔트리로부터 레거시 loreBook 엔트리를 생성합니다.
 */
function buildLoreBookEntry(book: charBookEntry, content: string): loreBook {
  return {
    key: book.keys.join(", "),
    secondkey: book.secondary_keys?.join(", ") ?? "",
    insertorder: book.insertion_order,
    comment: book.name ?? book.comment ?? "",
    content,
    mode: toLoreMode(book.mode),
    alwaysActive: book.constant ?? false,
    selective: book.selective ?? false,
    extentions: {
      ...book.extensions,
      risu_case_sensitive: book.case_sensitive ?? false,
    },
    activationPercent: jsonNumber(book.extensions.risu_activationPercent),
    loreCache: toLoreCache(book.extensions.risu_loreCache),
    useRegex: book.use_regex ?? false,
    folder: book.folder,
  };
}

export function convertCharbook(arg: {
  lorebook: loreBook[];
  charbook: CharacterBook;
  loresettings?: loreSettings;
  loreExt: charBookExtensions | undefined;
}) {
  const { lorebook, charbook } = arg;
  let { loresettings } = arg;
  const tokenBudget = charbook.token_budget;
  const scanDepth = charbook.scan_depth;
  const recursiveScanning = charbook.recursive_scanning;
  if (
    typeof tokenBudget === "number" &&
    typeof scanDepth === "number" &&
    typeof recursiveScanning === "boolean"
  ) {
    loresettings = {
      tokenBudget,
      scanDepth,
      recursiveScanning,
      fullWordMatching: charbook.extensions.risu_fullWordMatching ?? false,
    };
  }

  const loreExt = charbook.extensions;

  for (const book of charbook.entries) {
    if (book.use_regex && !book.keys.at(0)?.startsWith("/")) {
      book.use_regex = false;
    }
    const content = migrateEntryContent(book, book.content);
    lorebook.push(buildLoreBookEntry(book, content));
  }

  return {
    lorebook,
    loresettings,
    loreExt,
  };
}
