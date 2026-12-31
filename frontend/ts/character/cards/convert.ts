import { v4 as uuidv4 } from "uuid";
import { defaultSdDataFunc } from "../../storage/presets/presetDefaults";
import type {
  charBookExtensions,
  loreBook,
  loreSettings,
} from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type {
  charBookEntry,
  CharacterBook,
  LegacyCard,
} from "./importTypes";

/**
 * Converts an off-spec legacy character card into a legacy character object.
 * 오프 스펙 레거시 캐릭터 카드를 레거시 캐릭터 객체로 변환함.
 *
 * @param charaData - Parsed legacy card. 파싱된 레거시 카드.
 * @param imgp - Optional saved image asset id. 선택적 저장 이미지 에셋 id.
 * @returns Legacy character object. 레거시 캐릭터 객체.
 */
export function convertOffSpecCards(
  charaData: LegacyCard,
  imgp: string | undefined = undefined,
): character {
  return {
    name: charaData.name ?? "",
    firstMessage: charaData.first_mes ?? "",
    desc: charaData.description ?? "",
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
    globalLore: [],
    viewScreen: "none",
    chaId: uuidv4(),
    sdData: defaultSdDataFunc(),
    utilityBot: false,
    customscript: [],
    exampleMessage: charaData.mes_example ?? "",
    creatorNotes: "",
    systemPrompt: "",
    postHistoryInstructions: "",
    alternateGreetings: [],
    tags: [],
    creator: "",
    characterVersion: "",
    personality: charaData.personality ?? "",
    scenario: charaData.scenario ?? "",
    firstMsgIndex: -1,
    replaceGlobalNote: "",
    triggerscript: [],
    additionalText: "",
    loreExt: undefined,
    loreSettings: undefined,
    chatFolders: [],
  };
}

/**
 * Narrows a raw entry mode string to the known lorebook mode union.
 * 원시 모드 문자열을 잘 알려진 loreBook 모드 유니온으로 좁힙니다.
 */
function toLoreMode(mode: string | null | undefined): loreBook["mode"] {
  if (mode === "multiple") return "multiple";
  if (mode === "constant") return "constant";
  if (mode === "normal") return "normal";
  if (mode === "child") return "child";
  if (mode === "folder") return "folder";
  return "normal";
}

/**
 * Prefixes each key with a marker line, prepending the result to content.
 * 각 키에 마커 줄을 붙여 결과를 콘텐츠 앞에 추가함.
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
 * 선택적 키 논리 마커를 적용하며 엔트리를 제자리에서 변경함.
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
 * 확률 및 위치 확장 마커를 콘텐츠로 변환함.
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
 * 레거시 엔트리 확장 콘텐츠를 마커로 변환하며 제자리에서 변경함.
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
 * 캐릭터북 엔트리로부터 레거시 loreBook 엔트리를 생성함.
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
    activationPercent: book.extensions.risu_activationPercent,
    loreCache: book.extensions.risu_loreCache,
    useRegex: book.use_regex ?? false,
    folder: book.folder ?? undefined,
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
