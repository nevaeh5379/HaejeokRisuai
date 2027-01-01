import { z } from "zod";
import type { ModuleUpdate } from "./module.ts";
import type { ModuleFolder, ModuleSandboxGroup, RisuModule } from "./modules.ts";
import type { ModuleRequestRule } from "./moduleRequestRules.ts";
import { triggerscriptSchema } from "./triggerSchema.ts";

/** One persisted lorebook cache payload. 저장된 로어북 캐시 페이로드 하나. */
export const loreCacheSchema = z.strictObject({
  key: z.string(),
  data: z.array(z.string()),
});

/** One stored lorebook entry. 저장된 로어북 항목 하나. */
export const loreBookSchema = z.strictObject({
  key: z.string(),
  secondkey: z.string(),
  insertorder: z.number(),
  comment: z.string(),
  content: z.string(),
  mode: z.enum(["multiple", "constant", "normal", "child", "folder"]),
  alwaysActive: z.boolean(),
  selective: z.boolean(),
  extentions: z
    .strictObject({ risu_case_sensitive: z.boolean() })
    .optional(),
  activationPercent: z.number().optional(),
  loreCache: loreCacheSchema.optional(),
  useRegex: z.boolean().optional(),
  bookVersion: z.number().optional(),
  id: z.string().optional(),
  folder: z.string().optional(),
});

/** Concrete shape of one global or module regex script. 전역 또는 모듈 정규식 스크립트 하나의 구체 형태. */
export const customScriptSchema = z.strictObject({
  comment: z.string(),
  in: z.string(),
  out: z.string(),
  type: z.string(),
  flag: z.string().optional(),
  ableFlag: z.boolean().optional(),
});

/**
 * Stored lorebook entry schema with standard defaults for missing fields.
 * 누락된 필드에 표준 기본값을 적용하는 저장된 로어북 항목 스키마.
 */
export const loreBookWithDefaultsSchema = z.strictObject({
  ...loreBookSchema.shape,
  key: z.string().default(""),
  secondkey: z.string().default(""),
  insertorder: z.number().default(0),
  comment: z.string().default(""),
  content: z.string().default(""),
  mode: z
    .enum(["multiple", "constant", "normal", "child", "folder"])
    .default("normal"),
  alwaysActive: z.boolean().default(false),
  selective: z.boolean().default(false),
});

/**
 * Global or module regex script schema with standard defaults for missing fields.
 * 누락된 필드에 표준 기본값을 적용하는 전역 또는 모듈 정규식 스크립트 스키마.
 */
export const customScriptWithDefaultsSchema = z.strictObject({
  ...customScriptSchema.shape,
  comment: z.string().default(""),
  in: z.string().default(""),
  out: z.string().default(""),
  type: z.string().default("editdisplay"),
});

/** Concrete schema for one module sub-model request rule. 모듈 서브모델 요청 규칙 하나의 구체 스키마. */
export const moduleRequestRuleSchema = z.strictObject({
  enabled: z.boolean(),
  phrases: z.array(z.string()),
  sourceModuleId: z.string().optional(),
  role: z.enum(["user", "assistant", "system"]).optional(),
  lastMessages: z.number().optional(),
  matchMode: z.enum(["any", "all", "all_request"]).optional(),
}) satisfies z.ZodType<ModuleRequestRule>;

/** Concrete schema for a module folder entry. 모듈 폴더 항목의 구체 스키마. */
export const moduleFolderSchema: z.ZodType<ModuleFolder> = z.strictObject({
  id: z.string(),
  name: z.string(),
  color: z.string(),
});

const moduleSandboxMemberSchema = z.strictObject({
  instanceId: z.string(),
  moduleId: z.string(),
  enabled: z.boolean().optional(),
  dependency: z.boolean().optional(),
});

/** Concrete schema for a module sandbox group entry. 모듈 샌드박스 그룹 항목의 구체 스키마. */
export const moduleSandboxGroupSchema: z.ZodType<ModuleSandboxGroup> = z.strictObject({
  id: z.string(),
  name: z.string(),
  members: z.array(moduleSandboxMemberSchema),
  subModel: z.string().optional(),
  position: z.strictObject({ x: z.number(), y: z.number() }).optional(),
});

/** Concrete schema for a full `RisuModule` document. 전체 `RisuModule` 문서의 구체 스키마. */
export const risuModuleSchema: z.ZodType<RisuModule> = z.strictObject({
  name: z.string(),
  description: z.string(),
  lorebook: z.array(loreBookSchema).optional(),
  regex: z.array(customScriptSchema).optional(),
  cjs: z.string().optional(),
  trigger: z.array(triggerscriptSchema).optional(),
  id: z.string(),
  lowLevelAccess: z.boolean().optional(),
  hideIcon: z.boolean().optional(),
  backgroundEmbedding: z.string().optional(),
  assets: z.array(z.tuple([z.string(), z.string(), z.string()])).optional(),
  namespace: z.string().optional(),
  customModuleToggle: z.string().optional(),
  mcp: z.strictObject({ url: z.string() }).optional(),
  icon: z.string().optional(),
  folderId: z.string().optional(),
  subModel: z.string().optional(),
  subModelRequestRules: z.array(moduleRequestRuleSchema).optional(),
});

/** Concrete schema for a `ModuleUpdate` patch. `ModuleUpdate` 패치의 구체 스키마. */
export const moduleUpdateSchema = z.strictObject({
  id: z.string().optional(),
  position: z.number().int().nonnegative().optional(),
  name: z.string().optional(),
  description: z.string().optional(),
  lorebook: z.array(loreBookSchema).optional(),
  regex: z.array(customScriptSchema).optional(),
  cjs: z.string().optional(),
  trigger: z.array(triggerscriptSchema).optional(),
  lowLevelAccess: z.boolean().optional(),
  hideIcon: z.boolean().optional(),
  backgroundEmbedding: z.string().optional(),
  assets: z.array(z.tuple([z.string(), z.string(), z.string()])).optional(),
  namespace: z.string().optional(),
  customModuleToggle: z.string().optional(),
  mcp: z.strictObject({ url: z.string() }).optional(),
  icon: z.string().optional(),
  folderId: z.string().optional(),
  subModel: z.string().optional(),
  subModelRequestRules: z.array(moduleRequestRuleSchema).optional(),
}) satisfies z.ZodType<ModuleUpdate>;

/** Concrete schema for a persisted module payload rebuilt from `system.module_values` or commits. `system.module_values` 또는 커밋에서 복원된 저장 모듈 페이로드의 구체 스키마. */
export const storedModulePayloadSchema = z.strictObject({
  id: z.string().optional(),
  position: z.number().optional(),
  name: z.string().optional(),
  description: z.string().optional(),
  lorebook: z.array(loreBookSchema).optional(),
  regex: z.array(customScriptSchema).optional(),
  cjs: z.string().optional(),
  trigger: z.array(triggerscriptSchema).optional(),
  lowLevelAccess: z.boolean().optional(),
  hideIcon: z.boolean().optional(),
  backgroundEmbedding: z.string().optional(),
  assets: z.array(z.tuple([z.string(), z.string(), z.string()])).optional(),
  namespace: z.string().optional(),
  customModuleToggle: z.string().optional(),
  mcp: z.strictObject({ url: z.string() }).optional(),
  icon: z.string().optional(),
  folderId: z.string().optional(),
  subModel: z.string().optional(),
  subModelRequestRules: z.array(moduleRequestRuleSchema).optional(),
});
export type StoredModulePayload = z.infer<typeof storedModulePayloadSchema>;
