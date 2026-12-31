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

export interface ImportedPresetFile {
  name: string;
  data: Uint8Array;
}

export type ImportedPreset = Partial<botPreset> & {
  id?: string;
  name?: string;
};

const archiveBinarySchema = z.union([
  z.instanceof(Uint8Array),
  z.instanceof(ArrayBuffer).transform((buffer) => new Uint8Array(buffer)),
]);

const archiveContainerSchema = z.object({
  presetVersion: z.number(),
  type: z.string(),
  preset: archiveBinarySchema.optional(),
  pres: archiveBinarySchema.optional(),
});

const importedPresetSchema = z.object({
  ...presetSchema.shape,
  name: z.string().optional(),
  image: z.string().optional(),
  id: z.string().optional(),
  openAIKey: z.string().optional(),
  forceReplaceUrl2: z.string().optional(),
  presetVersion: z.number().max(2).optional(),
});

type ImportedPresetData = z.infer<typeof importedPresetSchema>;

const naiParametersSchema = z.object({
  repetition_penalty_presence: z.number().default(0),
  temperature: z.number().default(1.35),
  max_length: z.number().default(500),
  top_k: z.number().default(15),
  top_p: z.number().default(0.85),
  top_a: z.number().default(0.1),
  typical_p: z.number().default(1),
  tail_free_sampling: z.number().default(0.915),
  repetition_penalty: z.number().default(2.8),
  repetition_penalty_range: z.number().default(2048),
  repetition_penalty_slope: z.number().default(0.02),
  repetition_penalty_frequency: z.number().default(0.03),
  cfg_scale: z.number().default(1),
  mirostat_lr: z.number().default(1),
  mirostat_tau: z.number().default(0),
});

const naiPresetSchema = z.object({
  presetVersion: z.number().min(3),
  name: z.string().optional(),
  parameters: naiParametersSchema,
});

type NaiPreset = z.infer<typeof naiPresetSchema>;

const stPromptOrderEntrySchema = z.object({
  enabled: z.boolean().default(false),
  identifier: z.string().default(""),
});

const stPromptOrderGroupSchema = z.object({
  order: z.array(stPromptOrderEntrySchema),
});

const stPromptSchema = z.object({
  identifier: z.string().optional(),
  content: z.string().default(""),
  role: z.string().optional(),
});

const stPresetSchema = z.object({
  prompt_order: z.array(stPromptOrderGroupSchema).min(1),
  prompts: z.array(stPromptSchema),
  assistant_prefill: z.string().optional(),
  temperature: z.number().default(0.8),
  frequency_penalty: z.number().default(0.7),
  presence_penalty: z.number().default(0),
  top_p: z.number().default(1),
});

type StPreset = z.infer<typeof stPresetSchema>;
type StPromptEntry = z.infer<typeof stPromptSchema>;

/**
 * Normalizes an imported SillyTavern role to a prompt role.
 * 가져온 SillyTavern 역할을 프롬프트 역할로 정규화함.
 *
 * @param value - Imported role text. 가져온 역할 문자열.
 * @returns Normalized prompt role. 정규화된 프롬프트 역할.
 */
function normalizeStRole(value: string | undefined): PromptRole {
  if (value === "user" || value === "bot" || value === "system") return value;
  if (value === "assistant" || value === "char") return "bot";
  return "system";
}

/**
 * Creates a plain prompt item from a SillyTavern prompt entry.
 * SillyTavern 프롬프트 항목에서 일반 프롬프트 항목을 만듦.
 *
 * @param prompt - Parsed SillyTavern prompt entry. 파싱된 SillyTavern 프롬프트 항목.
 * @param type2 - Prompt placement slot. 프롬프트 배치 슬롯.
 * @returns Constructed plain prompt item. 생성된 일반 프롬프트 항목.
 */
function stPlainItem(
  prompt: StPromptEntry,
  type2: "main" | "normal",
): PromptItem {
  return {
    type: "plain",
    type2,
    text: prompt.content,
    role: normalizeStRole(prompt.role),
  };
}

/**
 * Finds a SillyTavern prompt entry by identifier.
 * 식별자로 SillyTavern 프롬프트 항목을 찾음.
 *
 * @param prompts - Parsed SillyTavern prompts. 파싱된 SillyTavern 프롬프트 목록.
 * @param identifier - Prompt identifier to locate. 찾을 프롬프트 식별자.
 * @returns Matching prompt entry or null. 일치하는 프롬프트 항목 또는 null.
 */
function findStPrompt(
  prompts: readonly StPromptEntry[],
  identifier: string,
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
 *
 * @param key - SillyTavern prompt identifier. SillyTavern 프롬프트 식별자.
 * @returns Fixed prompt item or null. 고정 프롬프트 항목 또는 null.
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
 *
 * @param prompt - Parsed SillyTavern prompt entry. 파싱된 SillyTavern 프롬프트 항목.
 * @returns Converted prompt item or null when ignored. 변환된 항목 또는 무시 시 null.
 */
function stPromptItem(prompt: StPromptEntry): PromptItem | null {
  const key = prompt.identifier ?? "";
  if (ST_IGNORED_IDENTIFIERS.has(key)) return null;
  const fixed = stFixedPromptItem(key);
  if (fixed) return fixed;
  if (key === "main") return stPlainItem(prompt, "main");
  if (key === "jailbreak" || key === "nsfw") {
    return {
      type: "jailbreak",
      type2: "normal",
      text: prompt.content,
      role: normalizeStRole(prompt.role),
    };
  }
  return stPlainItem(prompt, "normal");
}

/**
 * Appends the optional SillyTavern assistant prefill prompts.
 * 선택적 SillyTavern 어시스턴트 프리필 프롬프트를 덧붙임.
 *
 * @param template - Prompt template being built. 구성 중인 프롬프트 템플릿.
 * @param prefill - Optional assistant prefill text. 선택적 어시스턴트 프리필 문자열.
 */
function appendStPrefill(
  template: PromptItem[],
  prefill: string | undefined,
): void {
  if (!prefill) return;
  template.push({ type: "postEverything" });
  template.push({
    type: "plain",
    type2: "main",
    text: `{{#if {{prefill_supported}}}}${prefill}{{/if}}`,
    role: "bot",
  });
}

/**
 * Builds the prompt template list from a parsed SillyTavern preset.
 * 파싱된 SillyTavern 프리셋에서 프롬프트 템플릿 목록을 구성함.
 *
 * @param preset - Parsed SillyTavern preset. 파싱된 SillyTavern 프리셋.
 * @returns Built prompt template items. 구성된 프롬프트 템플릿 항목 목록.
 */
function buildStPromptTemplate(preset: StPreset): PromptItem[] {
  const template: PromptItem[] = [];
  for (const entryObject of preset.prompt_order[0].order) {
    if (!entryObject.enabled) continue;
    const prompt = findStPrompt(preset.prompts, entryObject.identifier);
    if (!prompt) continue;
    const item = stPromptItem(prompt);
    if (item) template.push(item);
  }
  appendStPrefill(template, preset.assistant_prefill);
  return template;
}

/**
 * Builds a preset payload from a parsed SillyTavern preset.
 * 파싱된 SillyTavern 프리셋에서 프리셋 페이로드를 구성함.
 *
 * @param raw - Parsed SillyTavern preset. 파싱된 SillyTavern 프리셋.
 * @returns Preset payload ready for storage. 저장소에 사용할 프리셋 페이로드.
 */
function buildStPreset(raw: StPreset): ImportedPreset {
  const pr = safeStructuredClone(presetTemplate);
  pr.promptTemplate = buildStPromptTemplate(raw);
  pr.temperature = raw.temperature * 100;
  pr.frequencyPenalty = raw.frequency_penalty * 100;
  pr.PresensePenalty = raw.presence_penalty * 0.7 * 100;
  pr.top_p = raw.top_p;
  pr.name = "Imported ST Preset";
  return pr;
}

/**
 * Builds a NAI preset payload from parsed NAI parameters.
 * 파싱된 NAI 매개변수에서 NAI 프리셋 페이로드를 구성함.
 *
 * @param raw - Parsed NAI preset. 파싱된 NAI 프리셋.
 * @returns Preset payload ready for storage. 저장소에 사용할 프리셋 페이로드.
 */
function buildNaiPreset(raw: NaiPreset): ImportedPreset {
  const pr = safeStructuredClone(prebuiltPresets.NAI);
  const parameters = raw.parameters;
  const nai = pr.NAISettings;
  const presence = parameters.repetition_penalty_presence;
  pr.temperature = parameters.temperature * 100;
  pr.maxResponse = parameters.max_length;
  nai.topK = parameters.top_k;
  nai.topP = parameters.top_p;
  nai.topA = parameters.top_a;
  nai.typicalp = parameters.typical_p;
  nai.tailFreeSampling = parameters.tail_free_sampling;
  nai.repetitionPenalty = parameters.repetition_penalty;
  nai.repetitionPenaltyRange = parameters.repetition_penalty_range;
  nai.repetitionPenaltySlope = parameters.repetition_penalty_slope;
  nai.frequencyPenalty = parameters.repetition_penalty_frequency;
  nai.repostitionPenaltyPresence = presence;
  pr.PresensePenalty = presence * 100;
  nai.cfg_scale = parameters.cfg_scale;
  nai.mirostat_lr = parameters.mirostat_lr;
  nai.mirostat_tau = parameters.mirostat_tau;
  pr.name = raw.name ?? "New Preset";
  return pr;
}

/**
 * Builds a default RisuAI preset payload from parsed preset settings.
 * 파싱된 프리셋 설정에서 기본 RisuAI 프리셋 페이로드를 구성함.
 *
 * @param raw - Parsed RisuAI preset data. 파싱된 RisuAI 프리셋 데이터.
 * @returns Preset payload ready for storage. 저장소에 사용할 프리셋 페이로드.
 */
function buildDefaultImportedPreset(raw: ImportedPresetData): ImportedPreset {
  const {
    name: parsedName,
    image,
    id,
    openAIKey,
    forceReplaceUrl2,
    presetVersion,
    promptTemplate,
    ...settings
  } = raw;
  void openAIKey;
  void forceReplaceUrl2;
  void presetVersion;
  const result: ImportedPreset = {
    ...settings,
    name: parsedName ?? "New Preset",
    promptTemplate: promptTemplate ?? undefined,
  };
  if (image !== undefined) result.image = image;
  if (id !== undefined) result.id = id;
  return result;
}

const importedPresetUnionSchema = z.union([
  naiPresetSchema.transform(buildNaiPreset),
  stPresetSchema.transform(buildStPreset),
  importedPresetSchema.transform(buildDefaultImportedPreset),
]);

/**
 * Decodes an encrypted `.risupreset` archive into a parsed preset payload.
 * 암호화된 `.risupreset` 아카이브를 파싱된 프리셋 페이로드로 디코딩함.
 *
 * @param data - Compressed archive bytes. 압축된 아카이브 바이트.
 * @returns Parsed preset payload. 파싱된 프리셋 페이로드.
 */
async function parseArchivePreset(data: Uint8Array): Promise<ImportedPreset> {
  const container = archiveContainerSchema.parse(
    decodeMsgpack(fflate.decompressSync(data)),
  );
  if (
    (container.presetVersion !== 0 && container.presetVersion !== 2) ||
    container.type !== "preset"
  ) {
    throw new Error("Unsupported preset archive format");
  }

  const encrypted = container.preset ?? container.pres;
  if (!encrypted) throw new TypeError("Missing encrypted preset data");

  const decrypted = await decryptBuffer(encrypted, "risupreset");
  return importedPresetUnionSchema.parse(decodeMsgpack(Buffer.from(decrypted)));
}

/**
 * Parses an imported preset file into a validated preset payload.
 * 가져온 프리셋 파일을 검증된 프리셋 페이로드로 파싱함.
 *
 * @param file - Imported preset file with name and bytes. 이름과 바이트를 가진 가져온 프리셋 파일.
 * @returns Preset payload ready for storage. 저장소에 사용할 프리셋 페이로드.
 */
export async function parseImportedPreset(
  file: ImportedPresetFile,
): Promise<ImportedPreset> {
  if (file.name.endsWith(".risupreset") || file.name.endsWith(".risup")) {
    const rawData = file.name.endsWith(".risup")
      ? new Uint8Array(await decodeRPack(file.data))
      : file.data;
    return await parseArchivePreset(rawData);
  }

  return importedPresetUnionSchema.parse(
    JSON.parse(Buffer.from(file.data).toString("utf-8")),
  );
}
