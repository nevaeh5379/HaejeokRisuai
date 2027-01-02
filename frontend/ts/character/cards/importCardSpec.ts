import { v4 as uuidv4 } from "uuid";
import * as m from "src/paraglide/messages";
import { alertConfirm, alertError, alertNormal } from "../../gui/alert";
import { defaultSdDataFunc } from "../../storage/presets/presetDefaults";
import { saveAsset } from "../../core/globalApi.svelte";
import { sleep } from "../../util/util";
import { characterFormatUpdate } from "../operations";
import { createCharacterFromLegacy } from "../../plugins/legacyStorageBridge";
import { normalizeOnboarding } from "../onboarding";
import { getHubResources } from "./hubApi";
import { convertCharbook } from "./convert";
import { setImportProgress } from "./importShared";
import type { OnnxModelFiles } from "@risuai/protocol/domain/onnxModelFiles.ts";
import type {
  charBookExtensions,
  charExtensions,
  customscript,
  loreBook,
  loreSettings,
} from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type {
  CardImportOptions,
  CharaCardV3,
  CharacterBook,
  ImportAssetDict,
  RisuaiExtensions,
  SpecCard,
  V3Asset,
} from "./importTypes";

/** Accumulated import state of one card. 한 카드의 누적 가져오기 상태. */
type CollectedState = {
  image: string | undefined;
  emotions: [string, string][];
  bias: [string, number][];
  viewScreen: "none" | "emotion" | "imggen";
  customScripts: customscript[];
  utilityBot: boolean;
  sdData: [string, string][];
  extAssets: [string, string, string][];
  ccAssets: Array<{
    type: string;
    uri: string;
    name: string;
    ext: string;
  }>;
  vits: OnnxModelFiles | undefined;
};

/** Converted character book information. 변환된 캐릭터북 정보. */
type CharbookInfo = {
  lorebook: loreBook[];
  loresettings: loreSettings | undefined;
  loreExt: charBookExtensions | undefined;
};

/**
 * Falls back to an empty string for missing text.
 * 없는 문자열에 대해 빈 문자열로 대체함.
 *
 * @param value - Optional text. 선택적 문자열.
 * @returns Text or empty string. 문자열 또는 빈 문자열.
 */
function textOr(value: string | null | undefined): string {
  return value ?? "";
}

/**
 * Falls back to an empty list for missing arrays.
 * 없는 배열에 대해 빈 배열로 대체함.
 *
 * @param value - Optional list. 선택적 배열.
 * @returns List or empty list. 배열 또는 빈 배열.
 */
function orEmpty<T>(value: T[] | null | undefined): T[] {
  return value ?? [];
}

/**
 * Falls back to the given boolean default.
 * 주어진 불리언 기본값으로 대체함.
 *
 * @param value - Optional boolean. 선택적 불리언.
 * @param fallback - Default value. 기본값.
 * @returns Boolean value. 불리언 값.
 */
function boolOr(value: boolean | null | undefined, fallback: boolean): boolean {
  return value ?? fallback;
}

/**
 * Resolves an asset reference, throwing when a dictionary asset is missing.
 * 에셋 참조를 해석하며 사전 에셋이 없으면 예외를 던집니다.
 *
 * @param assetDict - Asset id dictionary. 에셋 id 사전.
 * @param key - Asset dictionary key. 에셋 사전 키.
 * @returns Resolved asset id. 해석된 에셋 id.
 */
function lookupAssetById(assetDict: ImportAssetDict, key: string): string {
  const imgp = assetDict[key];
  if (!imgp) {
    throw new Error("Error while importing, asset " + key + " not found");
  }
  return imgp;
}

/**
 * Resolves one base64/hub asset value into a stored asset id.
 * 하나의 base64/허브 에셋 값을 저장된 에셋 id로 해석함.
 *
 * @param value - Asset reference value. 에셋 참조 값.
 * @param mode - Import mode. 가져오기 모드.
 * @param assetDict - Asset id dictionary. 에셋 id 사전.
 * @param fileName - Optional file name. 선택적 파일 이름.
 * @returns Stored asset id. 저장된 에셋 id.
 */
async function resolveAssetValue(
  value: string,
  mode: "hub" | "normal",
  assetDict: ImportAssetDict,
  fileName = "",
): Promise<string> {
  if (value.startsWith("__asset:")) {
    return lookupAssetById(assetDict, value.replace("__asset:", ""));
  }
  const data =
    mode === "hub"
      ? await getHubResources(value)
      : Buffer.from(value, "base64");
  return saveAsset(data, "", fileName);
}

/**
 * Collects the v2 risuai emotion images.
 * v2 risuai 확장 emotion 이미지를 수집함.
 *
 * @param risuai - Typed risuai extension. 타입 표현 risuai 확장.
 * @param mode - Import mode. 가져오기 모드.
 * @param assetDict - Asset id dictionary. 에셋 id 사전.
 * @returns Emotion tuples. 감정 튜플 목록.
 */
async function collectEmotions(
  risuai: RisuaiExtensions,
  mode: "hub" | "normal",
  assetDict: ImportAssetDict,
): Promise<[string, string][]> {
  const emotions = risuai.emotions;
  if (!emotions) return [];
  const result: [string, string][] = [];
  for (let i = 0; i < emotions.length; i++) {
    setImportProgress("Loading... (Loading Emotions)", i, emotions.length);
    await sleep(10);
    const entry = emotions[i];
    const imgp = await resolveAssetValue(entry[1], mode, assetDict);
    result.push([entry[0], imgp]);
  }
  return result;
}

/**
 * Collects the v2 risuai additional assets.
 * v2 risuai 확장 추가 에셋을 수집함.
 *
 * @param risuai - Typed risuai extension. 타입 표현 risuai 확장.
 * @param mode - Import mode. 가져오기 모드.
 * @param assetDict - Asset id dictionary. 에셋 id 사전.
 * @returns Additional asset tuples. 추가 에셋 튜플 목록.
 */
async function collectAdditionalAssets(
  risuai: RisuaiExtensions,
  mode: "hub" | "normal",
  assetDict: ImportAssetDict,
): Promise<[string, string, string][]> {
  const assets = risuai.additionalAssets;
  if (!assets) return [];
  const result: [string, string, string][] = [];
  for (let i = 0; i < assets.length; i++) {
    setImportProgress("Loading... (Loading Assets)", i, assets.length);
    if (i % 100 === 0) await sleep(10);
    const entry = assets[i];
    let fileName = "";
    if (entry.length >= 3) fileName = entry[2];
    const imgp = await resolveAssetValue(entry[1], mode, assetDict, fileName);
    result.push([entry[0], imgp, fileName]);
  }
  return result;
}

/**
 * Collects the v2 risuai VITS model files.
 * v2 risuai 확장 VITS 모델 파일을 수집함.
 *
 * @param risuai - Typed risuai extension. 타입 표현 risuai 확장.
 * @param mode - Import mode. 가져오기 모드.
 * @param assetDict - Asset id dictionary. 에셋 id 사전.
 * @returns VITS model files, undefined when empty. VITS 모델 파일, 비어 있으면 undefined.
 */
async function collectVits(
  risuai: RisuaiExtensions,
  mode: "hub" | "normal",
  assetDict: ImportAssetDict,
): Promise<OnnxModelFiles | undefined> {
  const vitsFiles = risuai.vits;
  if (!vitsFiles) return undefined;
  const keys = Object.keys(vitsFiles);
  for (let i = 0; i < keys.length; i++) {
    setImportProgress("Loading... (Loading VITS)", i, keys.length);
    await sleep(10);
    const key = keys[i];
    vitsFiles[key] = await resolveAssetValue(vitsFiles[key], mode, assetDict);
  }
  if (keys.length === 0) return undefined;
  return {
    name: "Imported VITS",
    files: vitsFiles,
    id: uuidv4().replace(/-/g, ""),
  };
}

/**
 * Collects all v2 risuai extension assets into the state.
 * 모든 v2 risuai 확장 에셋을 상태에 수집함.
 *
 * @param risuai - Typed risuai extension. 타입 표현 risuai 확장.
 * @param mode - Import mode. 가져오기 모드.
 * @param assetDict - Asset id dictionary. 에셋 id 사전.
 * @param state - Accumulated state. 누적 상태.
 */
async function collectV2RisuAssets(
  risuai: RisuaiExtensions,
  mode: "hub" | "normal",
  assetDict: ImportAssetDict,
  state: CollectedState,
): Promise<void> {
  state.emotions = await collectEmotions(risuai, mode, assetDict);
  state.extAssets = await collectAdditionalAssets(risuai, mode, assetDict);
  state.vits = await collectVits(risuai, mode, assetDict);
}

/**
 * Resolves one v3 asset URI, null when the asset must be skipped.
 * v3 에셋 URI 하나를 해석하며 건너뛰어야 하면 null을 반환함.
 *
 * @param uri - Asset URI. 에셋 URI.
 * @param assetDict - Asset id dictionary. 에셋 id 사전.
 * @param image - Current main image id. 현재 메인 이미지 id.
 * @returns Asset id or null. 에셋 id 또는 null.
 */
async function resolveV3AssetUri(
  uri: string,
  assetDict: ImportAssetDict,
  image: string | undefined,
): Promise<string | null> {
  if (uri.startsWith("__asset:")) {
    return lookupAssetById(assetDict, uri.replace("__asset:", ""));
  }
  if (uri === "ccdefault:") return image ?? "";
  if (uri.startsWith("embeded://")) {
    return lookupAssetById(assetDict, uri.replace("embeded://", ""));
  }
  if (uri.startsWith("data:")) {
    const parts = uri.split(",");
    const b64 = parts.length > 1 ? parts[1] : "";
    if (b64.length >= 50 * 1024 * 1024) {
      void alertError("Data URI too large");
      return null;
    }
    return saveAsset(Buffer.from(b64, "base64"));
  }
  return null;
}

/**
 * Dispatches one resolved v3 asset into the collected state.
 * 해석된 v3 에셋 하나를 수집된 상태에 분기함.
 *
 * @param state - Accumulated state. 누적 상태.
 * @param asset - Normalized v3 asset. 정규화된 v3 에셋.
 * @param fileName - Asset file name. 에셋 파일 이름.
 * @param imgp - Resolved asset id. 해석된 에셋 id.
 */
function dispatchV3Asset(
  state: CollectedState,
  asset: V3Asset,
  fileName: string,
  imgp: string,
): void {
  if (asset.type === "emotion") state.emotions.push([fileName, imgp]);
  else if (asset.type === "x-risu-asset") {
    state.extAssets.push([fileName, imgp, asset.ext ?? "unknown"]);
  } else if (asset.type === "icon" && asset.name === "main") {
    state.image = imgp;
  } else {
    state.ccAssets.push({
      type: asset.type ?? "asset",
      uri: imgp,
      name: fileName,
      ext: asset.ext ?? "unknown",
    });
  }
}

/**
 * Collects the v3 card assets into the state.
 * v3 카드 에셋을 상태에 수집함.
 *
 * @param assets - Normalized v3 assets. 정규화된 v3 에셋.
 * @param assetDict - Asset id dictionary. 에셋 id 사전.
 * @param state - Accumulated state. 누적 상태.
 */
async function collectV3Assets(
  assets: V3Asset[],
  assetDict: ImportAssetDict,
  state: CollectedState,
): Promise<void> {
  for (let i = 0; i < assets.length; i++) {
    setImportProgress("Loading... (Assets)", i, assets.length);
    if (i % 100 === 0) await sleep(10);
    const asset = assets[i];
    let fileName = "";
    if (asset.name) fileName = asset.name;
    const imgp = await resolveV3AssetUri(asset.uri, assetDict, state.image);
    if (imgp === null) continue;
    dispatchV3Asset(state, asset, fileName, imgp);
  }
}

/**
 * Applies the risuai scalar settings onto the collected state.
 * risuai 스칼라 설정을 수집된 상태에 적용함.
 *
 * @param state - Accumulated state. 누적 상태.
 * @param risuai - Typed risuai extension. 타입 표현 risuai 확장.
 */
function applyRisuaiSettings(state: CollectedState, risuai: RisuaiExtensions): void {
  state.bias = risuai.bias ?? state.bias;
  state.viewScreen = risuai.viewScreen ?? state.viewScreen;
  state.customScripts = risuai.customScripts ?? state.customScripts;
  state.utilityBot = risuai.utilityBot ?? state.utilityBot;
  state.sdData = risuai.sdData ?? state.sdData;
}

/**
 * Converts the optional character book, mirroring the import pipeline.
 * 선택적 캐릭터북을 가져오기 파이프라인과 동일하게 변환함.
 *
 * @param charbook - Raw character book. 원본 캐릭터북.
 * @param overrideLorebook - Overriding lorebook list. 재정의할 loreBook 목록.
 * @returns Converted lorebook information. 변환된 loreBook 정보.
 */
function convertCharbookInfo(
  charbook: CharacterBook | null | undefined,
  overrideLorebook: loreBook[] | null | undefined,
): CharbookInfo {
  let lorebook: loreBook[] = overrideLorebook ?? [];
  let loresettings: loreSettings | undefined = undefined;
  let loreExt: charBookExtensions | undefined = undefined;
  if (charbook) {
    const converted = convertCharbook({
      lorebook: overrideLorebook ? [] : lorebook,
      charbook,
      loresettings,
      loreExt,
    });
    if (!overrideLorebook) lorebook = converted.lorebook;
    loresettings = converted.loresettings;
    loreExt = converted.loreExt;
  }
  return { lorebook, loresettings, loreExt };
}

/**
 * Builds the core fields of the legacy character object.
 * 레거시 캐릭터 객체의 핵심 필드를 생성함.
 *
 * @param data - Normalized card data. 정규화된 카드 데이터.
 * @param state - Accumulated state. 누적 상태.
 * @param charbookInfo - Converted character book. 변환된 캐릭터북.
 * @returns Legacy character. 레거시 캐릭터.
 */
function buildCharacterCore(
  data: SpecCard["data"],
  state: CollectedState,
  charbookInfo: CharbookInfo,
): character {
  return {
    name: data.name,
    triggerscript: [],
    additionalText: "",
    firstMessage: data.first_mes,
    desc: data.description,
    notes: "",
    chats: [{ message: [], note: "", name: "Chat 1", localLore: [] }],
    chatPage: 0,
    image: state.image,
    emotionImages: state.emotions,
    bias: state.bias,
    globalLore: charbookInfo.lorebook,
    viewScreen: state.viewScreen,
    chaId: uuidv4(),
    sdData: state.sdData,
    utilityBot: state.utilityBot,
    customscript: state.customScripts,
    exampleMessage: data.mes_example,
    creatorNotes: data.creator_notes,
    systemPrompt: data.system_prompt,
    postHistoryInstructions: "",
    alternateGreetings: data.alternate_greetings,
    tags: data.tags,
    creator: data.creator,
    characterVersion: data.character_version,
    personality: data.personality,
    scenario: data.scenario,
    firstMsgIndex: -1,
    removedQuotes: false,
    loreSettings: charbookInfo.loresettings,
    loreExt: charbookInfo.loreExt,
    additionalData: {
      tag: data.tags,
      creator: data.creator,
      character_version: data.character_version,
    },
    additionalAssets: state.extAssets,
    replaceGlobalNote: data.post_history_instructions,
    chatFolders: [],
  };
}

/**
 * Extracts character-level extension fields without the `risuai` payload.
 * `risuai` 페이로드를 제외한 캐릭터 레벨 확장 필드를 추출함.
 *
 * @param extensions - Card extensions. 카드 확장 객체.
 * @returns Character extensions. 캐릭터 확장 객체.
 */
function extractCharExtensions(
  extensions: SpecCard["data"]["extensions"],
): charExtensions {
  return {
    moduleSubModel: extensions.moduleSubModel,
    moduleSubModelRequestRules: extensions.moduleSubModelRequestRules,
    moduleNoneImage: extensions.moduleNoneImage,
    pngExif: extensions.pngExif,
    risuRealmImportId: extensions.risuRealmImportId,
  };
}

/**
 * Applies the risuai-derived optional character fields.
 * risuai에서 파생된 선택적 캐릭터 필드를 적용함.
 *
 * @param char - Legacy character. 레거시 캐릭터.
 * @param risuai - Typed risuai extension. 타입 표현 risuai 확장.
 * @param state - Accumulated state. 누적 상태.
 */
function applyRisuaiCharFields(
  char: character,
  risuai: RisuaiExtensions | null | undefined,
  state: CollectedState,
): void {
  const r = risuai ?? {};
  char.triggerscript = orEmpty(r.triggerscript);
  char.additionalText = textOr(r.additionalText);
  char.backgroundHTML = r.backgroundHTML ?? undefined;
  char.license = r.license ?? undefined;
  char.private = boolOr(r.private, false);
  char.virtualscript = "";
  char.largePortrait = boolOr(r.largePortrait, !risuai);
  char.lorePlus = boolOr(r.lorePlus, false);
  char.inlayViewScreen = boolOr(r.inlayViewScreen, false);
  char.newGenData = r.newGenData ?? undefined;
  char.vits = state.vits;
  char.ttsMode = state.vits ? "vits" : "normal";
  char.imported = true;
  char.source = orEmpty(r.source);
  char.ccAssets = state.ccAssets;
  char.lowLevelAccess = boolOr(r.lowLevelAccess, false);
  char.defaultVariables = textOr(r.defaultVariables);
  char.prebuiltAssetCommand =
    typeof r.prebuiltAssetCommand === "boolean"
      ? r.prebuiltAssetCommand
      : Boolean(r.prebuiltAssetCommand);
  char.prebuiltAssetExclude = orEmpty(r.prebuiltAssetExclude);
  char.prebuiltAssetStyle = textOr(r.prebuiltAssetStyle);
  char.customModuleToggle = textOr(r.toggles);
  char.moduleNamespace = r.moduleNamespace ?? undefined;
  char.hideChatIcon = boolOr(r.hideChatIcon, false);
  char.onboarding = normalizeOnboarding(r.onboarding);
}

/**
 * Applies the v3-only character fields.
 * v3 전용 캐릭터 필드를 적용함.
 *
 * @param char - Legacy character. 레거시 캐릭터.
 * @param data - Parsed v3 card data. 파싱된 v3 카드 데이터.
 */
function applyV3CharFields(char: character, data: CharaCardV3["data"]): void {
  char.group_only_greetings = orEmpty(data.group_only_greetings);
  char.nickname = textOr(data.nickname);
  char.source = data.source ?? orEmpty(data.extensions.risuai?.source);
  char.creation_date = data.creation_date ?? 0;
  char.modification_date = data.modification_date ?? 0;
}

/**
 * Builds the legacy character of a spec card.
 * 스펙 카드의 레거시 캐릭터를 생성함.
 *
 * @param card - Parsed spec card. 파싱된 스펙 카드.
 * @param state - Accumulated state. 누적 상태.
 * @param charbookInfo - Converted character book. 변환된 캐릭터북.
 * @returns Legacy character. 레거시 캐릭터.
 */
function buildImportedCharacter(
  card: SpecCard,
  state: CollectedState,
  charbookInfo: CharbookInfo,
): character {
  const char = buildCharacterCore(card.data, state, charbookInfo);
  char.extentions = extractCharExtensions(card.data.extensions);
  applyRisuaiCharFields(char, card.data.extensions.risuai, state);
  if (card.spec === "chara_card_v3") applyV3CharFields(char, card.data);
  return char;
}

/**
 * Creates the initial collected state, saving the card image first.
 * 초기 수집 상태를 생성하며 먼저 카드 이미지를 저장함.
 *
 * @param options - Import options. 가져오기 옵션.
 * @returns Initial state. 초기 상태.
 */
async function createCollectedState(
  options: CardImportOptions,
): Promise<CollectedState> {
  return {
    image: options.img ? await saveAsset(options.img) : undefined,
    emotions: [],
    bias: [],
    viewScreen: "none",
    customScripts: [],
    utilityBot: false,
    sdData: defaultSdDataFunc(),
    extAssets: [],
    ccAssets: [],
    vits: undefined,
  };
}

/**
 * Asks the low-level access confirmation when required.
 * 필요할 때 저수준 접근 확인을 요청함.
 *
 * @param risuai - Typed risuai extension. 타입 표현 risuai 확장.
 * @returns True when the import may continue. 가져오기를 이어갈 수 있으면 true.
 */
async function confirmLowLevelAccess(
  risuai: RisuaiExtensions | null | undefined,
): Promise<boolean> {
  if (!risuai?.lowLevelAccess) return true;
  const conf = await alertConfirm(m.lowLevelAccessConfirm());
  return conf;
}

/**
 * Imports a parsed spec character card into storage.
 * 파싱된 스펙 캐릭터 카드를 저장소에 가져옵니다.
 *
 * @param card - Parsed spec card. 파싱된 스펙 카드.
 * @param options - Import options. 가져오기 옵션.
 * @returns The character when requested, true on success, false when declined. 요청 시 캐릭터, 성공 시 true, 거부 시 false.
 */
export async function importCardSpec(
  card: SpecCard,
  options: CardImportOptions,
): Promise<character | boolean> {
  const mode = options.mode ?? "normal";
  console.log(`Importing ${card.spec}, mode is ${mode}`);
  const risuai = card.data.extensions.risuai;
  const assetDict = options.assetDict ?? {};
  const state = await createCollectedState(options);
  if (card.spec === "chara_card_v2" && risuai) {
    await collectV2RisuAssets(risuai, mode, assetDict, state);
    applyRisuaiSettings(state, risuai);
  }
  if (card.spec === "chara_card_v3") {
    await collectV3Assets(card.data.assets ?? [], assetDict, state);
    if (risuai) applyRisuaiSettings(state, risuai);
  }
  if (!(await confirmLowLevelAccess(risuai))) return false;
  const charbookInfo = convertCharbookInfo(
    card.data.character_book,
    options.overrideLorebook,
  );
  const char = buildImportedCharacter(card, state, charbookInfo);
  if (options.returnValue) return char;
  await characterFormatUpdate(char);
  await createCharacterFromLegacy(char);
  alertNormal(m.importedCharacter());
  return true;
}