import * as fflate from "fflate";
import { decode as decodeMsgpack } from "msgpackr/index-no-eval";
import type { botPreset } from "@risuai/protocol/domain/database.ts";
import type {
  PromptItem,
  PromptRole,
} from "@risuai/protocol/domain/promptTypes.ts";
import { createPresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import { decryptBuffer } from "../../util/util";
import { safeStructuredClone } from "../../util/polyfill";
import { decodeRPack } from "../../rpack/rpack_js";
import { prebuiltPresets } from "../../process/templates/templates";
import { presetTemplate } from "./presetDefaults";
import { normalizePromptTemplate } from "./promptTemplateNormalization";

export interface ImportedPresetFile {
  name: string;
  data: Uint8Array;
}

type ImportedPresetPayload = Partial<botPreset> & { name?: string };

/**
 * Narrows an unknown value to a non-array object.
 * 미지 값을 배열이 아닌 객체로 좁힙니다.
 */
function parseObject(value: unknown): object | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value;
}

/**
 * Converts a runtime value to a number using JavaScript coercion.
 * 런타임 값을 자바스크립트 변환 규칙으로 숫자로 바꿉니다.
 */
function toNumber(value: unknown): number {
  return typeof value === "number" ? value : Number(value);
}

/**
 * Reads a numeric field, falling back only when the value is nullish.
 * 숫자 필드를 읽고 값이 null 또는 undefined일 때만 기본값을 사용합니다.
 */
function numberOr(value: unknown, fallback: number): number {
  if (value === null || value === undefined) return fallback;
  return toNumber(value);
}

/**
 * Reads a text field, converting non-string values to strings.
 * 텍스트 필드를 읽고 문자열이 아닌 값은 문자열로 변환합니다.
 */
function textValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value : String(value);
}

/**
 * Decodes an imported archive preset into its inner object.
 * 가져온 아카이브 프리셋을 내부 객체로 디코딩합니다.
 */
async function readArchivePreset(data: Uint8Array): Promise<object> {
  const decoded: unknown = decodeMsgpack(fflate.decompressSync(data));
  const container = parseObject(decoded);
  if (!container) throw new TypeError("Invalid preset archive");

  const version = objectProperty(container, "presetVersion");
  const type = objectProperty(container, "type");
  if ((version !== 0 && version !== 2) || type !== "preset") {
    throw new Error("Unsupported preset archive format");
  }

  const encrypted =
    objectProperty(container, "preset") ?? objectProperty(container, "pres");
  let encryptedBytes: Uint8Array | null = null;
  if (encrypted instanceof Uint8Array) encryptedBytes = encrypted;
  else if (encrypted instanceof ArrayBuffer) {
    encryptedBytes = new Uint8Array(encrypted);
  }
  if (!encryptedBytes) throw new TypeError("Missing encrypted preset data");

  const decrypted = await decryptBuffer(encryptedBytes, "risupreset");
  const inner: unknown = decodeMsgpack(Buffer.from(decrypted));
  const result = parseObject(inner);
  if (!result) throw new TypeError("Invalid decoded preset");
  return result;
}

/**
 * Reads an imported preset file into a plain object without mutating input.
 * 입력을 변경하지 않고 가져온 프리셋 파일을 일반 객체로 읽습니다.
 */
export async function readImportedPreset(
  file: ImportedPresetFile,
): Promise<object> {
  if (file.name.endsWith(".risupreset") || file.name.endsWith(".risup")) {
    let rawData: Uint8Array = file.data;
    if (file.name.endsWith(".risup")) {
      rawData = new Uint8Array(await decodeRPack(file.data));
    }
    return await readArchivePreset(rawData);
  }

  const parsed: unknown = JSON.parse(Buffer.from(file.data).toString("utf-8"));
  const result = parseObject(parsed);
  if (!result) throw new TypeError("Preset JSON must be an object");
  return result;
}

/**
 * Resolves the display name after merging an imported preset with defaults.
 * 기본값과 합친 뒤 가져온 프리셋의 표시 이름을 결정합니다.
 */
export function resolveImportedPresetName(raw: object): string {
  if (!("name" in raw)) return presetTemplate.name ?? "New Preset";
  const value = objectProperty(raw, "name");
  if (value === null || value === undefined) return "Imported";
  return typeof value === "string" ? value : String(value);
}

/**
 * Builds a normal preset payload from an imported object.
 * 가져온 객체로 일반 프리셋 페이로드를 구성합니다.
 */
export function buildDefaultImportedPreset(
  raw: object,
): Partial<botPreset> & { id?: string; name?: string } {
  const settings = createPresetSettings(raw);
  const result: Partial<botPreset> & { id?: string; name?: string } = {
    ...settings,
    name: resolveImportedPresetName(raw),
    promptTemplate: normalizePromptTemplate(settings.promptTemplate),
  };
  const image = objectProperty(raw, "image");
  if (typeof image === "string") result.image = image;
  const id = objectProperty(raw, "id");
  if (typeof id === "string") result.id = id;
  return result;
}

/**
 * Returns whether an imported object uses the NAI preset format.
 * 가져온 객체가 NAI 프리셋 형식인지 반환합니다.
 */
export function isNaiPreset(raw: object): boolean {
  const value = objectProperty(raw, "presetVersion");
  return Boolean(value) && toNumber(value) >= 3;
}

/**
 * Builds a NAI preset from its parameters object.
 * 매개변수 객체에서 NAI 프리셋을 구성합니다.
 */
export function buildNaiPreset(raw: object): ImportedPresetPayload {
  const parameters = parseObject(objectProperty(raw, "parameters"));
  if (!parameters) {
    throw new TypeError("NAI preset parameters must be an object");
  }

  const pr = safeStructuredClone(prebuiltPresets.NAI);
  const nai = pr.NAISettings;
  const presence = toNumber(
    objectProperty(parameters, "repetition_penalty_presence"),
  );
  pr.temperature = toNumber(objectProperty(parameters, "temperature")) * 100;
  pr.maxResponse = toNumber(objectProperty(parameters, "max_length"));
  nai.topK = toNumber(objectProperty(parameters, "top_k"));
  nai.topP = toNumber(objectProperty(parameters, "top_p"));
  nai.topA = toNumber(objectProperty(parameters, "top_a"));
  nai.typicalp = toNumber(objectProperty(parameters, "typical_p"));
  nai.tailFreeSampling = toNumber(
    objectProperty(parameters, "tail_free_sampling"),
  );
  nai.repetitionPenalty = toNumber(
    objectProperty(parameters, "repetition_penalty"),
  );
  nai.repetitionPenaltyRange = toNumber(
    objectProperty(parameters, "repetition_penalty_range"),
  );
  nai.repetitionPenaltySlope = toNumber(
    objectProperty(parameters, "repetition_penalty_slope"),
  );
  nai.frequencyPenalty = toNumber(
    objectProperty(parameters, "repetition_penalty_frequency"),
  );
  nai.repostitionPenaltyPresence = presence;
  pr.PresensePenalty = presence * 100;
  nai.cfg_scale = toNumber(objectProperty(parameters, "cfg_scale"));
  nai.mirostat_lr = toNumber(objectProperty(parameters, "mirostat_lr"));
  nai.mirostat_tau = toNumber(objectProperty(parameters, "mirostat_tau"));
  pr.name = resolveImportedPresetName(raw);
  return pr;
}

/**
 * Extracts the object entries from a runtime array, ignoring other values.
 * 런타임 배열에서 객체 항목만 추출하고 다른 값은 무시합니다.
 */
function parseObjectArray(value: unknown): object[] | null {
  if (!Array.isArray(value)) return null;
  const items: object[] = [];
  for (const entry of value) {
    const parsed = parseObject(entry);
    if (parsed) items.push(parsed);
  }
  return items;
}

/**
 * Extracts the SillyTavern prompt order array from an imported object.
 * 가져온 객체에서 SillyTavern 프롬프트 순서 배열을 추출합니다.
 */
function getStPromptOrder(raw: object): object[] | null {
  const promptOrder = objectProperty(raw, "prompt_order");
  if (!Array.isArray(promptOrder)) return null;
  const first = parseObject(promptOrder[0]);
  if (!first) return null;
  return parseObjectArray(objectProperty(first, "order"));
}

/**
 * Returns whether an imported object uses the SillyTavern format.
 * 가져온 객체가 SillyTavern 형식인지 반환합니다.
 */
export function isStPreset(raw: object): boolean {
  return (
    getStPromptOrder(raw) !== null &&
    Array.isArray(objectProperty(raw, "prompts"))
  );
}

/**
 * Normalizes an imported SillyTavern role to a prompt role.
 * 가져온 SillyTavern 역할을 프롬프트 역할로 정규화합니다.
 */
function normalizeStRole(value: unknown): PromptRole {
  if (value === "user" || value === "bot" || value === "system") return value;
  if (value === "assistant" || value === "char") return "bot";
  return "system";
}

/**
 * Creates a plain prompt item from a SillyTavern prompt entry.
 * SillyTavern 프롬프트 항목에서 일반 프롬프트 항목을 만듭니다.
 */
function stPlainItem(prompt: object, type2: "main" | "normal"): PromptItem {
  return {
    type: "plain",
    type2,
    text: textValue(objectProperty(prompt, "content")),
    role: normalizeStRole(objectProperty(prompt, "role")),
  };
}

/**
 * Finds a SillyTavern prompt entry by identifier.
 * 식별자로 SillyTavern 프롬프트 항목을 찾습니다.
 */
function findStPrompt(
  prompts: readonly object[],
  identifier: unknown,
): object | null {
  for (const prompt of prompts) {
    if (objectProperty(prompt, "identifier") === identifier) return prompt;
  }
  return null;
}

const ST_IGNORED_IDENTIFIERS = new Set([
  "dialogueExamples",
  "charPersonality",
  "scenario",
  "worldInfoAfter",
]);

const ST_FIXED_PROMPTS = new Map<string, () => PromptItem>([
  [
    "chatHistory",
    () => ({
      type: "chat",
      rangeStart: 0,
      rangeEnd: "end",
    }),
  ],
  ["worldInfoBefore", () => ({ type: "lorebook" })],
  ["charDescription", () => ({ type: "description" })],
  ["personaDescription", () => ({ type: "persona" })],
]);

/**
 * Converts one SillyTavern prompt entry to a prompt template item.
 * SillyTavern 프롬프트 항목 하나를 프롬프트 템플릿 항목으로 변환합니다.
 */
function stPromptItem(identifier: unknown, prompt: object): PromptItem | null {
  const key = typeof identifier === "string" ? identifier : "";
  if (ST_IGNORED_IDENTIFIERS.has(key)) return null;
  const fixed = ST_FIXED_PROMPTS.get(key);
  if (fixed) return fixed();
  if (key === "main") return stPlainItem(prompt, "main");
  if (key === "jailbreak" || key === "nsfw") {
    return {
      type: "jailbreak",
      type2: "normal",
      text: textValue(objectProperty(prompt, "content")),
      role: normalizeStRole(objectProperty(prompt, "role")),
    };
  }
  console.log(prompt);
  return stPlainItem(prompt, "normal");
}

/**
 * Appends the optional SillyTavern assistant prefill prompts.
 * 선택적 SillyTavern 어시스턴트 프리필 프롬프트를 덧붙입니다.
 */
function appendStPrefill(template: PromptItem[], raw: object): void {
  const prefill = objectProperty(raw, "assistant_prefill");
  if (!prefill) return;
  template.push({ type: "postEverything" });
  template.push({
    type: "plain",
    type2: "main",
    text: `{{#if {{prefill_supported}}}}${String(prefill)}{{/if}}`,
    role: "bot",
  });
}

/**
 * Builds the prompt template list from an imported SillyTavern preset.
 * 가져온 SillyTavern 프리셋에서 프롬프트 템플릿 목록을 구성합니다.
 */
function buildStPromptTemplate(
  raw: object,
  prompts: readonly object[],
  order: readonly object[],
): PromptItem[] {
  const template: PromptItem[] = [];
  for (const entryObject of order) {
    if (!objectProperty(entryObject, "enabled")) continue;
    const identifier = objectProperty(entryObject, "identifier") ?? "";
    const prompt = findStPrompt(prompts, identifier);
    if (!prompt) {
      console.log("Prompt not found", entryObject);
      continue;
    }
    const item = stPromptItem(objectProperty(prompt, "identifier"), prompt);
    if (item) template.push(item);
  }
  appendStPrefill(template, raw);
  return template;
}

/**
 * Builds a preset payload from a SillyTavern preset object.
 * SillyTavern 프리셋 객체에서 프리셋 페이로드를 구성합니다.
 */
export function buildStPreset(raw: object): ImportedPresetPayload {
  const order = getStPromptOrder(raw);
  const prompts = parseObjectArray(objectProperty(raw, "prompts"));
  if (!order || !prompts) {
    throw new TypeError("Invalid SillyTavern preset");
  }

  const pr = safeStructuredClone(presetTemplate);
  const template = buildStPromptTemplate(raw, prompts, order);
  pr.promptTemplate = normalizePromptTemplate(template) ?? [];
  pr.temperature = numberOr(objectProperty(raw, "temperature"), 0.8) * 100;
  pr.frequencyPenalty =
    numberOr(objectProperty(raw, "frequency_penalty"), 0.7) * 100;
  pr.PresensePenalty =
    toNumber(objectProperty(raw, "presence_penalty")) * 0.7 * 100;
  pr.top_p = numberOr(objectProperty(raw, "top_p"), 1);
  pr.name = "Imported ST Preset";
  return pr;
}
