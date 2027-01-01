import { z } from "zod";
import { loreBookWithDefaultsSchema } from "./moduleSchema.ts";

/**
 * Context budget and affix configuration carried by external lorebook entries.
 * 외부 로어북 항목이 포함하는 컨텍스트 예산 및 접두/접미사 설정.
 */
export const ccContextConfigSchema = z.strictObject({
  budgetPriority: z.number().optional(),
  prefix: z.string().optional(),
  suffix: z.string().optional(),
});

/**
 * One external lorebook entry (Character Card / SillyTavern / NovelAI format).
 * 외부 로어북 항목 하나(캐릭터 카드 / SillyTavern / NovelAI 형식).
 */
export const ccLorebookEntrySchema = z.strictObject({
  key: z.array(z.string()).optional(),
  comment: z.string().optional(),
  content: z.string().optional(),
  order: z.number().optional(),
  constant: z.boolean().optional(),
  name: z.string().optional(),
  keywords: z.array(z.string()).optional(),
  priority: z.number().optional(),
  entry: z.string().optional(),
  secondary_keys: z.array(z.string()).optional(),
  selective: z.boolean().optional(),
  forceActivation: z.boolean().optional(),
  keys: z.array(z.string()).optional(),
  displayName: z.string().optional(),
  text: z.string().optional(),
  contextConfig: ccContextConfigSchema.optional(),
});

/**
 * Record mapping entry keys to external lorebook entries.
 * 항목 키를 외부 로어북 항목에 매핑하는 레코드.
 */
export const ccLorebookEntriesSchema = z.record(
  z.string(),
  ccLorebookEntrySchema,
);

/**
 * Risu lorebook export file envelope.
 * Risu 로어북 내보내기 파일 봉투.
 */
export const risuLorebookFileSchema = z.strictObject({
  type: z.literal("risu"),
  data: z.array(loreBookWithDefaultsSchema),
});

/**
 * External lorebook export file envelope.
 * 외부 로어북 내보내기 파일 봉투.
 */
export const externalLorebookFileSchema = z.strictObject({
  entries: ccLorebookEntriesSchema,
});

/**
 * Validated raw external lorebook entry inferred from `ccLorebookEntrySchema`.
 * `ccLorebookEntrySchema`에서 추론된 검증된 원본 외부 로어북 항목.
 */
export type RawCcLorebookEntry = z.infer<typeof ccLorebookEntrySchema>;
