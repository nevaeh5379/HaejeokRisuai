import * as fflate from "fflate";
import { decode as decodeMsgpack } from "msgpackr/index-no-eval";
import type { botPreset } from "@risuai/protocol/domain/database.ts";
import type {
  PromptItem,
  PromptRole,
} from "@risuai/protocol/domain/promptTypes.ts";
import { presetSchema } from "@risuai/protocol/domain/presetSchema.ts";
import { z } from "zod";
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

const archiveContainerSchema = z.strictObject({
  presetVersion: z.unknown().optional(),
  type: z.unknown().optional(),
  preset: z.unknown().optional(),
  pres: z.unknown().optional(),
});

const importedMetaSchema = z.strictObject({
  name: z.unknown().optional(),
  image: z.unknown().optional(),
  id: z.unknown().optional(),
  presetVersion: z.unknown().optional(),
});

const naiPresetSchema = z.strictObject({
  parameters: z.unknown().optional(),
});

const naiParametersSchema = z.strictObject({
  repetition_penalty_presence: z.unknown().optional(),
  temperature: z.unknown().optional(),
  max_length: z.unknown().optional(),
  top_k: z.unknown().optional(),
  top_p: z.unknown().optional(),
  top_a: z.unknown().optional(),
  typical_p: z.unknown().optional(),
  tail_free_sampling: z.unknown().optional(),
  repetition_penalty: z.unknown().optional(),
  repetition_penalty_range: z.unknown().optional(),
  repetition_penalty_slope: z.unknown().optional(),
  repetition_penalty_frequency: z.unknown().optional(),
  cfg_scale: z.unknown().optional(),
  mirostat_lr: z.unknown().optional(),
  mirostat_tau: z.unknown().optional(),
});

const stPresetSchema = z.strictObject({
  prompt_order: z.unknown().optional(),
  prompts: z.unknown().optional(),
  assistant_prefill: z.unknown().optional(),
  temperature: z.unknown().optional(),
  frequency_penalty: z.unknown().optional(),
  presence_penalty: z.unknown().optional(),
  top_p: z.unknown().optional(),
});

const stPromptOrderGroupSchema = z.strictObject({
  order: z.unknown().optional(),
});

const stPromptOrderEntrySchema = z.strictObject({
  enabled: z.unknown().optional(),
  identifier: z.unknown().optional(),
});

const stPromptSchema = z.strictObject({
  identifier: z.unknown().optional(),
  content: z.unknown().optional(),
  role: z.unknown().optional(),
});

type StPromptOrderEntry = z.infer<typeof stPromptOrderEntrySchema>;
type StPromptEntry = z.infer<typeof stPromptSchema>;

/**
 * Narrows an unknown value to a non-array object.
 * 미지 값을 배열이 아닌 객체로 좁힘.
 */
function parseObject(value: unknown): object | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value;
}

/**
 * Converts a runtime value to a number using JavaScript coercion.
 * 런타임 값을 자바스크립트 변환 규칙으로 숫자로 바꿈.
 */
function toNumber(value: unknown): number {
  return typeof value === "number" ? value : Number(value);
}

/**
 * Reads a numeric field, falling back only when the value is nullish.
 * 숫자 필드를 읽고 값이 null 또는 undefined일 때만 기본값을 사용함.
 */
function numberOr(value: unknown, fallback: number): number {
  if (value === null || value === undefined) return fallback;
  return toNumber(value);
}

/**
 * Reads a text field, converting non-string values to strings.
 * 텍스트 필드를 읽고 문자열이 아닌 값은 문자열로 변환함.
 */
function textValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value : String(value);
}

/**
 * Decodes an imported archive preset into its inner object.
 * 가져온 아카이브 프리셋을 내부 객체로 디코딩함.
 */
async function readArchivePreset(data: Uint8Array): Promise<object> {
  const decoded: unknown = decodeMsgpack(fflate.decompressSync(data));
  const container = archiveContainerSchema.safeParse(decoded);
  if (!container.success) throw new TypeError("Invalid preset archive");

  const { presetVersion: version, type, preset, pres } = container.data;
  if ((version !== 0 && version !== 2) || type !== "preset") {
    throw new Error("Unsupported preset archive format");
  }

  const encrypted = preset ?? pres;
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
 * 입력을 변경하지 않고 가져온 프리셋 파일을 일반 객체로 읽음.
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
 * 기본값과 합친 뒤 가져온 프리셋의 표시 이름을 결정함.
 */
export function resolveImportedPresetName(raw: object): string {
  if (!("name" in raw)) return presetTemplate.name ?? "New Preset";
  const parsed = importedMetaSchema.safeParse(raw);
  const value = parsed.success ? parsed.data.name : undefined;
  if (value === null || value === undefined) return "Imported";
  return typeof value === "string" ? value : String(value);
}

const importedPresetSchema = z.strictObject({
  ...presetSchema.shape,
  name: z.string().optional(),
  image: z.string().optional(),
  id: z.string().optional(),
  openAIKey: z.string().optional(),
  forceReplaceUrl2: z.string().optional(),
  presetVersion: z.number().optional(),
});

/**
 * Builds a normal preset payload from an imported object.
 * 가져온 객체로 일반 프리셋 페이로드를 구성함.
 */
export function buildDefaultImportedPreset(
  raw: object,
): Partial<botPreset> & { id?: string; name?: string } {
  const {
    name: parsedName,
    image,
    id,
    openAIKey,
    forceReplaceUrl2,
    presetVersion,
    ...settings
  } = importedPresetSchema.parse(raw);
  void openAIKey;
  void forceReplaceUrl2;
  void presetVersion;
  const result: Partial<botPreset> & { id?: string; name?: string } = {
    ...settings,
    name: parsedName ?? resolveImportedPresetName(raw),
    promptTemplate: normalizePromptTemplate(settings.promptTemplate),
  };
  if (image !== undefined) {
    result.image = image;
  }
  if (id !== undefined) {
    result.id = id;
  }
  return result;
}

/**
 * Returns whether an imported object uses the NAI preset format.
 * 가져온 객체가 NAI 프리셋 형식인지 반환함.
 */
export function isNaiPreset(raw: object): boolean {
  const parsed = importedMetaSchema.safeParse(raw);
  const value = parsed.success ? parsed.data.presetVersion : undefined;
  return Boolean(value) && toNumber(value) >= 3;
}

/**
 * Builds a NAI preset from its parameters object.
 * 매개변수 객체에서 NAI 프리셋을 구성함.
 */
export function buildNaiPreset(raw: object): ImportedPresetPayload {
  const parsedPreset = naiPresetSchema.safeParse(raw);
  const parsedParams = naiParametersSchema.safeParse(
    parsedPreset.success ? parsedPreset.data.parameters : undefined,
  );
  if (!parsedParams.success) {
    throw new TypeError("NAI preset parameters must be an object");
  }
  const parameters = parsedParams.data;

  const pr = safeStructuredClone(prebuiltPresets.NAI);
  const nai = pr.NAISettings;
  const presence = toNumber(parameters.repetition_penalty_presence);
  pr.temperature = toNumber(parameters.temperature) * 100;
  pr.maxResponse = toNumber(parameters.max_length);
  nai.topK = toNumber(parameters.top_k);
  nai.topP = toNumber(parameters.top_p);
  nai.topA = toNumber(parameters.top_a);
  nai.typicalp = toNumber(parameters.typical_p);
  nai.tailFreeSampling = toNumber(parameters.tail_free_sampling);
  nai.repetitionPenalty = toNumber(parameters.repetition_penalty);
  nai.repetitionPenaltyRange = toNumber(parameters.repetition_penalty_range);
  nai.repetitionPenaltySlope = toNumber(parameters.repetition_penalty_slope);
  nai.frequencyPenalty = toNumber(parameters.repetition_penalty_frequency);
  nai.repostitionPenaltyPresence = presence;
  pr.PresensePenalty = presence * 100;
  nai.cfg_scale = toNumber(parameters.cfg_scale);
  nai.mirostat_lr = toNumber(parameters.mirostat_lr);
  nai.mirostat_tau = toNumber(parameters.mirostat_tau);
  pr.name = resolveImportedPresetName(raw);
  return pr;
}

/**
 * Extracts validated entries from a runtime array, ignoring invalid items.
 * 런타임 배열에서 유효한 항목만 추출하고 잘못된 항목은 무시함.
 */
function parseSchemaArray<T>(
  value: unknown,
  schema: z.ZodType<T>,
): T[] | null {
  if (!Array.isArray(value)) return null;
  const items: T[] = [];
  for (const entry of value) {
    const parsed = schema.safeParse(entry);
    if (parsed.success) items.push(parsed.data);
  }
  return items;
}

/**
 * Extracts the SillyTavern prompt order array from an imported object.
 * 가져온 객체에서 SillyTavern 프롬프트 순서 배열을 추출함.
 */
function getStPromptOrder(raw: object): StPromptOrderEntry[] | null {
  const parsed = stPresetSchema.safeParse(raw);
  if (!parsed.success) return null;
  const promptOrder = parsed.data.prompt_order;
  if (!Array.isArray(promptOrder)) return null;
  const first = stPromptOrderGroupSchema.safeParse(promptOrder[0]);
  if (!first.success) return null;
  return parseSchemaArray(first.data.order, stPromptOrderEntrySchema);
}

/**
 * Returns whether an imported object uses the SillyTavern format.
 * 가져온 객체가 SillyTavern 형식인지 반환함.
 */
export function isStPreset(raw: object): boolean {
  const parsed = stPresetSchema.safeParse(raw);
  return (
    parsed.success &&
    getStPromptOrder(raw) !== null &&
    Array.isArray(parsed.data.prompts)
  );
}

/**
 * Normalizes an imported SillyTavern role to a prompt role.
 * 가져온 SillyTavern 역할을 프롬프트 역할로 정규화함.
 */
function normalizeStRole(value: unknown): PromptRole {
  if (value === "user" || value === "bot" || value === "system") return value;
  if (value === "assistant" || value === "char") return "bot";
  return "system";
}

/**
 * Creates a plain prompt item from a SillyTavern prompt entry.
 * SillyTavern 프롬프트 항목에서 일반 프롬프트 항목을 만듦.
 */
function stPlainItem(
  prompt: StPromptEntry,
  type2: "main" | "normal",
): PromptItem {
  return {
    type: "plain",
    type2,
    text: textValue(prompt.content),
    role: normalizeStRole(prompt.role),
  };
}

/**
 * Finds a SillyTavern prompt entry by identifier.
 * 식별자로 SillyTavern 프롬프트 항목을 찾음.
 */
function findStPrompt(
  prompts: readonly StPromptEntry[],
  identifier: unknown,
): StPromptEntry | null {
  for (const prompt of prompts) {
    if (prompt.identifier === identifier) return prompt;
  }
  return null;
}

const ST_IGNORED_IDENTIFIERS = new Set([
  "dialogueExamples",
  "charPersonality",
  "scenario",
  "worldInfoAfter",
]);

/**
 * Maps fixed SillyTavern prompt identifiers to RisuAI prompt items.
 * 고정 SillyTavern 프롬프트 식별자를 RisuAI 프롬프트 항목으로 매핑함.
 */
function stFixedPromptItem(key: string): PromptItem | null {
  switch (key) {
    case "chatHistory":
      return { type: "chat", rangeStart: 0, rangeEnd: "end" };
    case "worldInfoBefore":
      return { type: "lorebook" };
    case "charDescription":
      return { type: "description" };
    case "personaDescription":
      return { type: "persona" };
    default:
      return null;
  }
}

/**
 * Converts one SillyTavern prompt entry to a prompt template item.
 * SillyTavern 프롬프트 항목 하나를 프롬프트 템플릿 항목으로 변환함.
 */
function stPromptItem(
  identifier: unknown,
  prompt: StPromptEntry,
): PromptItem | null {
  const key = typeof identifier === "string" ? identifier : "";
  if (ST_IGNORED_IDENTIFIERS.has(key)) return null;
  const fixed = stFixedPromptItem(key);
  if (fixed) return fixed;
  if (key === "main") return stPlainItem(prompt, "main");
  if (key === "jailbreak" || key === "nsfw") {
    return {
      type: "jailbreak",
      type2: "normal",
      text: textValue(prompt.content),
      role: normalizeStRole(prompt.role),
    };
  }
  console.log(prompt);
  return stPlainItem(prompt, "normal");
}

/**
 * Appends the optional SillyTavern assistant prefill prompts.
 * 선택적 SillyTavern 어시스턴트 프리필 프롬프트를 덧붙.
 */
function appendStPrefill(
  template: PromptItem[],
  prefill: unknown,
): void {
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
 * 가져온 SillyTavern 프리셋에서 프롬프트 템플릿 목록을 구성함.
 */
function buildStPromptTemplate(
  prefill: unknown,
  prompts: readonly StPromptEntry[],
  order: readonly StPromptOrderEntry[],
): PromptItem[] {
  const template: PromptItem[] = [];
  for (const entryObject of order) {
    if (!entryObject.enabled) continue;
    const identifier = entryObject.identifier ?? "";
    const prompt = findStPrompt(prompts, identifier);
    if (!prompt) {
      console.log("Prompt not found", entryObject);
      continue;
    }
    const item = stPromptItem(prompt.identifier, prompt);
    if (item) template.push(item);
  }
  appendStPrefill(template, prefill);
  return template;
}

/**
 * Builds a preset payload from a SillyTavern preset object.
 * SillyTavern 프리셋 객체에서 프리셋 페이로드를 구성함.
 */
export function buildStPreset(raw: object): ImportedPresetPayload {
  const parsed = stPresetSchema.safeParse(raw);
  const order = getStPromptOrder(raw);
  const prompts = parsed.success
    ? parseSchemaArray(parsed.data.prompts, stPromptSchema)
    : null;
  if (!parsed.success || !order || !prompts) {
    throw new TypeError("Invalid SillyTavern preset");
  }

  const pr = safeStructuredClone(presetTemplate);
  const template = buildStPromptTemplate(
    parsed.data.assistant_prefill,
    prompts,
    order,
  );
  pr.promptTemplate = normalizePromptTemplate(template) ?? [];
  pr.temperature = numberOr(parsed.data.temperature, 0.8) * 100;
  pr.frequencyPenalty = numberOr(parsed.data.frequency_penalty, 0.7) * 100;
  pr.PresensePenalty = toNumber(parsed.data.presence_penalty) * 0.7 * 100;
  pr.top_p = numberOr(parsed.data.top_p, 1);
  pr.name = "Imported ST Preset";
  return pr;
}
